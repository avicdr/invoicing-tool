-- Execute this in the Supabase SQL Editor immediately after initial Super Admin bootstrap succeeds.
REVOKE ALL ON FUNCTION public.bootstrap_initial_super_admin(uuid) FROM PUBLIC;
DROP FUNCTION IF EXISTS public.bootstrap_initial_super_admin(uuid);
