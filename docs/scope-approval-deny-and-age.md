# Scope approval banner: Deny and request age

Status: implemented 23/12/2026, not committed. Open questions below were taken at
their defaults: 30-minute stale threshold, no Deny on inherited rows, no
`requested_at` in the tool result.

## Problem

The scope approval banner (`web/src/app/(main)/function/tasks/detail/_components/scope-approval-banner.tsx`)
can only approve. An operator who does not want a host has two poor options:

- Delete the row (`DELETE /api/tasks/{id}/scope/{sid}`). The next `network_access`
  call for the same host inserts a fresh pending row, so the request comes back.
- Add an intercept block rule. That is a policy decision wider than one task's request.

The banner also gives no sense of time. `task_scope.created_at` exists but is not
returned by `ListTaskScope` or typed in `TaskScopeRow`, so an operator cannot tell a
request made a minute ago from one that has been waiting all day. The agent's
`reason` is returned but not shown.

## Goals

1. An operator can decline a pending request for this task, and the decline sticks:
   the agent gets `denied` on a repeat request instead of a new pending row.
2. Each pending request shows how long it has waited and why the agent asked.
3. Long-waiting requests stand out.

## Non-goals

- Auto-expiry of pending requests. Expiring silently either denies without an
  operator or recreates the row on the next request. Neither helps. Staleness is
  shown, not acted on.
- Notifying the agent when a request is approved or denied. Separate change.
- "Deny all". Approve all exists because bulk approval of a known target list is
  common; bulk denial is not, and is easy to misclick. Revisit if asked for.

## Semantics of Deny

Deny means "the operator declined this request for this task". It is **not** a block rule.

- It never grants egress (it cannot: egress reads only `approved_by_operator = true`,
  `db/task_scope_egress.go:112`).
- It does not block traffic that other approved scope already covers. If
  `example.com` is approved as a root domain and the operator denies a request for
  `api.example.com`, the proxy still allows `api.example.com`, and `network_access`
  still returns `in_scope` because the in-scope check runs before the store lookup
  (`agent/network_access.go:121`). The Deny tooltip must say this, and point to
  intercept block rules for an actual block.
- An operator can reverse a denial by approving the same host. Approval clears the denial.
- A denied row is not declared scope. It must not count towards coverage or make a
  host look declared.

## Data model

Migration `db/migrations/0042_task_scope_denied.sql` (next free number at time of writing):

```sql
ALTER TABLE task_scope ADD COLUMN IF NOT EXISTS denied_at TIMESTAMPTZ;
```

Mirror the column in `db/schema.sql`. Invariant: a row is never both approved and
denied. Every write that sets `approved_by_operator = TRUE` also sets `denied_at = NULL`.

`TaskScope` gains `CreatedAt time.Time` (`created_at`) and `DeniedAt *time.Time`
(`denied_at,omitempty`). `ListTaskScope` selects both.

Archive restore (`db/task_archives_restore.go`) uses `json_populate_recordset`, so an
older archive without `denied_at` restores as NULL (not denied). No change needed
beyond a test that proves it.

## Server

### New endpoint

`POST /api/tasks/{id}/scope/deny`, body `{"kind": "...", "value": "..."}`, same
permission as `POST /api/tasks/{id}/scope`.

- Normalise `kind`/`value` exactly as `addScopeInternal` does, so the banner's
  `kind:value` key matches the stored row. Factor the parse step out rather than copy it.
- `UPDATE task_scope SET denied_at = now() WHERE task_id = $1 AND <same conflict key>
  AND NOT approved_by_operator AND denied_at IS NULL`.
- 200 `{"ok": true, "denied": n}` when `n > 0`; 409 when the row exists but is
  already approved or denied; 404 when no row matches.

Keyed on `kind`/`value`, not row id, because the banner already collapses
duplicate rows under one key and approves by `kind`/`value`. Not a DELETE, because
deleting loses the decision.

### Writes that must respect a denial

| Path | File | Change |
|---|---|---|
| Operator approve | `upsertTaskScopeResult`, manual branch | `DO UPDATE SET ... denied_at = NULL`; extend the `WHERE` to `OR task_scope.denied_at IS NOT NULL` |
| Turbo promotion | `upsertTaskScopeResult`, turbo branch | add `AND task_scope.denied_at IS NULL` to the `WHERE` so Turbo never overrides an operator decline. The existing post-upsert `lookupTaskScope` already reloads the persisted state |
| Retarget | `db/retarget.go:206` | `denied_at = NULL` in its `DO UPDATE` |
| Agent and auto inserts | `ON CONFLICT DO NOTHING` | no change: they cannot clear a denial |

### Reads that must exclude denied rows

Add `AND denied_at IS NULL` (or the `ts.` form) to each:

- `declaredScopeFilter` and `covTargetCTE` (`db/task_scope.go:645` onwards): coverage denominator
- `isScopeExpansion`
- `HostInDeclaredScope`, `AppInDeclaredScope`

Before implementing, grep for every other `FROM task_scope` reader that treats
`source <> 'auto'` as "declared", and decide each one explicitly.

### `network_access`

`lookupTaskScope` returns the denial as well. In `declareNetworkAccess`, after
`AddAgentScope`:

```go
if denied {
    result["status"] = "denied"
    result["next_action"] = "the operator declined this request for this task; stop accessing this destination and do not request it again unless the operator approves it. This is not a network fault"
    return jsonResult(result)
}
```

The order of checks stays: hard deny, block rule, in scope, platform proxy, then
record and report denied or pending. Update the tool description's `denied`
sentence to cover an operator decline as well as block rules, and update
`docs/network-access.md`.

## Web

### Types and filter

- `TaskScopeRow`: add `created_at: string` and `denied_at?: string`.
- `pendingScopeApprovals`: skip rows with `denied_at`. When several rows collapse
  under one key, keep the **oldest** `created_at` (the request has waited since the
  first ask) and the first non-empty `reason`. Add both to `ScopeApproval`.

### Banner

Per chip, left to right: host label, age, Approve, Deny.

- Age: compact relative time from `created_at` ("4m", "2h", "3d"), refreshed with
  the existing 15 s poll. Full timestamp with time zone in the `title`.
- Stale: at 30 minutes or more, the chip gets a stronger border and the age reads
  "waiting 45m". The threshold is a constant in the component, not a setting.
- Reason: shown in the chip's `title` as "Agent's reason: ...". It is agent-written
  and may carry target text, so render it as plain text only (React escaping is
  enough; no markdown, no links).
- Deny: outline button, `aria-label` "Deny {value}". It uses the same fresh-read guard
  as `approve` before writing, and the same toasts pattern: success
  "Request denied for this task.", 409/404 "Already approved, denied or no longer pending."
- No Deny on inherited rows (`inherited: true`): the row belongs to another task. See
  open questions.
- Banner header text gains the oldest wait: "Unapproved scope entries: {count},
  oldest {age}."

### Denied rows elsewhere

The Test scope list on the task Overview should show denied rows as "Denied
{age} ago" with an Approve action, so a denial can be found and reversed. Without
this the only way to reverse one is to type the host into the add-scope form.

### i18n

New strings go in all eight locale files under `web/src/i18n/locales/`.

## Tests

- DB: deny sets `denied_at`; a repeat `AddAgentScope` leaves it denied; operator
  approve clears it; Turbo promotion does not clear it; denied rows are excluded from
  coverage, `isScopeExpansion` and `HostInDeclaredScope`; restore of an archive
  without the column.
- Agent: `network_access` returns `denied` for a denied row, and `in_scope` when other
  approved scope covers the host.
- Server: deny endpoint 200/404/409, and kind normalisation (an IP sent as `ip`
  matches a legacy `/32` `cidr` row the same way approve does).
- Web: `pendingScopeApprovals` skips denied rows and takes the oldest `created_at`
  across collapsed duplicates; banner renders age and the stale state.

## Open questions

1. Stale threshold: 30 minutes is a guess. Should it scale with the task's timeout budget?
2. Inherited rows: should Deny write a denied row on this task to shadow the
   inherited one, or stay unavailable?
3. Should `network_access` include `requested_at` in a pending result, so the agent
   can tell its request has been waiting? Small, but changes the tool contract.
