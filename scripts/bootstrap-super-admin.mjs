/**
 * One-time trusted server-side Super Admin bootstrap script.
 * Run locally by the platform owner ONLY during initial deployment:
 *
 *   SUPABASE_URL="https://YOUR_PROJECT.supabase.co" \
 *   SUPABASE_SERVICE_ROLE_KEY="YOUR_SERVICE_ROLE_KEY" \
 *   INITIAL_SUPER_ADMIN_USER_ID="USER_UUID" \
 *   node scripts/bootstrap-super-admin.mjs
 *
 * NEVER expose SUPABASE_SERVICE_ROLE_KEY in frontend code or VITE_* env vars.
 * Once completed, run scripts/disable-bootstrap.sql in the Supabase SQL editor.
 */
import { createClient } from '@supabase/supabase-js';

const url = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const userId = process.env.INITIAL_SUPER_ADMIN_USER_ID;

if (!url || !serviceKey || !userId) {
  console.error(
    'Missing required environment variables: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, INITIAL_SUPER_ADMIN_USER_ID',
  );
  process.exit(1);
}

const adminClient = createClient(url, serviceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const { data, error } = await adminClient.rpc('bootstrap_initial_super_admin', {
  p_user_id: userId,
});

if (error) {
  console.error('Super Admin bootstrap failed:', error.message);
  process.exit(1);
}

console.log('Super Admin bootstrap succeeded:', JSON.stringify(data));
console.log('Next step: Execute scripts/disable-bootstrap.sql in Supabase SQL Editor to remove the bootstrap function.');
