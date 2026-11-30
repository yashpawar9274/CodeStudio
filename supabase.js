import { createClient } from '@supabase/supabase-js';

const subjectsTable = 'codestudio_subjects';
const loginAttemptsTable = 'codestudio_login_attempts';
let databaseClient;

export function getSupabaseDatabase() {
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    const error = new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured.');
    error.status = 503;
    throw error;
  }
  if (!databaseClient) {
    databaseClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    });
  }
  return databaseClient;
}

export function createSupabaseAuthClient() {
  const { SUPABASE_URL, SUPABASE_ANON_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    const error = new Error('SUPABASE_URL and SUPABASE_ANON_KEY must be configured.');
    error.status = 503;
    throw error;
  }
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });
}

export function getSupabaseAdminEmail() {
  const email = process.env.SUPABASE_ADMIN_EMAIL?.trim();
  if (!email) {
    const error = new Error('SUPABASE_ADMIN_EMAIL must be configured.');
    error.status = 503;
    throw error;
  }
  return email;
}

export async function querySupabase(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

export { subjectsTable, loginAttemptsTable };
