# Supabase Free Setup & Super Admin Bootstrap Guide

## 1. Create a Free Supabase Project

1. Go to [supabase.com](https://supabase.com) and create a new project on the **Free** plan.
2. Open **Project Settings → API** and copy:
   - **Project URL** → `VITE_SUPABASE_URL`
   - **anon / public key** → `VITE_SUPABASE_ANON_KEY`
3. Add only those two public values to `.env` (or Cloudflare Pages environment variables).
   > **NEVER** add `service_role` keys to `.env` with a `VITE_` prefix or any frontend code.

## 2. Apply SQL Migrations

Open **Supabase Dashboard → SQL Editor → New Query** and either:

- **One-step option (recommended)**: Paste the full contents of [`supabase/full_setup.sql`](../supabase/full_setup.sql) and click **Run** (this executes migrations `0001`–`0006` in order, backfills `profiles`, grants RPC permissions, and refreshes the PostgREST schema cache), **OR**
- **Per-file option**: Run each file in `supabase/migrations/` in exact order (or `supabase db push`):

1. `0001_extensions_and_enums.sql`
2. `0002_core_business_inventory.sql`
3. `0003_super_admin_and_subscriptions.sql`
4. `0004_security_functions_and_rls.sql`
5. `0005_transactional_business_rpcs.sql`
6. `0006_super_admin_rpcs.sql`

If you see `Could not find the function public.create_business_with_owner(p_payload) in the schema cache` when setting up a store, it means these migrations have not been executed on the connected Supabase project yet (or PostgREST needs `NOTIFY pgrst, 'reload schema';`).

Verify in Supabase Dashboard → **Database → Tables** that all 45 tables have **RLS Enabled** and **zero storage buckets** were created.

## 3. Initial Super Admin Bootstrap (One-Time Trusted Operation)

The application has **no public admin signup endpoint** and **no hardcoded admin credentials**.

1. Register your platform-owner account through normal Supabase Auth (`/auth` signup or Supabase Dashboard → **Authentication → Users → Add User**).
2. Copy the owner's `User UID` (UUID).
3. Run the trusted one-time local bootstrap script using your server-only `SUPABASE_SERVICE_ROLE_KEY` in a temporary shell session:
   ```bash
   SUPABASE_URL="https://YOUR_PROJECT.supabase.co" \
   SUPABASE_SERVICE_ROLE_KEY="YOUR_SERVICE_ROLE_KEY" \
   INITIAL_SUPER_ADMIN_USER_ID="YOUR_OWNER_USER_UUID" \
   node scripts/bootstrap-super-admin.mjs
   ```
   *(Alternatively, execute `SELECT public.bootstrap_initial_super_admin('YOUR_OWNER_USER_UUID');` directly inside the Supabase SQL Editor.)*
4. **Immediately disable the bootstrap mechanism** by running `scripts/disable-bootstrap.sql` in the Supabase SQL Editor:
   ```sql
   REVOKE ALL ON FUNCTION public.bootstrap_initial_super_admin(uuid) FROM PUBLIC;
   DROP FUNCTION IF EXISTS public.bootstrap_initial_super_admin(uuid);
   ```
5. Sign in with that account and navigate to `/admin`.

## 4. Granting, Extending & Revoking Subscriptions

- **Grant**: Open `/admin/subscriptions` → Click **Grant Subscription** → Choose Business, Plan (`FREE` / `STARTER` / `BUSINESS` / `PRO`), Duration (`7d`–`365d` or custom), Origin (`MANUAL`, `COMPLIMENTARY`, `TRIAL`, `PROMOTIONAL`), and optional internal note → Review summary → Confirm.
- **Extend**: Click **Extend** on a subscription row to add days from the existing UTC expiry timestamp (or explicitly reactivate an expired subscription).
- **Revoke**: Click **Revoke**, enter a mandatory reason, and confirm. Access is terminated immediately on the next database check while preserving all historical records.
