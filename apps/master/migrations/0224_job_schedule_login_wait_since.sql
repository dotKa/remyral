-- p10-claude-login-health §3.4 (docs/design/p10-claude-login-health.md), issue #29: the job's login wait starts at the
-- first dispatch pass that found its runtime signed out. The start used to live only in the stored reasons
-- (`runtime_not_authenticated.waitingSince`), and every pass overwrites them with its own: a pass that found the machine
-- offline dropped the start, so a machine that dropped off once per wait period kept the job queued forever.
--
--  * job_schedule_status.login_wait_since   the earliest login-wait start of the job, carried across passes that store
--                                           other reasons; cleared when the job is placed. NULL = no login wait (or
--                                           written before this migration: the stored reason's start still counts).
--
-- Additive. Rollback: an older master never reads the column (it falls back to the reasons as before); to remove:
--   ALTER TABLE job_schedule_status DROP COLUMN login_wait_since;

ALTER TABLE job_schedule_status ADD COLUMN login_wait_since timestamptz NULL;
