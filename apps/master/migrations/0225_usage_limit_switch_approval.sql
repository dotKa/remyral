-- p11-usage-limit-fallback §13.2 (docs/design/p11-usage-limit-fallback.md): "ask before switching runtime". When the
-- project's usage-limit policy asks for it, a parked job does not continue on a fallback runtime at once: it waits for
-- the reset (the existing wait path) and an approval request (action `runtime.fallback`) is opened; approving it moves
-- the pause to the stored fallback options. The worker's handoff (changes, plan steps, last message) is kept with the
-- pause for the approval card. Additive only: older code ignores the new columns and never opens such a request.

CREATE FUNCTION pg_temp.widen_check_0225(t text, c text, col text, extra text[]) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  def text;
  vals text[];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conname = c AND conrelid = t::regclass;
  IF def IS NULL THEN
    RAISE EXCEPTION 'constraint % not found', c;
  END IF;
  -- Either `col = ANY ('{a,b}'::text[])` (written by an earlier widening) or `col IN ('a', 'b')`.
  IF def ~ '\{' THEN
    vals := string_to_array(substring(def from '\{([^}]*)\}'), ',');
  ELSE
    SELECT array_agg(DISTINCT m[1]) INTO vals FROM regexp_matches(def, '''([A-Za-z0-9_.:-]+)''', 'g') AS m;
  END IF;
  IF coalesce(array_length(vals, 1), 0) < 2 THEN
    RAISE EXCEPTION 'could not read the values of %', c;
  END IF;
  vals := vals || extra;
  SELECT array_agg(DISTINCT v ORDER BY v) INTO vals FROM unnest(vals) AS v;
  EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, c);
  EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%I = ANY (%L::text[]))', t, c, col, vals);
END
$$;

SELECT pg_temp.widen_check_0225('approval_requests', 'approval_requests_action_check', 'action', ARRAY['runtime.fallback']);

-- The pause of a usage limit:
--   handoff            what the stopped runtime left (JOB_RESULT.paused.handoff; validated and bounded by the master)
--   switch_request_id  the open "continue on another runtime?" approval (NULL: none was asked)
--   switch_options     the fallback options an approval resumes with (the wait path keeps resume_options empty)
ALTER TABLE job_pauses
  ADD COLUMN handoff jsonb NULL CHECK (handoff IS NULL OR jsonb_typeof(handoff) = 'object'),
  ADD COLUMN switch_request_id uuid NULL REFERENCES approval_requests (id),
  ADD COLUMN switch_options jsonb NULL CHECK (switch_options IS NULL OR jsonb_typeof(switch_options) = 'array'),
  ADD CONSTRAINT job_pauses_switch_usage_limit CHECK (switch_request_id IS NULL OR cause = 'usage_limit');
CREATE INDEX job_pauses_switch_request_idx ON job_pauses (switch_request_id) WHERE switch_request_id IS NOT NULL;
