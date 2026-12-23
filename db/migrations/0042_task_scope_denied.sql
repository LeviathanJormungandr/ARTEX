-- Record an operator's decline of an agent's scope request. A denied row never
-- grants egress and is not declared scope; a repeat network_access request for
-- the same host reports denied instead of creating a new pending row. Operator
-- approval of the same entry clears it. A row is never approved and denied.
ALTER TABLE task_scope ADD COLUMN IF NOT EXISTS denied_at TIMESTAMPTZ;
