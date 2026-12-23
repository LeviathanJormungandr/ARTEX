"use client";

import { useEffect, useRef, useState } from "react";

import { ChevronDownIcon, ShieldAlertIcon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { api } from "@/lib/api";
import { ApiError } from "@/lib/api-fetch";
import { formatShortDateTime } from "@/lib/format";
import { setVisibleInterval } from "@/lib/polling";
import {
  formatScopeAge,
  pendingScopeApprovals,
  SCOPE_STALE_MS,
  type ScopeApproval,
  scopeAgeMs,
} from "@/lib/scope-approval";
import type { TaskEgressGrant, TaskScopeRow } from "@/lib/types";
import { cn } from "@/lib/utils";

const SCOPE_BANNER_INLINE_LIMIT = 6;

// Agent-added scope rows only cover the task until an operator promotes them;
// without this banner the worker just 403s.
export function ScopeApprovalBanner({ taskId }: { taskId: string }) {
  const [rows, setRows] = useState<TaskScopeRow[] | null>(null);
  const [egress, setEgress] = useState<TaskEgressGrant[]>([]);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const loadedTaskID = useRef<string | null>(null);
  const requestSeq = useRef(0);

  useEffect(() => {
    let live = true;
    if (loadedTaskID.current !== taskId) {
      loadedTaskID.current = taskId;
      setRows(null);
      setEgress([]);
    }
    const load = () => {
      const seq = ++requestSeq.current;
      return (
        api
          .taskScope(taskId)
          .then((result) => {
            if (!live || seq !== requestSeq.current) return;
            setRows(Array.isArray(result.scope) ? result.scope : []);
            setEgress(Array.isArray(result.egress) ? result.egress : []);
          })
          // A 503 without an asset store is expected; an unknown list renders nothing.
          .catch(() => {
            if (live && seq === requestSeq.current) setRows([]);
          })
      );
    };
    void load();
    const stop = setVisibleInterval(load, 15_000);
    return () => {
      live = false;
      stop();
    };
  }, [taskId]);

  const pending = rows ? pendingScopeApprovals(rows, taskId, egress) : [];
  if (!rows || pending.length === 0) return null;
  // Ages refresh with the 15 s poll, which re-renders the banner.
  const now = Date.now();
  const ageOf = (target: ScopeApproval) => scopeAgeMs(target.createdAt, now);
  const oldest = pending.reduce<number | null>((max, target) => {
    const age = ageOf(target);
    return age !== null && (max === null || age > max) ? age : max;
  }, null);
  // A long list (an agent can add hundreds of hosts) stays folded: the banner sits in
  // the sticky page header, and every row it takes comes out of the tab below it.
  const collapsible = pending.length > SCOPE_BANNER_INLINE_LIMIT;

  const approve = async (targets: ScopeApproval[]) => {
    setBusy(true);
    try {
      // Another operator may have approved the host since this banner loaded.
      // Posting the stale canonical target would then create an ip/cidr twin,
      // because the server conflict key includes kind. Read the current scope
      // first; if the read fails, abort the approval so the operator can retry
      // instead of writing from a stale snapshot.
      const fresh = await api.taskScope(taskId);
      const current = Array.isArray(fresh.scope) ? fresh.scope : [];
      const stillPending = new Set(
        pendingScopeApprovals(current, taskId, Array.isArray(fresh.egress) ? fresh.egress : []).map(
          (entry) => entry.key,
        ),
      );
      let wrote = false;
      for (const target of targets) {
        if (!stillPending.has(target.key)) continue;
        await api.addTaskScope(taskId, target.kind, target.value);
        wrote = true;
      }
      if (wrote) {
        toast.success(t("Scope approved. Worker egress opens on the task's next command."));
      } else {
        // Another operator approved or removed every selected entry before the
        // fresh read; do not claim a grant this click did not create.
        toast.info(t("Scope was already approved or is no longer pending."));
      }
    } catch {
      toast.error(t("Failed to approve scope."));
    } finally {
      // Approve all can fail part way; always show what the server now holds, and a
      // failed refresh must not turn a successful approval into an error toast.
      const seq = ++requestSeq.current;
      await api.taskScope(taskId).then(
        (result) => {
          if (seq !== requestSeq.current) return;
          setRows(Array.isArray(result.scope) ? result.scope : []);
          // Approving a company row freezes its egress server-side; refresh the
          // grants too so the IPs it now covers stop being listed as pending.
          setEgress(Array.isArray(result.egress) ? result.egress : []);
        },
        () => undefined,
      );
      setBusy(false);
    }
  };

  const refresh = async () => {
    const seq = ++requestSeq.current;
    await api.taskScope(taskId).then(
      (result) => {
        if (seq !== requestSeq.current) return;
        setRows(Array.isArray(result.scope) ? result.scope : []);
        setEgress(Array.isArray(result.egress) ? result.egress : []);
      },
      () => undefined,
    );
  };

  const deny = async (target: ScopeApproval) => {
    setBusy(true);
    try {
      // Same guard as approve: act only on what the server still holds as pending.
      const fresh = await api.taskScope(taskId);
      const current = Array.isArray(fresh.scope) ? fresh.scope : [];
      const stillPending = pendingScopeApprovals(current, taskId, Array.isArray(fresh.egress) ? fresh.egress : []).some(
        (entry) => entry.key === target.key,
      );
      if (!stillPending) {
        toast.info(t("Already approved, denied or no longer pending."));
        return;
      }
      await api.denyTaskScope(taskId, target.kind, target.value);
      toast.success(t("Request denied for this task."));
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 409)) {
        toast.info(t("Already approved, denied or no longer pending."));
      } else {
        toast.error(t("Failed to deny scope."));
      }
    } finally {
      await refresh();
      setBusy(false);
    }
  };

  return (
    <div
      role="alert"
      className="fade-in slide-in-from-top-1 flex shrink-0 animate-in flex-wrap items-center gap-x-2 gap-y-1 border-amber-500/40 border-b bg-amber-500/10 px-4 py-1.5 text-amber-900 text-xs duration-200 dark:text-amber-200"
    >
      <ShieldAlertIcon className="size-3.5 shrink-0" />
      <span className="font-semibold">{t("Scope approval needed")}</span>
      <span>
        {t(
          "Unapproved scope entries: {count}. Worker egress is deny-by-default, and an unapproved entry grants nothing until an operator approves it.",
          { count: pending.length },
        )}
        {oldest !== null && ` ${t("Oldest waiting: {age}.", { age: formatScopeAge(oldest) })}`}
      </span>
      {collapsible && (
        <Button size="xs" variant="outline" aria-expanded={expanded} onClick={() => setExpanded((open) => !open)}>
          <ChevronDownIcon className={cn("transition-transform", expanded && "rotate-180")} />
          {expanded ? t("Collapse") : t("Expand")}
        </Button>
      )}
      {pending.length > 1 && (
        <Button size="xs" disabled={busy} onClick={() => void approve(pending)}>
          {t("Approve all")}
        </Button>
      )}
      <div
        className={cn(
          "flex max-h-24 min-w-0 basis-full flex-wrap items-center gap-1 overflow-y-auto",
          collapsible && !expanded && "hidden",
        )}
      >
        {pending.map((target) => {
          const age = ageOf(target);
          const stale = age !== null && age >= SCOPE_STALE_MS;
          const compactAge = age === null ? "" : formatScopeAge(age);
          const ageText = compactAge === "now" ? t("now") : compactAge;
          // The agent's reason may carry target text: plain-text tooltip only.
          const title = [
            target.reason ? t("Agent's reason: {reason}", { reason: target.reason }) : "",
            target.createdAt
              ? t("Requested {time}", { time: formatShortDateTime(target.createdAt, { year: true }) })
              : "",
          ]
            .filter(Boolean)
            .join("\n");
          return (
            <span
              key={target.key}
              title={title || undefined}
              className={cn(
                "inline-flex items-center gap-1 rounded-md border bg-background/60 py-0.5 pr-0.5 pl-1.5",
                stale ? "border-2 border-amber-600 dark:border-amber-400" : "border-amber-500/40",
              )}
            >
              <span className="font-mono">{target.label}</span>
              {age !== null && (
                <span className={cn("tabular-nums", stale ? "font-semibold" : "opacity-70")}>
                  {stale ? t("waiting {age}", { age: ageText }) : ageText}
                </span>
              )}
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                aria-label={t("Approve {value}", { value: target.label })}
                onClick={() => void approve([target])}
              >
                {t("Approve")}
              </Button>
              {!target.inherited && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  aria-label={t("Deny {value}", { value: target.label })}
                  title={t(
                    "Decline this request for this task. Not a block rule: approved scope that already covers this host still applies. Use an intercept block rule to block it.",
                  )}
                  onClick={() => void deny(target)}
                >
                  {t("Deny")}
                </Button>
              )}
            </span>
          );
        })}
      </div>
    </div>
  );
}
