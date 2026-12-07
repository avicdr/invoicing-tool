-- 0001_extensions_and_enums.sql
-- Core extensions and shared helper trigger functions for KhataScan.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Updated_at automatic timestamp trigger
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = timezone('utc', now());
  RETURN NEW;
END;
$$;

-- Append-only ledger guard (prevents UPDATE or DELETE on immutable ledger/audit tables)
CREATE OR REPLACE FUNCTION public.prevent_ledger_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_LEDGER_VIOLATION: Table % is append-only and cannot be %d.', TG_TABLE_NAME, TG_OP;
END;
$$;

-- Safe name normalization helper matching client normalization conventions
CREATE OR REPLACE FUNCTION public.normalize_catalog_text(input_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT regexp_replace(
    lower(trim(coalesce(input_text, ''))),
    '[^a-z0-9\u0900-\u097f]+',
    ' ',
    'g'
  );
$$;
