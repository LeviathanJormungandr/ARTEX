# Explicit network access requests

`network_access({"host":"api.example.com","reason":"why the task needs it"})`
records an intended host/IP without DNS or a connection. It returns `in_scope`,
`approval_pending`, or `denied`; invalid input or unavailable policy is an error.
Task identity is platform-owned and model arguments cannot approve a request.

An out-of-scope declaration creates an unapproved Task Scope row. The operator
can approve it by adding the same domain/IP in Task → Overview → Test scope
(the existing POST scope API upgrades the row). Grants are task-wide, cover all
ports, and include subdomains. Repeated requests reuse the pending row. Pending
results tell the agent to wait or do independent work rather than poll.

The operator can instead deny a pending request from the scope approval banner
(`POST /api/tasks/{id}/scope/deny`). The row is kept and marked denied, so a
repeat request for the same host returns `denied` instead of a new pending row.
A denial declines that request for that task only: it is not a block rule, and
approved scope that already covers the host still applies (the declaration then
returns `in_scope`). Turbo never promotes a denied row. Approving the same host
clears the denial. Denied rows grant nothing and do not count as declared scope.

Approved scope is refreshed before subsequent sandbox commands and panel dials.
Revocation affects subsequent operations, not an already-open connection. Pause
the task for immediate revocation. A failed refresh prevents execution.

A matching host/IP block rule or common runner hard deny returns `denied`, even
when the task target gate is disabled. This declaration does not resolve DNS or
inspect runner-specific network ranges or URL paths: `in_scope` is not a promise
that a later connection will pass all runtime checks.
