CREATE TABLE IF NOT EXISTS public.codestudio_subjects (
  id text PRIMARY KEY,
  name text NOT NULL,
  title text NOT NULL,
  pdf_path text,
  pdf_filename text,
  pdf_uploaded_at timestamptz
);

ALTER TABLE public.codestudio_subjects
  DROP COLUMN IF EXISTS password_salt,
  DROP COLUMN IF EXISTS password_hash,
  DROP COLUMN IF EXISTS credential_source;

CREATE UNIQUE INDEX IF NOT EXISTS codestudio_subjects_name_lower_idx
  ON public.codestudio_subjects (lower(name));

CREATE TABLE IF NOT EXISTS public.codestudio_login_attempts (
  attempt_key text PRIMARY KEY,
  failures integer NOT NULL,
  window_started_at timestamptz NOT NULL
);

ALTER TABLE public.codestudio_subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.codestudio_login_attempts ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.record_codestudio_login_failure(p_attempt_key text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.codestudio_login_attempts (attempt_key, failures, window_started_at)
  VALUES (p_attempt_key, 1, now())
  ON CONFLICT (attempt_key) DO UPDATE SET
    failures = CASE
      WHEN public.codestudio_login_attempts.window_started_at < now() - interval '15 minutes' THEN 1
      ELSE public.codestudio_login_attempts.failures + 1
    END,
    window_started_at = CASE
      WHEN public.codestudio_login_attempts.window_started_at < now() - interval '15 minutes' THEN now()
      ELSE public.codestudio_login_attempts.window_started_at
    END;

  DELETE FROM public.codestudio_login_attempts
  WHERE window_started_at < now() - interval '1 day';
END;
$$;

REVOKE ALL ON FUNCTION public.record_codestudio_login_failure(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_codestudio_login_failure(text) TO service_role;
