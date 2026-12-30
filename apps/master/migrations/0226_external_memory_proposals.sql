-- p23-shared-agent-memory (docs/design/p23-shared-agent-memory.md, ADR-0070): agents that run OUTSIDE Remyral (a
-- person's local Claude Code, Codex CLI, Gemini CLI …) propose memory through the `remyral-worker memory-mcp` stdio
-- server, authenticated with that person's API token (scope `memory:propose`). Their proposals are ordinary memory
-- suggestions — secret scan, de-duplication, auto-learning policy, review — never records.
--
--  * memory_suggestions.source: new value 'external' (no job: such a suggestion may be pending without a job, like
--    'chat').
--  * memory_suggestions.external_agent: which agent said it ('claude-code', 'codex', 'gemini-cli', 'opencode', 'pi',
--    'other'); NOT NULL exactly for 'external'.
--  * memory_suggestions.api_token_id: the token it came through (provenance "external agent: <agent>, via token <id>";
--    SET NULL when the token row is deleted — the audit event keeps the id).
--
-- Additive. Rollback: an older master's views read `source` through a fixed enum and would fail on 'external' rows,
-- so before rolling back:  UPDATE memory_suggestions SET state = 'dismissed', decided_at = now()
--   WHERE source = 'external' AND state = 'pending';  DELETE FROM memory_suggestions WHERE source = 'external';
-- then restore the constraints of 0092 / 0076 and drop the two columns.

-- 1. The source enum (0092 wrote it as `source IN (...)`).
ALTER TABLE memory_suggestions DROP CONSTRAINT memory_suggestions_source_check;
ALTER TABLE memory_suggestions ADD CONSTRAINT memory_suggestions_source_check
  CHECK (source IN ('job', 'agent_summary', 'chat', 'agent', 'external'));

-- 2. 0076's unnamed "a pending suggestion has a job unless it is from the chat" check: found by its definition (its
--    generated name is not something to rely on) and replaced by a named one that also allows 'external'.
DO $$
DECLARE
  c text;
BEGIN
  SELECT conname INTO c FROM pg_constraint
   WHERE conrelid = 'memory_suggestions'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) ~ 'job_id IS NOT NULL'
     AND pg_get_constraintdef(oid) ~ '''chat'''
     AND conname <> 'memory_suggestions_agent_shape';
  IF c IS NULL THEN
    RAISE EXCEPTION 'memory_suggestions: the pending-needs-a-job check was not found';
  END IF;
  EXECUTE format('ALTER TABLE memory_suggestions DROP CONSTRAINT %I', c);
END;
$$;
ALTER TABLE memory_suggestions ADD CONSTRAINT memory_suggestions_pending_source
  CHECK (source IN ('chat', 'external') OR job_id IS NOT NULL OR state <> 'pending');

-- 3. Provenance of an external proposal.
ALTER TABLE memory_suggestions
  ADD COLUMN external_agent text NULL
    CHECK (external_agent IS NULL OR external_agent IN ('claude-code', 'codex', 'gemini-cli', 'opencode', 'pi', 'other')),
  ADD COLUMN api_token_id uuid NULL REFERENCES api_tokens (id) ON DELETE SET NULL,
  ADD CONSTRAINT memory_suggestions_external_shape
    CHECK ((source = 'external') = (external_agent IS NOT NULL));

-- The per-token and per-person hourly / daily caps count these.
CREATE INDEX memory_suggestions_external_token ON memory_suggestions (api_token_id, created_at)
  WHERE source = 'external';
CREATE INDEX memory_suggestions_external_user ON memory_suggestions (created_by, created_at)
  WHERE source = 'external';
