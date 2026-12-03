-- p22-output-delivery §2 (docs/design/p22-output-delivery.md), issue #4: merges into one target run in the order they
-- were approved. `approved_at` comes from the master's clock and ties (every item of a bulk approval can carry the same
-- instant, and the test clock never moves on its own), so `ORDER BY approved_at` picked an arbitrary order and a later
-- merge of the same file could land first, refusing the earlier one with "conflicts: …".
--
--  * git_merge_requests.approval_seq   taken from one sequence when the request becomes `approved` (a person's
--                                      approval or the security policy); kept when a request is released back to
--                                      `approved` (CI still running), so it keeps its place. NULL = approved before
--                                      this migration (ordered first, then by approved_at).
--
-- Additive. Rollback: an older master never reads the column (it orders by approved_at as before); to remove:
--   ALTER TABLE git_merge_requests DROP COLUMN approval_seq;
--   DROP SEQUENCE git_merge_requests_approval_seq;

CREATE SEQUENCE git_merge_requests_approval_seq AS bigint;
ALTER TABLE git_merge_requests ADD COLUMN approval_seq bigint NULL;
CREATE INDEX git_merge_requests_approved_order ON git_merge_requests (target_branch, approval_seq)
  WHERE status IN ('approved', 'executing');
