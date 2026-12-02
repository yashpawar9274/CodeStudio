CREATE TABLE IF NOT EXISTS public.codestudio_subjects (
  id text PRIMARY KEY,
  name text NOT NULL,
  title text NOT NULL,
  pdf_path text,
  pdf_filename text,
  pdf_uploaded_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS codestudio_subjects_name_lower_idx
  ON public.codestudio_subjects (lower(name));

CREATE TABLE IF NOT EXISTS public.codestudio_admin_accounts (
  email text PRIMARY KEY,
  password_hash text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.codestudio_login_attempts (
  attempt_key text PRIMARY KEY,
  failures integer NOT NULL,
  window_started_at timestamptz NOT NULL
);

UPDATE public.codestudio_subjects
SET pdf_path = NULL,
    pdf_filename = NULL,
    pdf_uploaded_at = NULL
WHERE pdf_path LIKE 'public/journals/%';
