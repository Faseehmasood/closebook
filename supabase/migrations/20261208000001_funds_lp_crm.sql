-- =============================================================================
-- Closebook — Cycle 3 Migration: Funds & Institutional LP CRM
-- =============================================================================
-- Tables: `funds`, `lp_institutions`, `lp_contacts` (all tenant-scoped, RLS on).
--
-- Authority layers (every layer is required; none replaces another):
--   1. Column-level grants: clients can never write ids, actors, versions or
--      immutable columns. `anon` and `service_role` hold NO privileges at all.
--   2. RLS: reads for active owner/admin/deal_lead, writes only in non-sandbox
--      organizations (funds: owner/admin only).
--   3. `trg_10_guard`: sandbox lock, immutability, archive rules, server-set
--      actor/timestamp/version columns.
--
-- Trusted seed exception: the sandbox lock and the INSERT server-field overrides
-- are skipped ONLY for a direct `postgres` / `supabase_admin` session that has
-- not switched role and carries no JWT (see `private.is_trusted_seed_session`).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Domain Enums
-- -----------------------------------------------------------------------------
CREATE TYPE public.investment_strategy AS ENUM (
  'buyout',
  'growth_equity',
  'venture_capital',
  'private_credit',
  'infrastructure',
  'real_estate',
  'secondaries',
  'fund_of_funds',
  'natural_resources',
  'special_situations'
);

CREATE TYPE public.fund_status AS ENUM (
  'planning',
  'raising',
  'closed',
  'archived'
);

CREATE TYPE public.lp_institution_type AS ENUM (
  'public_pension',
  'corporate_pension',
  'endowment',
  'foundation',
  'sovereign_wealth_fund',
  'insurance_company',
  'family_office',
  'fund_of_funds',
  'bank',
  'outsourced_cio',
  'other'
);

-- -----------------------------------------------------------------------------
-- 2. Tables & Indexes
-- -----------------------------------------------------------------------------
-- `created_by` / `updated_by` / `archived_by` intentionally have NO FK to
-- `auth.users`: they are historical actor ids and never cascade-mutate rows.

CREATE TABLE public.funds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_key TEXT GENERATED ALWAYS AS (
    lower(regexp_replace(btrim(normalize(name, NFKC)), '\s+', ' ', 'g'))
  ) STORED,
  strategy public.investment_strategy NOT NULL,
  vintage_year SMALLINT,
  currency TEXT NOT NULL,
  target_size_cents BIGINT NOT NULL,
  hard_cap_cents BIGINT,
  status public.fund_status NOT NULL DEFAULT 'planning',
  row_version INTEGER NOT NULL DEFAULT 1,
  created_by UUID,
  updated_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT funds_org_id_unique UNIQUE (organization_id, id),
  CONSTRAINT funds_org_name_key UNIQUE (organization_id, name_key),
  CONSTRAINT funds_name_length_chk CHECK (char_length(btrim(name)) BETWEEN 2 AND 160),
  CONSTRAINT funds_vintage_year_chk CHECK (vintage_year IS NULL OR vintage_year BETWEEN 1980 AND 2100),
  CONSTRAINT funds_currency_chk CHECK (currency IN ('USD', 'EUR', 'GBP')),
  CONSTRAINT funds_target_size_chk CHECK (
    target_size_cents > 0 AND target_size_cents <= 9007199254740991
  ),
  CONSTRAINT funds_hard_cap_chk CHECK (
    hard_cap_cents IS NULL
    OR (hard_cap_cents >= target_size_cents AND hard_cap_cents <= 9007199254740991)
  )
);

CREATE INDEX idx_funds_org_status ON public.funds (organization_id, status);
CREATE INDEX idx_funds_org_name_key_id ON public.funds (organization_id, name_key, id);

CREATE TABLE public.lp_institutions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_key TEXT GENERATED ALWAYS AS (
    lower(regexp_replace(btrim(normalize(name, NFKC)), '\s+', ' ', 'g'))
  ) STORED,
  institution_type public.lp_institution_type NOT NULL,
  country_code TEXT,
  mandate_strategies public.investment_strategy[] NOT NULL DEFAULT '{}',
  check_size_currency TEXT,
  check_size_min_cents BIGINT,
  check_size_max_cents BIGINT,
  -- Open-ended bounds for range filtering (rows with no ticket data have a NULL currency).
  check_size_min_eff BIGINT GENERATED ALWAYS AS (COALESCE(check_size_min_cents, 0)) STORED,
  check_size_max_eff BIGINT GENERATED ALWAYS AS (COALESCE(check_size_max_cents, 9007199254740991)) STORED,
  archived_at TIMESTAMPTZ,
  archived_by UUID,
  row_version INTEGER NOT NULL DEFAULT 1,
  created_by UUID,
  updated_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT lp_institutions_org_id_unique UNIQUE (organization_id, id),
  CONSTRAINT lp_institutions_name_length_chk CHECK (char_length(btrim(name)) BETWEEN 2 AND 200),
  CONSTRAINT lp_institutions_country_code_chk CHECK (country_code IS NULL OR country_code ~ '^[A-Z]{2}$'),
  -- CASE guards `array_position`, which errors on multi-dimensional arrays.
  CONSTRAINT lp_institutions_mandate_strategies_chk CHECK (
    CASE
      WHEN COALESCE(array_ndims(mandate_strategies), 1) = 1
        THEN cardinality(mandate_strategies) <= 10
          AND array_position(mandate_strategies, NULL) IS NULL
      ELSE false
    END
  ),
  CONSTRAINT lp_institutions_check_size_currency_chk CHECK (
    check_size_currency IS NULL OR check_size_currency IN ('USD', 'EUR', 'GBP')
  ),
  CONSTRAINT lp_institutions_check_size_min_chk CHECK (
    check_size_min_cents IS NULL
    OR (check_size_min_cents > 0 AND check_size_min_cents <= 9007199254740991)
  ),
  CONSTRAINT lp_institutions_check_size_max_chk CHECK (
    check_size_max_cents IS NULL
    OR (check_size_max_cents > 0 AND check_size_max_cents <= 9007199254740991)
  ),
  CONSTRAINT lp_institutions_check_size_order_chk CHECK (
    check_size_min_cents IS NULL
    OR check_size_max_cents IS NULL
    OR check_size_max_cents >= check_size_min_cents
  ),
  CONSTRAINT lp_institutions_check_size_pairing_chk CHECK (
    (check_size_min_cents IS NULL AND check_size_max_cents IS NULL AND check_size_currency IS NULL)
    OR (
      (check_size_min_cents IS NOT NULL OR check_size_max_cents IS NOT NULL)
      AND check_size_currency IS NOT NULL
    )
  )
);

CREATE UNIQUE INDEX uq_lp_institutions_org_name_active
  ON public.lp_institutions (organization_id, name_key)
  WHERE archived_at IS NULL;
CREATE INDEX idx_lp_institutions_org_name_key_id
  ON public.lp_institutions (organization_id, name_key, id);
CREATE INDEX idx_lp_institutions_org_type
  ON public.lp_institutions (organization_id, institution_type);
CREATE INDEX idx_lp_institutions_org_country
  ON public.lp_institutions (organization_id, country_code);
CREATE INDEX idx_lp_institutions_mandate_strategies
  ON public.lp_institutions USING GIN (mandate_strategies);

CREATE TABLE public.lp_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  lp_institution_id UUID NOT NULL,
  full_name TEXT NOT NULL,
  title TEXT,
  email TEXT,
  phone TEXT,
  is_primary BOOLEAN NOT NULL DEFAULT false,
  archived_at TIMESTAMPTZ,
  archived_by UUID,
  row_version INTEGER NOT NULL DEFAULT 1,
  created_by UUID,
  updated_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT lp_contacts_org_id_unique UNIQUE (organization_id, id),
  -- Composite FK: a contact can never point at another tenant's institution.
  CONSTRAINT lp_contacts_institution_fk FOREIGN KEY (organization_id, lp_institution_id)
    REFERENCES public.lp_institutions (organization_id, id) ON DELETE CASCADE,
  CONSTRAINT lp_contacts_full_name_chk CHECK (char_length(btrim(full_name)) BETWEEN 1 AND 160),
  CONSTRAINT lp_contacts_title_chk CHECK (title IS NULL OR char_length(title) <= 120),
  CONSTRAINT lp_contacts_email_chk CHECK (
    email IS NULL
    OR (
      email = lower(btrim(email))
      AND char_length(email) BETWEEN 3 AND 254
      AND email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    )
  ),
  CONSTRAINT lp_contacts_phone_chk CHECK (
    phone IS NULL OR (char_length(phone) BETWEEN 4 AND 40 AND phone ~ '^[0-9+(). -]+$')
  ),
  CONSTRAINT lp_contacts_archived_not_primary_chk CHECK (NOT (is_primary AND archived_at IS NOT NULL))
);

CREATE INDEX idx_lp_contacts_org_institution
  ON public.lp_contacts (organization_id, lp_institution_id, full_name);
-- Tenant-scoped on purpose: the composite FK already ties an institution to one organization,
-- so this is equally strict, and a cross-tenant insert cannot probe another tenant's primary
-- (unique indexes are checked before the FK).
CREATE UNIQUE INDEX uq_lp_contacts_one_primary
  ON public.lp_contacts (organization_id, lp_institution_id)
  WHERE is_primary AND archived_at IS NULL;
CREATE UNIQUE INDEX uq_lp_contacts_org_institution_email_active
  ON public.lp_contacts (organization_id, lp_institution_id, email)
  WHERE email IS NOT NULL AND archived_at IS NULL;

-- -----------------------------------------------------------------------------
-- 3. Row-Level Security & Grants
-- -----------------------------------------------------------------------------
ALTER TABLE public.funds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lp_institutions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lp_contacts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.funds, public.lp_institutions, public.lp_contacts
  FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON public.funds, public.lp_institutions, public.lp_contacts TO authenticated;

GRANT INSERT (
  organization_id, name, strategy, vintage_year, currency, target_size_cents, hard_cap_cents, status
) ON public.funds TO authenticated;
GRANT UPDATE (
  name, strategy, vintage_year, target_size_cents, hard_cap_cents, status
) ON public.funds TO authenticated;

GRANT INSERT (
  organization_id, name, institution_type, country_code, mandate_strategies,
  check_size_currency, check_size_min_cents, check_size_max_cents
) ON public.lp_institutions TO authenticated;
GRANT UPDATE (
  name, institution_type, country_code, mandate_strategies,
  check_size_currency, check_size_min_cents, check_size_max_cents, archived_at
) ON public.lp_institutions TO authenticated;

GRANT INSERT (
  organization_id, lp_institution_id, full_name, title, email, phone, is_primary
) ON public.lp_contacts TO authenticated;
GRANT UPDATE (
  full_name, title, email, phone, is_primary, archived_at
) ON public.lp_contacts TO authenticated;
GRANT DELETE ON public.lp_contacts TO authenticated;

-- -----------------------------------------------------------------------------
-- 4. RLS Helper Functions
-- -----------------------------------------------------------------------------
CREATE FUNCTION private.current_user_org_ids(p_roles public.org_member_role[])
RETURNS SETOF UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT om.organization_id
  FROM public.organization_members om
  WHERE om.user_id = (SELECT auth.uid())
    AND om.status = 'active'
    AND om.role = ANY (p_roles);
$$;

REVOKE ALL ON FUNCTION private.current_user_org_ids(public.org_member_role[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.current_user_org_ids(public.org_member_role[]) TO authenticated;

CREATE FUNCTION private.current_user_writable_org_ids(p_roles public.org_member_role[])
RETURNS SETOF UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT om.organization_id
  FROM public.organization_members om
  JOIN public.organizations o ON o.id = om.organization_id
  WHERE om.user_id = (SELECT auth.uid())
    AND om.status = 'active'
    AND om.role = ANY (p_roles)
    AND NOT o.is_sandbox;
$$;

REVOKE ALL ON FUNCTION private.current_user_writable_org_ids(public.org_member_role[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.current_user_writable_org_ids(public.org_member_role[]) TO authenticated;

-- -----------------------------------------------------------------------------
-- 5. Policies
-- -----------------------------------------------------------------------------
CREATE POLICY "funds_select_internal_team" ON public.funds
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[])
    )
  );

CREATE POLICY "funds_insert_owner_admin" ON public.funds
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_writable_org_ids(ARRAY['owner', 'admin']::public.org_member_role[])
    )
  );

CREATE POLICY "funds_update_owner_admin" ON public.funds
  FOR UPDATE TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner', 'admin']::public.org_member_role[])
    )
  )
  WITH CHECK (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_writable_org_ids(ARRAY['owner', 'admin']::public.org_member_role[])
    )
  );

CREATE POLICY "lp_institutions_select_internal_team" ON public.lp_institutions
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[])
    )
  );

CREATE POLICY "lp_institutions_insert_internal_team" ON public.lp_institutions
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_writable_org_ids(ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[])
    )
  );

CREATE POLICY "lp_institutions_update_internal_team" ON public.lp_institutions
  FOR UPDATE TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[])
    )
  )
  WITH CHECK (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_writable_org_ids(ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[])
    )
  );

CREATE POLICY "lp_contacts_select_internal_team" ON public.lp_contacts
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[])
    )
  );

CREATE POLICY "lp_contacts_insert_internal_team" ON public.lp_contacts
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_writable_org_ids(ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[])
    )
  );

CREATE POLICY "lp_contacts_update_internal_team" ON public.lp_contacts
  FOR UPDATE TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[])
    )
  )
  WITH CHECK (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_writable_org_ids(ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[])
    )
  );

CREATE POLICY "lp_contacts_delete_owner_admin" ON public.lp_contacts
  FOR DELETE TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_writable_org_ids(ARRAY['owner', 'admin']::public.org_member_role[])
    )
  );

-- -----------------------------------------------------------------------------
-- 6. Guard Support Functions (only callable from the definer triggers below)
-- -----------------------------------------------------------------------------

-- TRUE only for a direct migration/seed session. `session_user` and the `role`
-- setting are not changed by SECURITY DEFINER, so a PostgREST caller (session_user
-- `authenticator`) or a `SET ROLE` caller can never satisfy this. Missing JWT
-- claims alone never authorize anything.
CREATE FUNCTION private.is_trusted_seed_session()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT session_user IN ('postgres', 'supabase_admin')
    AND COALESCE(current_setting('role', true), 'none') IN ('none', 'postgres', 'supabase_admin')
    AND NULLIF(current_setting('request.jwt.claims', true), '') IS NULL
    AND (SELECT auth.uid()) IS NULL;
$$;

REVOKE ALL ON FUNCTION private.is_trusted_seed_session() FROM PUBLIC, anon, authenticated;

-- TRUE for an RLS-bound (`authenticated`) caller who is not on this organization's
-- internal team, including one with no uid. INSERT guards then return early WITHOUT
-- reading the sandbox flag or locking anything, and RLS rejects the row (no sandbox
-- oracle, no foreign locks). Every other role still goes through the sandbox lock.
CREATE FUNCTION private.crm_is_rls_bound_outsider(p_organization_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  -- A NULL uid has no membership, so it always counts as an outsider here.
  SELECT COALESCE(current_setting('role', true), '') = 'authenticated'
    AND NOT COALESCE(
      private.current_user_org_role(p_organization_id) IN ('owner', 'admin', 'deal_lead'),
      false
    );
$$;

REVOKE ALL ON FUNCTION private.crm_is_rls_bound_outsider(UUID) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION private.crm_assert_org_writable(p_organization_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.organizations o
    WHERE o.id = p_organization_id AND o.is_sandbox
  ) THEN
    RAISE EXCEPTION 'SANDBOX_LOCKED: Sandbox organizations are read-only'
      USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION private.crm_assert_org_writable(UUID) FROM PUBLIC, anon, authenticated;

-- Archive / unarchive requires an active owner or admin. NULL-safe on purpose:
-- a caller with no membership (NULL role) must be rejected, not skipped.
CREATE FUNCTION private.crm_assert_can_archive(p_organization_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF COALESCE(private.current_user_org_role(p_organization_id) IN ('owner', 'admin'), false) IS NOT TRUE THEN
    RAISE EXCEPTION 'FORBIDDEN: Only owners or admins may archive or restore records'
      USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION private.crm_assert_can_archive(UUID) FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 7. Guard Triggers (`trg_10_guard` sorts before `trg_20_primary`)
-- -----------------------------------------------------------------------------
-- Generated columns are not yet computed inside BEFORE triggers, so the guards
-- only ever compare stored base columns.

CREATE FUNCTION private.trg_funds_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_trusted BOOLEAN;
  v_was_archived BOOLEAN;
  v_will_be_archived BOOLEAN;
BEGIN
  v_trusted := private.is_trusted_seed_session();

  IF TG_OP = 'INSERT' THEN
    IF NOT v_trusted THEN
      NEW.created_by := (SELECT auth.uid());
      NEW.updated_by := (SELECT auth.uid());
      NEW.created_at := now();
      NEW.updated_at := now();
      NEW.row_version := 1;

      IF private.crm_is_rls_bound_outsider(NEW.organization_id) THEN
        RETURN NEW;
      END IF;
      PERFORM private.crm_assert_org_writable(NEW.organization_id);
    END IF;
    RETURN NEW;
  END IF;

  IF NOT v_trusted THEN
    PERFORM private.crm_assert_org_writable(OLD.organization_id);
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.currency IS DISTINCT FROM OLD.currency
  THEN
    RAISE EXCEPTION 'IMMUTABLE_COLUMN: funds identity, tenant, currency and creation fields cannot be modified'
      USING ERRCODE = '42501';
  END IF;

  v_was_archived := OLD.status = 'archived';
  v_will_be_archived := NEW.status = 'archived';

  IF v_was_archived IS DISTINCT FROM v_will_be_archived AND NOT v_trusted THEN
    PERFORM private.crm_assert_can_archive(OLD.organization_id);
  END IF;

  IF v_was_archived THEN
    IF v_will_be_archived
       OR NEW.name IS DISTINCT FROM OLD.name
       OR NEW.strategy IS DISTINCT FROM OLD.strategy
       OR NEW.vintage_year IS DISTINCT FROM OLD.vintage_year
       OR NEW.target_size_cents IS DISTINCT FROM OLD.target_size_cents
       OR NEW.hard_cap_cents IS DISTINCT FROM OLD.hard_cap_cents
    THEN
      RAISE EXCEPTION 'ARCHIVED_RECORD: Archived funds are read-only until restored'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  NEW.updated_at := now();
  NEW.updated_by := (SELECT auth.uid());
  NEW.row_version := OLD.row_version + 1;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_funds_guard() FROM PUBLIC, anon, authenticated;

CREATE FUNCTION private.trg_lp_institutions_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_trusted BOOLEAN;
  v_was_archived BOOLEAN;
  v_will_be_archived BOOLEAN;
BEGIN
  v_trusted := private.is_trusted_seed_session();

  IF TG_OP = 'INSERT' THEN
    IF NOT v_trusted THEN
      NEW.created_by := (SELECT auth.uid());
      NEW.updated_by := (SELECT auth.uid());
      NEW.created_at := now();
      NEW.updated_at := now();
      NEW.row_version := 1;
      NEW.archived_at := NULL;
      NEW.archived_by := NULL;

      IF private.crm_is_rls_bound_outsider(NEW.organization_id) THEN
        RETURN NEW;
      END IF;
      PERFORM private.crm_assert_org_writable(NEW.organization_id);
    END IF;
  ELSE
    IF NOT v_trusted THEN
      PERFORM private.crm_assert_org_writable(OLD.organization_id);
    END IF;

    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_COLUMN: lp_institutions identity, tenant and creation fields cannot be modified'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Canonical mandate list: distinct, enum-declaration order. Multi-dimensional input is
  -- left untouched so the CHECK constraint rejects it.
  IF NEW.mandate_strategies IS NOT NULL AND COALESCE(array_ndims(NEW.mandate_strategies), 1) = 1 THEN
    NEW.mandate_strategies := ARRAY(
      SELECT DISTINCT s.strategy
      FROM unnest(NEW.mandate_strategies) AS s(strategy)
      ORDER BY 1
    );
  END IF;

  IF TG_OP = 'INSERT' THEN
    RETURN NEW;
  END IF;

  v_was_archived := OLD.archived_at IS NOT NULL;
  v_will_be_archived := NEW.archived_at IS NOT NULL;

  IF v_was_archived IS DISTINCT FROM v_will_be_archived AND NOT v_trusted THEN
    PERFORM private.crm_assert_can_archive(OLD.organization_id);
  END IF;

  -- Archive metadata is server-owned: clients only express "archived" vs "not archived".
  IF v_will_be_archived AND NOT v_was_archived THEN
    NEW.archived_at := now();
    NEW.archived_by := (SELECT auth.uid());
  ELSIF NOT v_will_be_archived THEN
    NEW.archived_at := NULL;
    NEW.archived_by := NULL;
  ELSE
    NEW.archived_at := OLD.archived_at;
    NEW.archived_by := OLD.archived_by;
  END IF;

  -- Only a restore is allowed on an archived row; the same statement may also rename it
  -- (to resolve a name collision) and nothing else.
  IF v_was_archived THEN
    IF v_will_be_archived
       OR NEW.institution_type IS DISTINCT FROM OLD.institution_type
       OR NEW.country_code IS DISTINCT FROM OLD.country_code
       OR NEW.mandate_strategies IS DISTINCT FROM OLD.mandate_strategies
       OR NEW.check_size_currency IS DISTINCT FROM OLD.check_size_currency
       OR NEW.check_size_min_cents IS DISTINCT FROM OLD.check_size_min_cents
       OR NEW.check_size_max_cents IS DISTINCT FROM OLD.check_size_max_cents
    THEN
      RAISE EXCEPTION 'ARCHIVED_RECORD: Archived institutions are read-only until restored'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  NEW.updated_at := now();
  NEW.updated_by := (SELECT auth.uid());
  NEW.row_version := OLD.row_version + 1;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_lp_institutions_guard() FROM PUBLIC, anon, authenticated;

CREATE FUNCTION private.trg_lp_contacts_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_trusted BOOLEAN;
  v_was_archived BOOLEAN;
  v_will_be_archived BOOLEAN;
  v_parent_archived_at TIMESTAMPTZ;
BEGIN
  v_trusted := private.is_trusted_seed_session();

  IF TG_OP = 'DELETE' THEN
    -- Cascades: the parent organization or institution row is already gone.
    IF NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = OLD.organization_id)
       OR NOT EXISTS (
         SELECT 1 FROM public.lp_institutions i
         WHERE i.id = OLD.lp_institution_id AND i.organization_id = OLD.organization_id
       )
    THEN
      RETURN OLD;
    END IF;

    IF NOT v_trusted THEN
      PERFORM private.crm_assert_org_writable(OLD.organization_id);
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NOT v_trusted THEN
      NEW.created_by := (SELECT auth.uid());
      NEW.updated_by := (SELECT auth.uid());
      NEW.created_at := now();
      NEW.updated_at := now();
      NEW.row_version := 1;
      NEW.archived_at := NULL;
      NEW.archived_by := NULL;

      IF private.crm_is_rls_bound_outsider(NEW.organization_id) THEN
        RETURN NEW;
      END IF;
      PERFORM private.crm_assert_org_writable(NEW.organization_id);
    END IF;

    -- Matched by BOTH id and the (authorized) organization: never touches a foreign row.
    SELECT i.archived_at
    INTO v_parent_archived_at
    FROM public.lp_institutions i
    WHERE i.id = NEW.lp_institution_id AND i.organization_id = NEW.organization_id
    FOR SHARE;

    IF NOT FOUND THEN
      RETURN NEW; -- lp_contacts_institution_fk rejects it (23503)
    END IF;

    IF v_parent_archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'ARCHIVED_RECORD: Contacts cannot be added to an archived institution'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NOT v_trusted THEN
    PERFORM private.crm_assert_org_writable(OLD.organization_id);
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.lp_institution_id IS DISTINCT FROM OLD.lp_institution_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'IMMUTABLE_COLUMN: lp_contacts identity, tenant, institution and creation fields cannot be modified'
      USING ERRCODE = '42501';
  END IF;

  v_was_archived := OLD.archived_at IS NOT NULL;
  v_will_be_archived := NEW.archived_at IS NOT NULL;

  IF v_was_archived IS DISTINCT FROM v_will_be_archived AND NOT v_trusted THEN
    PERFORM private.crm_assert_can_archive(OLD.organization_id);
  END IF;

  IF v_will_be_archived AND NOT v_was_archived THEN
    NEW.archived_at := now();
    NEW.archived_by := (SELECT auth.uid());
    NEW.is_primary := false;
  ELSIF NOT v_will_be_archived THEN
    NEW.archived_at := NULL;
    NEW.archived_by := NULL;
  ELSE
    NEW.archived_at := OLD.archived_at;
    NEW.archived_by := OLD.archived_by;
  END IF;

  IF v_was_archived THEN
    IF v_will_be_archived
       OR NEW.full_name IS DISTINCT FROM OLD.full_name
       OR NEW.title IS DISTINCT FROM OLD.title
       OR NEW.phone IS DISTINCT FROM OLD.phone
       OR NEW.is_primary IS DISTINCT FROM OLD.is_primary
    THEN
      RAISE EXCEPTION 'ARCHIVED_RECORD: Archived contacts are read-only until restored'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT i.archived_at
  INTO v_parent_archived_at
  FROM public.lp_institutions i
  WHERE i.id = OLD.lp_institution_id AND i.organization_id = OLD.organization_id
  FOR SHARE;

  -- Under an archived institution the only permitted update is archiving the contact itself.
  IF v_parent_archived_at IS NOT NULL THEN
    IF NOT (v_will_be_archived AND NOT v_was_archived)
       OR NEW.full_name IS DISTINCT FROM OLD.full_name
       OR NEW.title IS DISTINCT FROM OLD.title
       OR NEW.email IS DISTINCT FROM OLD.email
       OR NEW.phone IS DISTINCT FROM OLD.phone
    THEN
      RAISE EXCEPTION 'ARCHIVED_RECORD: Contacts of an archived institution are read-only'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  NEW.updated_at := now();
  NEW.updated_by := (SELECT auth.uid());
  NEW.row_version := OLD.row_version + 1;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_lp_contacts_guard() FROM PUBLIC, anon, authenticated;

-- SECURITY INVOKER: the demotion runs with the caller's own privileges and RLS.
CREATE FUNCTION private.trg_lp_contacts_primary()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NEW.is_primary THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.lp_institutions i
      WHERE i.organization_id = NEW.organization_id AND i.id = NEW.lp_institution_id
    ) THEN
      RETURN NEW;
    END IF;

    UPDATE public.lp_contacts
    SET is_primary = false
    WHERE organization_id = NEW.organization_id
      AND lp_institution_id = NEW.lp_institution_id
      AND id <> NEW.id
      AND is_primary;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_lp_contacts_primary() FROM PUBLIC, anon, authenticated;

-- Without this, a bulk "make primary" statement can silently leave whichever row was
-- processed last as primary. One statement may nominate at most one primary per institution.
CREATE FUNCTION private.trg_lp_contacts_single_primary_per_statement()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM changed_contacts c
    WHERE c.is_primary
    GROUP BY c.lp_institution_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'PRIMARY_CONFLICT: Only one contact per institution can be made primary at a time'
      USING ERRCODE = '27000';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_lp_contacts_single_primary_per_statement() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_10_guard
  BEFORE INSERT OR UPDATE ON public.funds
  FOR EACH ROW EXECUTE FUNCTION private.trg_funds_guard();

CREATE TRIGGER trg_10_guard
  BEFORE INSERT OR UPDATE ON public.lp_institutions
  FOR EACH ROW EXECUTE FUNCTION private.trg_lp_institutions_guard();

CREATE TRIGGER trg_10_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.lp_contacts
  FOR EACH ROW EXECUTE FUNCTION private.trg_lp_contacts_guard();

CREATE TRIGGER trg_20_primary
  BEFORE INSERT OR UPDATE OF is_primary ON public.lp_contacts
  FOR EACH ROW EXECUTE FUNCTION private.trg_lp_contacts_primary();

CREATE TRIGGER trg_30_single_primary_insert
  AFTER INSERT ON public.lp_contacts
  REFERENCING NEW TABLE AS changed_contacts
  FOR EACH STATEMENT EXECUTE FUNCTION private.trg_lp_contacts_single_primary_per_statement();

CREATE TRIGGER trg_30_single_primary_update
  AFTER UPDATE ON public.lp_contacts
  REFERENCING NEW TABLE AS changed_contacts
  FOR EACH STATEMENT EXECUTE FUNCTION private.trg_lp_contacts_single_primary_per_statement();

-- -----------------------------------------------------------------------------
-- 8. Audit Triggers
-- -----------------------------------------------------------------------------
-- LP institution and contact metadata holds ONLY ids and changed column names:
-- never institution names, contact names, emails or phone numbers.

CREATE FUNCTION private.crm_audit_actor()
RETURNS UUID
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT u.id FROM auth.users u WHERE u.id = (SELECT auth.uid());
$$;

REVOKE ALL ON FUNCTION private.crm_audit_actor() FROM PUBLIC, anon, authenticated;

CREATE FUNCTION private.crm_changed_fields(p_old JSONB, p_new JSONB)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_agg(n.key ORDER BY n.key), '[]'::jsonb)
  FROM jsonb_each(p_new) AS n
  WHERE n.value IS DISTINCT FROM (p_old -> n.key)
    AND n.key NOT IN (
      'row_version', 'updated_at', 'updated_by', 'archived_by',
      'name_key', 'check_size_min_eff', 'check_size_max_eff'
    );
$$;

REVOKE ALL ON FUNCTION private.crm_changed_fields(JSONB, JSONB) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION private.trg_funds_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_action TEXT;
  v_metadata JSONB;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = NEW.organization_id) THEN
    RETURN NULL;
  END IF;

  v_metadata := jsonb_build_object(
    'fund_id', NEW.id,
    'name', NEW.name,
    'status', NEW.status,
    'currency', NEW.currency,
    'target_size_cents', NEW.target_size_cents,
    'hard_cap_cents', NEW.hard_cap_cents
  );

  IF TG_OP = 'INSERT' THEN
    v_action := 'fund.created';
  ELSE
    v_action := CASE WHEN OLD.status IS DISTINCT FROM NEW.status
      THEN 'fund.status_changed' ELSE 'fund.updated' END;
    v_metadata := v_metadata || jsonb_build_object(
      'changed_fields', private.crm_changed_fields(to_jsonb(OLD), to_jsonb(NEW)),
      'previous_name', OLD.name,
      'previous_status', OLD.status,
      'previous_target_size_cents', OLD.target_size_cents,
      'previous_hard_cap_cents', OLD.hard_cap_cents
    );
  END IF;

  INSERT INTO public.audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (NEW.organization_id, private.crm_audit_actor(), v_action, 'fund', NEW.id, v_metadata);
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_funds_audit() FROM PUBLIC, anon, authenticated;

CREATE FUNCTION private.trg_lp_institutions_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_action TEXT;
  v_metadata JSONB;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = NEW.organization_id) THEN
    RETURN NULL;
  END IF;

  v_metadata := jsonb_build_object('lp_institution_id', NEW.id);

  IF TG_OP = 'INSERT' THEN
    v_action := 'lp_institution.created';
  ELSE
    v_action := CASE
      WHEN OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL THEN 'lp_institution.archived'
      WHEN OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL THEN 'lp_institution.unarchived'
      ELSE 'lp_institution.updated'
    END;
    v_metadata := v_metadata || jsonb_build_object(
      'changed_fields', private.crm_changed_fields(to_jsonb(OLD), to_jsonb(NEW))
    );
  END IF;

  INSERT INTO public.audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (NEW.organization_id, private.crm_audit_actor(), v_action, 'lp_institution', NEW.id, v_metadata);
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_lp_institutions_audit() FROM PUBLIC, anon, authenticated;

CREATE FUNCTION private.trg_lp_contacts_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.lp_contacts;
  v_action TEXT;
  v_metadata JSONB;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_row := OLD;
  ELSE
    v_row := NEW;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = v_row.organization_id) THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'DELETE' AND NOT EXISTS (
    SELECT 1 FROM public.lp_institutions i
    WHERE i.id = v_row.lp_institution_id AND i.organization_id = v_row.organization_id
  ) THEN
    RETURN NULL;
  END IF;

  v_metadata := jsonb_build_object(
    'lp_contact_id', v_row.id,
    'lp_institution_id', v_row.lp_institution_id
  );

  IF TG_OP = 'INSERT' THEN
    v_action := 'lp_contact.created';
  ELSIF TG_OP = 'DELETE' THEN
    v_action := 'lp_contact.deleted';
  ELSE
    v_action := CASE
      WHEN OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL THEN 'lp_contact.archived'
      WHEN OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL THEN 'lp_contact.unarchived'
      ELSE 'lp_contact.updated'
    END;
    v_metadata := v_metadata || jsonb_build_object(
      'changed_fields', private.crm_changed_fields(to_jsonb(OLD), to_jsonb(NEW))
    );
  END IF;

  INSERT INTO public.audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_row.organization_id, private.crm_audit_actor(), v_action, 'lp_contact', v_row.id, v_metadata);
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_lp_contacts_audit() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_40_audit
  AFTER INSERT OR UPDATE ON public.funds
  FOR EACH ROW EXECUTE FUNCTION private.trg_funds_audit();

CREATE TRIGGER trg_40_audit
  AFTER INSERT OR UPDATE ON public.lp_institutions
  FOR EACH ROW EXECUTE FUNCTION private.trg_lp_institutions_audit();

CREATE TRIGGER trg_40_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.lp_contacts
  FOR EACH ROW EXECUTE FUNCTION private.trg_lp_contacts_audit();
