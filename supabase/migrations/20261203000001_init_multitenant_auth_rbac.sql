-- =============================================================================
-- Closebook — Cycle 2 Migration: Multi-Tenant Auth, Organizations, RBAC & RLS
-- =============================================================================
-- Guarantees:
--   1. Dedicated `private` schema for RLS helpers, triggers, and internal guards
--      (unexposed to PostgREST HTTP RPC).
--   2. Explicit B-tree & composite indexes on `organization_id`, foreign keys,
--      and RLS predicate columns.
--   3. Row-Level Security enabled on every public table in this migration, using
--      `(SELECT auth.uid())` scalar subselects for PostgreSQL `initPlan` caching.
--   4. Harmony between `ON DELETE CASCADE` / `ON DELETE SET NULL` referential
--      actions and `BEFORE UPDATE` / `BEFORE DELETE` / `AFTER DELETE` triggers
--      via parent-row existence checks.
--   5. Unforgeable `audit_logs` (`SELECT` only for `authenticated`; all writes
--      performed inside `SECURITY DEFINER` RPCs and `AFTER` triggers).
--   6. Anti-enumeration invitations: `public.organization_invitations` stores
--      one row per (organization, normalized email) whether or not an account
--      exists. `add_organization_member_by_email` NEVER reads `auth.users` and
--      returns a byte-identical result in every case. Invitees only see their
--      own pending invitations through the `list_my_pending_invitations()` RPC
--      and consent via `accept_organization_invite`, which requires a CONFIRMED,
--      non-deleted, non-anonymous, non-SSO, non-banned account whose current
--      normalized email matches the invitation. Invitations expire (`expires_at`,
--      default 14 days) and are honoured only while the inviter STILL holds an
--      active owner/admin membership that may grant the invited role; one shared
--      predicate, `private.invitation_is_acceptable`, backs both the invitee list
--      and the accept RPC so they cannot disagree.
--   7. `organization_members.status = 'invited'` is no longer creatable: the
--      enum label is retained for client compatibility but a CHECK rejects it.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Private Schema
-- -----------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS private;

REVOKE ALL ON SCHEMA private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private TO authenticated;

-- -----------------------------------------------------------------------------
-- 2. Custom Domain Enums
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typname = 'org_member_role'
      AND n.nspname = 'public'
  ) THEN
    CREATE TYPE public.org_member_role AS ENUM (
      'owner',
      'admin',
      'deal_lead',
      'external_lp'
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typname = 'org_member_status'
      AND n.nspname = 'public'
  ) THEN
    CREATE TYPE public.org_member_status AS ENUM (
      'active',
      'invited',
      'suspended'
    );
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 3. Core Multi-Tenant Tables & Explicit Indexes
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  base_currency TEXT NOT NULL DEFAULT 'USD',
  is_sandbox BOOLEAN NOT NULL DEFAULT false,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT organizations_name_length_chk CHECK (
    char_length(btrim(name)) BETWEEN 2 AND 120
  ),
  CONSTRAINT organizations_slug_unique UNIQUE (slug),
  CONSTRAINT organizations_slug_format_chk CHECK (
    char_length(slug) BETWEEN 3 AND 48
    AND slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
  ),
  CONSTRAINT organizations_slug_reserved_chk CHECK (
    slug <> ALL (ARRAY[
      'app', 'api', 'auth', 'login', 'signup', 'logout', 'onboarding',
      'settings', 'admin', 'webhooks', 'vdr', 'static', '_next',
      'public', 'new', 'create', 'invite', 'invites', 'health', 'status'
    ])
  ),
  CONSTRAINT organizations_base_currency_chk CHECK (
    base_currency IN ('USD', 'EUR', 'GBP')
  )
);

CREATE INDEX IF NOT EXISTS idx_organizations_created_by
  ON public.organizations (created_by);

CREATE TABLE IF NOT EXISTS public.organization_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT,
  role public.org_member_role NOT NULL,
  status public.org_member_status NOT NULL DEFAULT 'active',
  display_name TEXT,
  invited_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT organization_members_org_user_unique UNIQUE (organization_id, user_id),
  CONSTRAINT organization_members_display_name_chk CHECK (
    display_name IS NULL OR char_length(btrim(display_name)) BETWEEN 1 AND 120
  ),
  -- Pending invitations live in `organization_invitations`; no member row may be 'invited'.
  CONSTRAINT organization_members_no_invited_status_chk CHECK (status <> 'invited')
);

-- Index coverage (AGENTS.md 3.1): `organization_id` is the LEADING column of
-- `organization_members_org_user_unique (organization_id, user_id)` and of
-- `idx_organization_members_org_status_role`; `user_id` is the LEADING column of
-- `idx_organization_members_user_status_org`. Standalone single-column indexes on
-- `organization_id` / `user_id` would be strictly redundant and are intentionally omitted.
CREATE INDEX IF NOT EXISTS idx_organization_members_user_status_org
  ON public.organization_members (user_id, status, organization_id);

CREATE INDEX IF NOT EXISTS idx_organization_members_org_status_role
  ON public.organization_members (organization_id, status, role);

CREATE INDEX IF NOT EXISTS idx_organization_members_invited_by
  ON public.organization_members (invited_by);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id UUID,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT audit_logs_action_chk CHECK (
    char_length(btrim(action)) BETWEEN 2 AND 120
  ),
  CONSTRAINT audit_logs_entity_type_chk CHECK (
    char_length(btrim(entity_type)) BETWEEN 2 AND 80
  ),
  CONSTRAINT audit_logs_metadata_object_chk CHECK (
    jsonb_typeof(metadata) = 'object'
  )
);

-- Index coverage (AGENTS.md 3.1): `organization_id` is the LEADING column of
-- `idx_audit_logs_org_created_at_desc`, so a standalone `organization_id` index is redundant.
CREATE INDEX IF NOT EXISTS idx_audit_logs_org_created_at_desc
  ON public.audit_logs (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_user_id
  ON public.audit_logs (actor_user_id);

-- Pending organization invitations. One row per (organization, normalized email),
-- created whether or not an `auth.users` account exists for that address so inviters
-- can never learn who has an account. All writes go through SECURITY DEFINER RPCs.
CREATE TABLE IF NOT EXISTS public.organization_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role public.org_member_role NOT NULL,
  -- Plain UUID (intentionally NO FK to auth.users): avoids ON DELETE SET NULL bypass branches.
  invited_by UUID NOT NULL,
  -- Invitations are acceptable for 14 days by default (see `private.invitation_is_acceptable`).
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '14 days'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT organization_invitations_org_email_unique UNIQUE (organization_id, email),
  CONSTRAINT organization_invitations_expiry_after_created_chk CHECK (expires_at > created_at),
  CONSTRAINT organization_invitations_email_normalized_chk CHECK (
    email = lower(btrim(email))
    AND char_length(email) BETWEEN 3 AND 254
    AND email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  )
);

-- Index coverage: `organization_id` (FK + RLS predicate column) is the LEADING column of
-- `organization_invitations_org_email_unique`. Invitee lookup by email gets its own index.
CREATE INDEX IF NOT EXISTS idx_organization_invitations_email
  ON public.organization_invitations (email);

-- -----------------------------------------------------------------------------
-- 4. Enable Row-Level Security & Restrict Table-Level Grants
-- -----------------------------------------------------------------------------
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_invitations ENABLE ROW LEVEL SECURITY;

-- Non-updatable / write-only-via-RPC: `authenticated` only gets SELECT (RLS-filtered to org owners/admins).
REVOKE ALL ON public.organization_invitations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.organization_invitations TO authenticated;

REVOKE ALL ON public.organizations FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE, DELETE ON public.organizations TO authenticated;

REVOKE ALL ON public.organization_members FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE, DELETE ON public.organization_members TO authenticated;

REVOKE ALL ON public.audit_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.audit_logs TO authenticated;

-- -----------------------------------------------------------------------------
-- 5. Private RLS Helper Functions (`SECURITY DEFINER SET search_path = ''`)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.current_user_org_role(target_org_id UUID)
RETURNS public.org_member_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT om.role
  FROM public.organization_members om
  WHERE om.organization_id = target_org_id
    AND om.user_id = (SELECT auth.uid())
    AND om.status = 'active'
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION private.current_user_org_role(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.current_user_org_role(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION private.is_active_org_member(target_org_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.organization_members om
    WHERE om.organization_id = target_org_id
      AND om.user_id = (SELECT auth.uid())
      AND om.status = 'active'
  );
$$;

REVOKE ALL ON FUNCTION private.is_active_org_member(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.is_active_org_member(UUID) TO authenticated;

-- -----------------------------------------------------------------------------
-- 6. Row-Level Security Policies (`(SELECT auth.uid())` `initPlan` Optimization)
-- -----------------------------------------------------------------------------
CREATE POLICY "organizations_select_active_member"
  ON public.organizations
  FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND private.is_active_org_member(id)
  );

-- Owners/admins only. Invitees NEVER read this table (and no policy reads `auth.users`);
-- they use the SECURITY DEFINER `list_my_pending_invitations()` RPC instead.
CREATE POLICY "organization_invitations_select_owner_admin"
  ON public.organization_invitations
  FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND private.current_user_org_role(organization_id) IN ('owner', 'admin')
  );

CREATE POLICY "organizations_update_owner_or_admin"
  ON public.organizations
  FOR UPDATE
  TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND private.current_user_org_role(id) IN ('owner', 'admin')
  )
  WITH CHECK (
    (SELECT auth.uid()) IS NOT NULL
    AND NOT is_sandbox
    AND private.current_user_org_role(id) IN ('owner', 'admin')
  );

CREATE POLICY "organizations_delete_owner_only"
  ON public.organizations
  FOR DELETE
  TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND private.current_user_org_role(id) = 'owner'
  );

CREATE POLICY "organization_members_select_rbac"
  ON public.organization_members
  FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND (
      private.current_user_org_role(organization_id) IN ('owner', 'admin', 'deal_lead')
      OR (
        user_id = (SELECT auth.uid())
        AND status = 'active'
      )
    )
  );

CREATE POLICY "organization_members_update_rbac"
  ON public.organization_members
  FOR UPDATE
  TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND (
      private.current_user_org_role(organization_id) IN ('owner', 'admin')
      OR (
        user_id = (SELECT auth.uid())
        AND status = 'active'
      )
    )
  )
  WITH CHECK (
    (SELECT auth.uid()) IS NOT NULL
    AND (
      private.current_user_org_role(organization_id) IN ('owner', 'admin')
      OR (
        user_id = (SELECT auth.uid())
        AND status = 'active'
      )
    )
  );

CREATE POLICY "organization_members_delete_rbac"
  ON public.organization_members
  FOR DELETE
  TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND private.current_user_org_role(organization_id) IN ('owner', 'admin')
  );

CREATE POLICY "audit_logs_select_internal_team"
  ON public.audit_logs
  FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND private.current_user_org_role(organization_id) IN ('owner', 'admin', 'deal_lead')
  );

-- -----------------------------------------------------------------------------
-- 7. Hardened Trigger Functions in `private`
-- -----------------------------------------------------------------------------

-- 7.1 `organizations` BEFORE UPDATE
CREATE OR REPLACE FUNCTION private.trg_organizations_before_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id UUID;
  v_actor_role public.org_member_role;
BEGIN
  -- Allow `auth.users` `ON DELETE SET NULL` cleanup on `created_by` when user no longer exists
  IF OLD.created_by IS NOT NULL
     AND NEW.created_by IS NULL
     AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.created_by)
     AND NEW.id IS NOT DISTINCT FROM OLD.id
     AND NEW.name IS NOT DISTINCT FROM OLD.name
     AND NEW.slug IS NOT DISTINCT FROM OLD.slug
     AND NEW.base_currency IS NOT DISTINCT FROM OLD.base_currency
     AND NEW.is_sandbox IS NOT DISTINCT FROM OLD.is_sandbox
     AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
     AND NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at
  THEN
    RETURN NEW;
  END IF;

  IF OLD.is_sandbox OR NEW.is_sandbox THEN
    RAISE EXCEPTION 'SANDBOX_LOCKED: Sandbox organizations cannot be modified'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'IMMUTABLE_COLUMN: organizations.id cannot be modified'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.slug IS DISTINCT FROM OLD.slug THEN
    RAISE EXCEPTION 'IMMUTABLE_COLUMN: organizations.slug cannot be modified'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'IMMUTABLE_COLUMN: organizations.created_by cannot be modified'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'IMMUTABLE_COLUMN: organizations.created_at cannot be modified'
      USING ERRCODE = '42501';
  END IF;

  v_actor_id := (SELECT auth.uid());
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Authentication required to update organization'
      USING ERRCODE = '42501';
  END IF;

  v_actor_role := private.current_user_org_role(OLD.id);
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'FORBIDDEN: Only active organization owners or admins may update workspace settings'
      USING ERRCODE = '42501';
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_organizations_before_update() FROM PUBLIC, anon, authenticated;

-- 7.2 `organizations` BEFORE DELETE
CREATE OR REPLACE FUNCTION private.trg_organizations_before_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id UUID;
BEGIN
  IF OLD.is_sandbox THEN
    RAISE EXCEPTION 'SANDBOX_LOCKED: Sandbox organizations cannot be deleted'
      USING ERRCODE = '42501';
  END IF;

  v_actor_id := (SELECT auth.uid());
  IF v_actor_id IS NOT NULL AND private.current_user_org_role(OLD.id) IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'FORBIDDEN: Only an active organization owner may delete the organization'
      USING ERRCODE = '42501';
  END IF;

  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_organizations_before_delete() FROM PUBLIC, anon, authenticated;

-- 7.3 `organizations` AFTER UPDATE (Audit Log)
CREATE OR REPLACE FUNCTION private.trg_organizations_after_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- Skip `ON DELETE SET NULL` cleanup on `created_by` when user was deleted from `auth.users`
  IF OLD.created_by IS NOT NULL
     AND NEW.created_by IS NULL
     AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.created_by)
     AND OLD.name IS NOT DISTINCT FROM NEW.name
     AND OLD.base_currency IS NOT DISTINCT FROM NEW.base_currency
  THEN
    RETURN NEW;
  END IF;

  IF OLD.name IS DISTINCT FROM NEW.name OR OLD.base_currency IS DISTINCT FROM NEW.base_currency THEN
    INSERT INTO public.audit_logs (
      organization_id,
      actor_user_id,
      action,
      entity_type,
      entity_id,
      metadata
    ) VALUES (
      NEW.id,
      (SELECT auth.uid()),
      'organization.updated',
      'organization',
      NEW.id,
      jsonb_build_object(
        'previous_name', OLD.name,
        'new_name', NEW.name,
        'previous_base_currency', OLD.base_currency,
        'new_base_currency', NEW.base_currency
      )
    );
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_organizations_after_update() FROM PUBLIC, anon, authenticated;

-- 7.4 `organization_members` BEFORE UPDATE
CREATE OR REPLACE FUNCTION private.trg_organization_members_before_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_sandbox BOOLEAN;
  v_actor_id UUID;
  v_actor_role public.org_member_role;
BEGIN
  -- Allow `auth.users` `ON DELETE SET NULL` cleanup on `invited_by` when inviter no longer exists
  IF OLD.invited_by IS NOT NULL
     AND NEW.invited_by IS NULL
     AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.invited_by)
     AND NEW.id IS NOT DISTINCT FROM OLD.id
     AND NEW.organization_id IS NOT DISTINCT FROM OLD.organization_id
     AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id
     AND NEW.email IS NOT DISTINCT FROM OLD.email
     AND NEW.role IS NOT DISTINCT FROM OLD.role
     AND NEW.status IS NOT DISTINCT FROM OLD.status
     AND NEW.display_name IS NOT DISTINCT FROM OLD.display_name
     AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
     AND NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at
  THEN
    RETURN NEW;
  END IF;

  SELECT o.is_sandbox
  INTO v_is_sandbox
  FROM public.organizations o
  WHERE o.id = OLD.organization_id;

  IF COALESCE(v_is_sandbox, false) THEN
    RAISE EXCEPTION 'SANDBOX_LOCKED: Sandbox organization memberships cannot be modified'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'IMMUTABLE_COLUMN: organization_members.id cannot be modified'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    RAISE EXCEPTION 'IMMUTABLE_COLUMN: organization_members.organization_id cannot be reassigned'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'IMMUTABLE_COLUMN: organization_members.user_id cannot be reassigned'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.email IS DISTINCT FROM OLD.email THEN
    RAISE EXCEPTION 'IMMUTABLE_COLUMN: organization_members.email cannot be modified'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.invited_by IS DISTINCT FROM OLD.invited_by THEN
    RAISE EXCEPTION 'IMMUTABLE_COLUMN: organization_members.invited_by cannot be modified'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'IMMUTABLE_COLUMN: organization_members.created_at cannot be modified'
      USING ERRCODE = '42501';
  END IF;

  v_actor_id := (SELECT auth.uid());
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Authentication required to update organization membership'
      USING ERRCODE = '42501';
  END IF;

  -- Serialisation point (M-2 / L-B). For role/status changes, take the parent organization row
  -- lock BEFORE reading the actor's role, so every authority check below (and the last-owner
  -- count) is evaluated after any concurrent role change by another transaction has committed.
  -- Under READ COMMITTED the role read after the lock sees that committed state, so an actor
  -- demoted/removed by a concurrent transaction is re-checked against fresh data.
  --
  -- Lock mode: `FOR UPDATE` is deliberately kept (not `FOR NO KEY UPDATE`). Trade-off: it
  -- conflicts with the `FOR KEY SHARE` lock that FK-referencing inserts (members, audit_logs,
  -- invitations of this org) take on the org row, so those inserts briefly queue behind a
  -- role/status change. Role changes are rare and short, so this is accepted.
  --
  -- Lock order and deadlocks: here the order is member row (being updated) -> organization row.
  -- Deleting an organization locks organization -> its member rows (cascade). A concurrent org
  -- delete vs. an owner demotion/removal CAN therefore deadlock; PostgreSQL resolves it by
  -- aborting exactly one transaction with SQLSTATE 40P01 (integrity is preserved and a retry is
  -- safe). Multi-row member UPDATE/DELETE statements touching the same org can contend the same
  -- way. The org-cascade path itself never reaches this lock (the DELETE trigger returns early
  -- once the parent org is gone). A genuine two-connection test is NOT possible in the
  -- single-connection PGlite harness; it is pending real-Supabase verification.
  IF NEW.role IS DISTINCT FROM OLD.role OR NEW.status IS DISTINCT FROM OLD.status THEN
    PERFORM 1
    FROM public.organizations o
    WHERE o.id = OLD.organization_id
    FOR UPDATE;
  END IF;

  v_actor_role := private.current_user_org_role(OLD.organization_id);
  IF v_actor_role IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: Caller is not an active member of this organization'
      USING ERRCODE = '42501';
  END IF;

  -- Membership rows are only ever created `active` (invitations live in `organization_invitations`).
  IF NEW.status = 'invited' THEN
    RAISE EXCEPTION 'FORBIDDEN: Memberships cannot be set to invited status'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role OR NEW.status IS DISTINCT FROM OLD.status THEN
    IF v_actor_role NOT IN ('owner', 'admin') THEN
      RAISE EXCEPTION 'FORBIDDEN: Only owners or admins may change member roles or statuses'
        USING ERRCODE = '42501';
    END IF;

    IF v_actor_role = 'admin' AND (OLD.role = 'owner' OR NEW.role = 'owner') THEN
      RAISE EXCEPTION 'FORBIDDEN: Admins cannot assign or modify the owner role'
        USING ERRCODE = '42501';
    END IF;

    IF OLD.user_id = v_actor_id AND v_actor_role <> 'owner' THEN
      RAISE EXCEPTION 'FORBIDDEN: Non-owner members cannot modify their own role or status'
        USING ERRCODE = '42501';
    END IF;

    IF OLD.role = 'owner' AND OLD.status = 'active' AND (NEW.role <> 'owner' OR NEW.status <> 'active') THEN
      -- The organization row lock was already taken above (before the actor role read), so the
      -- count below runs serialised: two concurrent demotions/suspensions of different owners
      -- cannot both observe "another owner still exists" and leave the org ownerless. See the
      -- lock-order / deadlock (40P01) note above.
      IF NOT EXISTS (
        SELECT 1
        FROM public.organization_members om
        WHERE om.organization_id = OLD.organization_id
          AND om.id <> OLD.id
          AND om.role = 'owner'
          AND om.status = 'active'
      ) THEN
        RAISE EXCEPTION 'LAST_OWNER_PROTECTED: Cannot demote or suspend the last active owner of an organization'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  ELSE
    -- `role` and `status` unchanged (e.g. `display_name` update or no-op update)
    IF OLD.user_id <> v_actor_id THEN
      IF v_actor_role NOT IN ('owner', 'admin') THEN
        RAISE EXCEPTION 'FORBIDDEN: Insufficient privileges to update another member'
          USING ERRCODE = '42501';
      END IF;

      IF v_actor_role = 'admin' AND OLD.role = 'owner' THEN
        RAISE EXCEPTION 'FORBIDDEN: Admins cannot modify organization owners'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_organization_members_before_update() FROM PUBLIC, anon, authenticated;

-- 7.5 `organization_members` AFTER UPDATE (Audit Log)
CREATE OR REPLACE FUNCTION private.trg_organization_members_after_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id UUID;
BEGIN
  -- Skip `ON DELETE SET NULL` cleanup on `invited_by`
  IF OLD.invited_by IS NOT NULL
     AND NEW.invited_by IS NULL
     AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.invited_by)
     AND OLD.role IS NOT DISTINCT FROM NEW.role
     AND OLD.status IS NOT DISTINCT FROM NEW.status
  THEN
    RETURN NEW;
  END IF;

  v_actor_id := (SELECT auth.uid());
  IF v_actor_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_actor_id) THEN
    v_actor_id := NULL;
  END IF;

  IF OLD.role IS DISTINCT FROM NEW.role THEN
    INSERT INTO public.audit_logs (
      organization_id,
      actor_user_id,
      action,
      entity_type,
      entity_id,
      metadata
    ) VALUES (
      NEW.organization_id,
      v_actor_id,
      'member.role_updated',
      'organization_member',
      NEW.id,
      jsonb_build_object(
        'target_user_id', NEW.user_id,
        'previous_role', OLD.role,
        'new_role', NEW.role
      )
    );
  END IF;

  IF OLD.status IS DISTINCT FROM NEW.status THEN
    INSERT INTO public.audit_logs (
      organization_id,
      actor_user_id,
      action,
      entity_type,
      entity_id,
      metadata
    ) VALUES (
      NEW.organization_id,
      v_actor_id,
      'member.status_updated',
      'organization_member',
      NEW.id,
      jsonb_build_object(
        'target_user_id', NEW.user_id,
        'previous_status', OLD.status,
        'new_status', NEW.status
      )
    );
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_organization_members_after_update() FROM PUBLIC, anon, authenticated;

-- 7.6 `organization_members` BEFORE DELETE
CREATE OR REPLACE FUNCTION private.trg_organization_members_before_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_sandbox BOOLEAN;
  v_actor_id UUID;
  v_actor_role public.org_member_role;
BEGIN
  -- Allow `ON DELETE CASCADE` when parent `organizations` row has been deleted
  IF NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = OLD.organization_id) THEN
    RETURN OLD;
  END IF;

  -- Allow `ON DELETE CASCADE` when `auth.users` row has been deleted
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.user_id) THEN
    RETURN OLD;
  END IF;

  SELECT o.is_sandbox
  INTO v_is_sandbox
  FROM public.organizations o
  WHERE o.id = OLD.organization_id;

  IF COALESCE(v_is_sandbox, false) THEN
    RAISE EXCEPTION 'SANDBOX_LOCKED: Sandbox organization memberships cannot be removed'
      USING ERRCODE = '42501';
  END IF;

  v_actor_id := (SELECT auth.uid());
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Authentication required to remove organization member'
      USING ERRCODE = '42501';
  END IF;

  -- Serialisation point (M-2 / L-B): lock the parent organization row BEFORE reading the actor's
  -- role so all authority checks and the last-owner count see state committed by any concurrent
  -- role change. The parent org was verified to exist above, so an org cascade delete never
  -- reaches this lock. `FOR UPDATE` is kept (not `FOR NO KEY UPDATE`): it briefly blocks
  -- FK-referencing inserts (`FOR KEY SHARE`) for this org, accepted because member removal is rare.
  -- Lock order is member row -> organization row, whereas deleting an organization locks
  -- organization -> its members, so a concurrent org delete vs. an owner removal CAN deadlock;
  -- PostgreSQL aborts exactly one transaction with SQLSTATE 40P01 (integrity preserved, retry
  -- safe). Multi-row member deletes in one org can contend similarly. Two-connection behaviour
  -- is pending real-Supabase verification (PGlite is single-connection).
  PERFORM 1
  FROM public.organizations o
  WHERE o.id = OLD.organization_id
  FOR UPDATE;

  v_actor_role := private.current_user_org_role(OLD.organization_id);
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'FORBIDDEN: Only active organization owners or admins may remove members'
      USING ERRCODE = '42501';
  END IF;

  IF v_actor_role = 'admin' AND OLD.role = 'owner' THEN
    RAISE EXCEPTION 'FORBIDDEN: Admins cannot remove organization owners'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.role = 'owner' AND OLD.status = 'active' THEN
    -- The organization row lock above already serialises this count (see the lock-order note).
    IF NOT EXISTS (
      SELECT 1
      FROM public.organization_members om
      WHERE om.organization_id = OLD.organization_id
        AND om.id <> OLD.id
        AND om.role = 'owner'
        AND om.status = 'active'
    ) THEN
      RAISE EXCEPTION 'LAST_OWNER_PROTECTED: Cannot remove the last active owner of an organization'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_organization_members_before_delete() FROM PUBLIC, anon, authenticated;

-- 7.7 `organization_members` AFTER DELETE (Audit Log)
CREATE OR REPLACE FUNCTION private.trg_organization_members_after_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id UUID;
BEGIN
  -- Guard cascading org deletion so `audit_logs_organization_id_fkey` is never violated
  IF NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = OLD.organization_id) THEN
    RETURN OLD;
  END IF;

  v_actor_id := (SELECT auth.uid());
  IF v_actor_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_actor_id) THEN
    v_actor_id := NULL;
  END IF;

  INSERT INTO public.audit_logs (
    organization_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    metadata
  ) VALUES (
    OLD.organization_id,
    v_actor_id,
    'member.removed',
    'organization_member',
    OLD.id,
    jsonb_build_object(
      'removed_user_id', OLD.user_id,
      'previous_role', OLD.role,
      'previous_status', OLD.status
    )
  );

  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_organization_members_after_delete() FROM PUBLIC, anon, authenticated;

-- 7.8 `audit_logs` BEFORE UPDATE
CREATE OR REPLACE FUNCTION private.trg_audit_logs_before_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- Allow `auth.users` `ON DELETE SET NULL` cleanup on `actor_user_id` ONLY when user was deleted
  IF OLD.actor_user_id IS NOT NULL
     AND NEW.actor_user_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.actor_user_id)
     AND NEW.id IS NOT DISTINCT FROM OLD.id
     AND NEW.organization_id IS NOT DISTINCT FROM OLD.organization_id
     AND NEW.action IS NOT DISTINCT FROM OLD.action
     AND NEW.entity_type IS NOT DISTINCT FROM OLD.entity_type
     AND NEW.entity_id IS NOT DISTINCT FROM OLD.entity_id
     AND NEW.metadata IS NOT DISTINCT FROM OLD.metadata
     AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
     AND NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at
  THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'IMMUTABLE_AUDIT_LOG: Audit log records are immutable and cannot be modified'
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION private.trg_audit_logs_before_update() FROM PUBLIC, anon, authenticated;

-- 7.9 `audit_logs` BEFORE DELETE
CREATE OR REPLACE FUNCTION private.trg_audit_logs_before_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- Allow `ON DELETE CASCADE` ONLY when parent `organizations` row has been deleted
  IF NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = OLD.organization_id) THEN
    RETURN OLD;
  END IF;

  RAISE EXCEPTION 'IMMUTABLE_AUDIT_LOG: Audit log records cannot be deleted while parent organization exists'
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION private.trg_audit_logs_before_delete() FROM PUBLIC, anon, authenticated;

-- 7.10 `organization_invitations` BEFORE UPDATE (rows are write-once; revoke + re-invite to change a role)
CREATE OR REPLACE FUNCTION private.trg_organization_invitations_before_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_INVITATION: Organization invitations cannot be modified'
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION private.trg_organization_invitations_before_update() FROM PUBLIC, anon, authenticated;

-- Attach Triggers
CREATE TRIGGER trg_organization_invitations_before_update
  BEFORE UPDATE ON public.organization_invitations
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_organization_invitations_before_update();

CREATE TRIGGER trg_organizations_before_update
  BEFORE UPDATE ON public.organizations
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_organizations_before_update();

CREATE TRIGGER trg_organizations_before_delete
  BEFORE DELETE ON public.organizations
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_organizations_before_delete();

CREATE TRIGGER trg_organizations_after_update
  AFTER UPDATE ON public.organizations
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_organizations_after_update();

CREATE TRIGGER trg_organization_members_before_update
  BEFORE UPDATE ON public.organization_members
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_organization_members_before_update();

CREATE TRIGGER trg_organization_members_after_update
  AFTER UPDATE ON public.organization_members
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_organization_members_after_update();

CREATE TRIGGER trg_organization_members_before_delete
  BEFORE DELETE ON public.organization_members
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_organization_members_before_delete();

CREATE TRIGGER trg_organization_members_after_delete
  AFTER DELETE ON public.organization_members
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_organization_members_after_delete();

CREATE TRIGGER trg_audit_logs_before_update
  BEFORE UPDATE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_audit_logs_before_update();

CREATE TRIGGER trg_audit_logs_before_delete
  BEFORE DELETE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_audit_logs_before_delete();

-- -----------------------------------------------------------------------------
-- 8. Client-Callable `SECURITY DEFINER` RPCs in `public`
-- -----------------------------------------------------------------------------

-- 8.1 Atomic Organization + Active Owner + Audit Log Creation
CREATE OR REPLACE FUNCTION public.create_organization_with_owner(
  p_name TEXT,
  p_slug TEXT,
  p_base_currency TEXT DEFAULT 'USD',
  p_display_name TEXT DEFAULT NULL
)
RETURNS public.organizations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id UUID;
  v_actor_email TEXT;
  v_is_sandbox_demo BOOLEAN;
  v_meta_display_name TEXT;
  v_resolved_display_name TEXT;
  v_name TEXT;
  v_slug TEXT;
  v_currency TEXT;
  v_org public.organizations;
  v_member_id UUID;
BEGIN
  v_actor_id := (SELECT auth.uid());
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Authentication required to create an organization'
      USING ERRCODE = '42501';
  END IF;

  SELECT
    NULLIF(lower(btrim(COALESCE(u.email, ''))), ''),
    (
      COALESCE(lower(btrim(u.raw_app_meta_data ->> 'is_sandbox_demo')) = 'true', false)
      OR COALESCE(lower(btrim(u.raw_user_meta_data ->> 'is_sandbox_demo')) = 'true', false)
    ),
    NULLIF(
      btrim(
        COALESCE(
          u.raw_user_meta_data ->> 'display_name',
          u.raw_user_meta_data ->> 'full_name',
          ''
        )
      ),
      ''
    )
  INTO v_actor_email, v_is_sandbox_demo, v_meta_display_name
  FROM auth.users u
  WHERE u.id = v_actor_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Authenticated user account not found'
      USING ERRCODE = '42501';
  END IF;

  IF v_is_sandbox_demo THEN
    RAISE EXCEPTION 'SANDBOX_LOCKED: Read-only sandbox demo accounts cannot create new organizations'
      USING ERRCODE = '42501';
  END IF;

  v_name := btrim(COALESCE(p_name, ''));
  v_slug := lower(btrim(COALESCE(p_slug, '')));
  v_currency := upper(btrim(COALESCE(p_base_currency, 'USD')));
  v_resolved_display_name := COALESCE(
    NULLIF(btrim(COALESCE(p_display_name, '')), ''),
    v_meta_display_name
  );

  IF v_resolved_display_name IS NOT NULL AND char_length(v_resolved_display_name) > 120 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Display name must be at most 120 characters'
      USING ERRCODE = '22023';
  END IF;

  IF char_length(v_name) < 2 OR char_length(v_name) > 120 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Organization name must be between 2 and 120 characters'
      USING ERRCODE = '22023';
  END IF;

  IF char_length(v_slug) < 3 OR char_length(v_slug) > 48 OR v_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Organization slug must be 3-48 lowercase letters, numbers, or single internal hyphens'
      USING ERRCODE = '22023';
  END IF;

  IF v_slug = ANY (ARRAY[
    'app', 'api', 'auth', 'login', 'signup', 'logout', 'onboarding',
    'settings', 'admin', 'webhooks', 'vdr', 'static', '_next',
    'public', 'new', 'create', 'invite', 'invites', 'health', 'status'
  ]) THEN
    RAISE EXCEPTION 'RESERVED_SLUG: This workspace URL slug is reserved'
      USING ERRCODE = '22023';
  END IF;

  IF v_currency NOT IN ('USD', 'EUR', 'GBP') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Base currency must be USD, EUR, or GBP'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.organizations (
    name,
    slug,
    base_currency,
    is_sandbox,
    created_by
  ) VALUES (
    v_name,
    v_slug,
    v_currency,
    false,
    v_actor_id
  )
  RETURNING * INTO v_org;

  INSERT INTO public.organization_members (
    organization_id,
    user_id,
    email,
    role,
    status,
    display_name,
    invited_by
  ) VALUES (
    v_org.id,
    v_actor_id,
    v_actor_email,
    'owner',
    'active',
    v_resolved_display_name,
    v_actor_id
  )
  RETURNING id INTO v_member_id;

  INSERT INTO public.audit_logs (
    organization_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    metadata
  ) VALUES (
    v_org.id,
    v_actor_id,
    'organization.created',
    'organization',
    v_org.id,
    jsonb_build_object(
      'name', v_org.name,
      'slug', v_org.slug,
      'base_currency', v_org.base_currency,
      'owner_member_id', v_member_id
    )
  );

  RETURN v_org;
END;
$$;

REVOKE ALL ON FUNCTION public.create_organization_with_owner(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_organization_with_owner(TEXT, TEXT, TEXT, TEXT) TO authenticated;


-- 8.2 Eligible-Invitee Profile (internal; used only by SECURITY DEFINER RPCs below)
-- Returns exactly one row for the CALLER when the account is an eligible invitee:
-- confirmed email, not soft-deleted, not anonymous, not an SSO identity, not banned.
-- Returns zero rows otherwise. Callers receive no signal distinguishing the reasons.
CREATE OR REPLACE FUNCTION private.invitee_profile()
RETURNS TABLE (
  invitee_email TEXT,
  invitee_display_name TEXT,
  invitee_is_sandbox_demo BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    lower(btrim(u.email)),
    NULLIF(
      left(
        btrim(
          COALESCE(
            u.raw_user_meta_data ->> 'display_name',
            u.raw_user_meta_data ->> 'full_name',
            ''
          )
        ),
        120
      ),
      ''
    ),
    (
      COALESCE(lower(btrim(u.raw_app_meta_data ->> 'is_sandbox_demo')) = 'true', false)
      OR COALESCE(lower(btrim(u.raw_user_meta_data ->> 'is_sandbox_demo')) = 'true', false)
    )
  FROM auth.users u
  WHERE u.id = (SELECT auth.uid())
    AND u.email IS NOT NULL
    AND u.email_confirmed_at IS NOT NULL
    AND u.deleted_at IS NULL
    AND COALESCE(u.is_anonymous, false) = false
    AND COALESCE(u.is_sso_user, false) = false
    AND (u.banned_until IS NULL OR u.banned_until <= now());
$$;

REVOKE ALL ON FUNCTION private.invitee_profile() FROM PUBLIC, anon, authenticated;

-- 8.2b Shared "is this invitation still honourable?" predicate (M-B)
-- ONE definition used by `list_my_pending_invitations()`, `accept_organization_invite()` and the
-- stale-row cleanup in `add_organization_member_by_email()`, so they can never disagree.
-- An invitation is acceptable only when ALL hold:
--   1. it has not expired (`expires_at > now()`), and
--   2. its inviter (`invited_by`, a plain UUID) currently has an ACTIVE membership in the
--      organization as `owner` or `admin`, and
--   3. that inviter is currently allowed to grant the invited role: an owner may grant any role,
--      an admin may not grant `owner` (same rule `add_organization_member_by_email` enforces).
-- Invitee-side checks (confirmed account, matching email, sandbox) stay in the callers.
CREATE OR REPLACE FUNCTION private.invitation_is_acceptable(
  p_organization_id UUID,
  p_invited_by UUID,
  p_role public.org_member_role,
  p_expires_at TIMESTAMPTZ
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(p_expires_at > now(), false)
    AND EXISTS (
      SELECT 1
      FROM public.organization_members im
      WHERE im.organization_id = p_organization_id
        AND im.user_id = p_invited_by
        AND im.status = 'active'
        AND (
          im.role = 'owner'
          OR (im.role = 'admin' AND p_role <> 'owner')
        )
    );
$$;

REVOKE ALL ON FUNCTION private.invitation_is_acceptable(UUID, UUID, public.org_member_role, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;

-- 8.3 Anti-Enumeration Organization Invitation RPC
-- Design: ALWAYS records one invitation per (organization, normalized email); it never reads
-- `auth.users`, never copies profile data, and returns a byte-identical JSON payload whether the
-- address belongs to an existing account, an unknown address, a repeat invite, or an address that
-- already holds a member row in this organization (in that last case nothing is inserted).
-- Repeat invites are `ON CONFLICT DO NOTHING`: the ORIGINAL role is kept and no new audit row is
-- written. To change a pending role, revoke the invitation and invite again.
CREATE OR REPLACE FUNCTION public.add_organization_member_by_email(
  p_organization_id UUID,
  p_email TEXT,
  p_role public.org_member_role
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id UUID;
  v_actor_role public.org_member_role;
  v_is_sandbox BOOLEAN;
  v_email TEXT;
  v_invitation_id UUID;
  v_old_id UUID;
  v_old_role public.org_member_role;
  v_old_invited_by UUID;
  v_old_expires_at TIMESTAMPTZ;
  v_old_reason TEXT;
BEGIN
  v_actor_id := (SELECT auth.uid());
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Authentication required to invite organization members'
      USING ERRCODE = '42501';
  END IF;

  IF p_organization_id IS NULL OR p_role IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Organization ID and member role are required'
      USING ERRCODE = '22023';
  END IF;

  v_actor_role := private.current_user_org_role(p_organization_id);
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'FORBIDDEN: Only active organization owners or admins may invite members'
      USING ERRCODE = '42501';
  END IF;

  IF v_actor_role = 'admin' AND p_role = 'owner' THEN
    RAISE EXCEPTION 'FORBIDDEN: Admins cannot invite new organization owners'
      USING ERRCODE = '42501';
  END IF;

  SELECT o.is_sandbox
  INTO v_is_sandbox
  FROM public.organizations o
  WHERE o.id = p_organization_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'FORBIDDEN: Organization not accessible'
      USING ERRCODE = '42501';
  END IF;

  IF v_is_sandbox THEN
    RAISE EXCEPTION 'SANDBOX_LOCKED: Sandbox organizations cannot invite new members'
      USING ERRCODE = '42501';
  END IF;

  v_email := lower(btrim(COALESCE(p_email, '')));
  IF v_email = '' OR char_length(v_email) > 254 OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Enter a valid email address'
      USING ERRCODE = '22023';
  END IF;

  -- Already a member of THIS organization (any status): insert nothing, return the same payload.
  IF NOT EXISTS (
    SELECT 1
    FROM public.organization_members om
    WHERE om.organization_id = p_organization_id
      AND lower(btrim(om.email)) = v_email
  ) THEN
    -- Re-invite support: rows are write-once (the BEFORE UPDATE trigger forbids updates), so a
    -- pending row that is expired or whose inviter lost authority for its role is DELETED here and
    -- replaced by the fresh insert below. A still-honourable pending row is left untouched, so the
    -- original role is kept and the response stays identical. Nothing here reads `auth.users`.
    -- The replaced row is captured (UNIQUE (organization_id, email) means at most one) and ONE
    -- `member.invitation_superseded` audit row is written in this same transaction. The reason is
    -- derived from the predicate's first clause only (expiry); the predicate itself is unchanged.
    DELETE FROM public.organization_invitations oi
    WHERE oi.organization_id = p_organization_id
      AND oi.email = v_email
      AND NOT private.invitation_is_acceptable(
        oi.organization_id,
        oi.invited_by,
        oi.role,
        oi.expires_at
      )
    RETURNING
      oi.id,
      oi.role,
      oi.invited_by,
      oi.expires_at,
      CASE WHEN oi.expires_at > now() THEN 'inviter_not_authorized' ELSE 'expired' END
    INTO
      v_old_id,
      v_old_role,
      v_old_invited_by,
      v_old_expires_at,
      v_old_reason;

    IF v_old_id IS NOT NULL THEN
      INSERT INTO public.audit_logs (
        organization_id,
        actor_user_id,
        action,
        entity_type,
        entity_id,
        metadata
      ) VALUES (
        p_organization_id,
        v_actor_id,
        'member.invitation_superseded',
        'organization_invitation',
        v_old_id,
        jsonb_build_object(
          'invitation_id', v_old_id,
          'email', v_email,
          'role', v_old_role,
          'invited_by', v_old_invited_by,
          'expires_at', to_char(v_old_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
          'reason', v_old_reason
        )
      );
    END IF;

    INSERT INTO public.organization_invitations (
      organization_id,
      email,
      role,
      invited_by
    ) VALUES (
      p_organization_id,
      v_email,
      p_role,
      v_actor_id
    )
    ON CONFLICT (organization_id, email) DO NOTHING
    RETURNING id INTO v_invitation_id;

    IF v_invitation_id IS NOT NULL THEN
      INSERT INTO public.audit_logs (
        organization_id,
        actor_user_id,
        action,
        entity_type,
        entity_id,
        metadata
      ) VALUES (
        p_organization_id,
        v_actor_id,
        'member.invited',
        'organization_invitation',
        v_invitation_id,
        jsonb_build_object(
          'email', v_email,
          'role', p_role
        )
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'accepted', true,
    'message', 'Invitation recorded. It becomes available once the recipient signs in with this confirmed email address.'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.add_organization_member_by_email(UUID, TEXT, public.org_member_role) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_organization_member_by_email(UUID, TEXT, public.org_member_role) TO authenticated;

-- 8.4 Invitee's Own Pending Invitations (the ONLY way an invitee can read invitations)
-- Matches the CALLER's current normalized email; returns zero rows for unconfirmed, deleted,
-- anonymous, SSO, banned, or sandbox-demo callers. Sandbox organizations are never listed.
CREATE OR REPLACE FUNCTION public.list_my_pending_invitations()
RETURNS TABLE (
  invitation_id UUID,
  org_id UUID,
  org_name TEXT,
  org_slug TEXT,
  org_base_currency TEXT,
  invited_role public.org_member_role,
  invited_at TIMESTAMPTZ,
  invitation_expires_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    oi.id,
    o.id,
    o.name,
    o.slug,
    o.base_currency,
    oi.role,
    oi.created_at,
    oi.expires_at
  FROM private.invitee_profile() p
  JOIN public.organization_invitations oi
    ON oi.email = p.invitee_email
  JOIN public.organizations o
    ON o.id = oi.organization_id
  WHERE (SELECT auth.uid()) IS NOT NULL
    AND NOT p.invitee_is_sandbox_demo
    AND NOT o.is_sandbox
    AND private.invitation_is_acceptable(oi.organization_id, oi.invited_by, oi.role, oi.expires_at)
    AND NOT EXISTS (
      SELECT 1
      FROM public.organization_members om
      WHERE om.organization_id = oi.organization_id
        AND om.user_id = (SELECT auth.uid())
    )
  ORDER BY oi.created_at DESC;
$$;

REVOKE ALL ON FUNCTION public.list_my_pending_invitations() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_my_pending_invitations() TO authenticated;

-- 8.4b Owner/Admin Invitation Listing with DB-computed eligibility
-- Same visibility gate as the table's `organization_invitations_select_owner_admin` policy
-- (caller is an ACTIVE owner/admin of p_organization_id; anyone else, including anon, gets zero
-- rows), but each row also carries `is_expired` and `is_acceptable`, the latter from the single
-- shared predicate `private.invitation_is_acceptable` so the UI never re-implements the rule.
-- Rows are never filtered out for being stale: owners/admins must still see (and revoke) them.
-- Returns no invitee profile data and never reads `auth.users`.
CREATE OR REPLACE FUNCTION public.list_org_invitations(p_organization_id UUID)
RETURNS TABLE (
  id UUID,
  organization_id UUID,
  email TEXT,
  role public.org_member_role,
  invited_by UUID,
  created_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  is_expired BOOLEAN,
  is_acceptable BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    oi.id,
    oi.organization_id,
    oi.email,
    oi.role,
    oi.invited_by,
    oi.created_at,
    oi.expires_at,
    (oi.expires_at <= now()),
    private.invitation_is_acceptable(oi.organization_id, oi.invited_by, oi.role, oi.expires_at)
  FROM public.organization_invitations oi
  WHERE (SELECT auth.uid()) IS NOT NULL
    AND p_organization_id IS NOT NULL
    AND oi.organization_id = p_organization_id
    AND private.current_user_org_role(p_organization_id) IN ('owner', 'admin')
  ORDER BY oi.created_at DESC
  LIMIT 200;
$$;

REVOKE ALL ON FUNCTION public.list_org_invitations(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_org_invitations(UUID) TO authenticated;

-- 8.5 Consent-Based Organization Invitation Acceptance RPC
-- Every failure that could reveal invitation state (no invitation, unconfirmed/deleted/anonymous/
-- SSO/banned account, email mismatch, sandbox organization, EXPIRED invitation, inviter no longer
-- authorized to grant the role) raises the same `INVITE_NOT_FOUND`
-- (P0002). Sandbox-demo callers get `SANDBOX_LOCKED` BEFORE any invitation lookup (it describes
-- only the caller's own account). Replaying a successful accept finds no invitation and fails.
CREATE OR REPLACE FUNCTION public.accept_organization_invite(
  p_organization_id UUID
)
RETURNS public.organization_members
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id UUID;
  v_email TEXT;
  v_display_name TEXT;
  v_is_sandbox_demo BOOLEAN;
  v_invitation public.organization_invitations;
  v_inviter_id UUID;
  v_member public.organization_members;
  v_inserted BOOLEAN;
BEGIN
  v_actor_id := (SELECT auth.uid());
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Authentication required to accept an invitation'
      USING ERRCODE = '42501';
  END IF;

  IF p_organization_id IS NULL THEN
    RAISE EXCEPTION 'INVITE_NOT_FOUND'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT p.invitee_email, p.invitee_display_name, p.invitee_is_sandbox_demo
  INTO v_email, v_display_name, v_is_sandbox_demo
  FROM private.invitee_profile() p;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITE_NOT_FOUND'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_is_sandbox_demo THEN
    RAISE EXCEPTION 'SANDBOX_LOCKED: Read-only sandbox demo accounts cannot accept organization invitations'
      USING ERRCODE = '42501';
  END IF;

  SELECT oi.*
  INTO v_invitation
  FROM public.organization_invitations oi
  JOIN public.organizations o ON o.id = oi.organization_id
  WHERE oi.organization_id = p_organization_id
    AND oi.email = v_email
    AND NOT o.is_sandbox
    -- Same predicate as `list_my_pending_invitations()`: expiry + inviter still authorized.
    AND private.invitation_is_acceptable(oi.organization_id, oi.invited_by, oi.role, oi.expires_at)
  FOR UPDATE OF oi;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITE_NOT_FOUND'
      USING ERRCODE = 'P0002';
  END IF;

  v_inviter_id := CASE
    WHEN EXISTS (SELECT 1 FROM auth.users iu WHERE iu.id = v_invitation.invited_by)
      THEN v_invitation.invited_by
    ELSE NULL
  END;

  INSERT INTO public.organization_members (
    organization_id,
    user_id,
    email,
    role,
    status,
    display_name,
    invited_by
  ) VALUES (
    v_invitation.organization_id,
    v_actor_id,
    v_email,
    v_invitation.role,
    'active',
    v_display_name,
    v_inviter_id
  )
  ON CONFLICT (organization_id, user_id) DO NOTHING
  RETURNING * INTO v_member;

  v_inserted := FOUND;

  IF NOT v_inserted THEN
    -- Already a member (any status): leave the existing membership untouched (idempotent).
    SELECT om.*
    INTO v_member
    FROM public.organization_members om
    WHERE om.organization_id = v_invitation.organization_id
      AND om.user_id = v_actor_id;
  END IF;

  DELETE FROM public.organization_invitations
  WHERE id = v_invitation.id;

  IF v_inserted THEN
    INSERT INTO public.audit_logs (
      organization_id,
      actor_user_id,
      action,
      entity_type,
      entity_id,
      metadata
    ) VALUES (
      v_invitation.organization_id,
      v_actor_id,
      'member.accepted',
      'organization_member',
      v_member.id,
      jsonb_build_object(
        'role', v_member.role,
        'invitation_id', v_invitation.id
      )
    );
  END IF;

  RETURN v_member;
END;
$$;

REVOKE ALL ON FUNCTION public.accept_organization_invite(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_organization_invite(UUID) TO authenticated;

-- 8.6 Revoke (Cancel) a Pending Invitation
-- Preserves the previous capability of owners/admins removing a pending invite. Admins cannot
-- revoke owner-role invitations (mirrors the invite rule). Sandbox organizations are locked.
CREATE OR REPLACE FUNCTION public.revoke_organization_invitation(
  p_organization_id UUID,
  p_invitation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id UUID;
  v_actor_role public.org_member_role;
  v_is_sandbox BOOLEAN;
  v_invitation public.organization_invitations;
BEGIN
  v_actor_id := (SELECT auth.uid());
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Authentication required to revoke invitations'
      USING ERRCODE = '42501';
  END IF;

  IF p_organization_id IS NULL OR p_invitation_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Organization ID and invitation ID are required'
      USING ERRCODE = '22023';
  END IF;

  v_actor_role := private.current_user_org_role(p_organization_id);
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'FORBIDDEN: Only active organization owners or admins may revoke invitations'
      USING ERRCODE = '42501';
  END IF;

  SELECT o.is_sandbox
  INTO v_is_sandbox
  FROM public.organizations o
  WHERE o.id = p_organization_id;

  IF COALESCE(v_is_sandbox, false) THEN
    RAISE EXCEPTION 'SANDBOX_LOCKED: Sandbox organizations cannot modify invitations'
      USING ERRCODE = '42501';
  END IF;

  SELECT oi.*
  INTO v_invitation
  FROM public.organization_invitations oi
  WHERE oi.id = p_invitation_id
    AND oi.organization_id = p_organization_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITE_NOT_FOUND'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_actor_role = 'admin' AND v_invitation.role = 'owner' THEN
    RAISE EXCEPTION 'FORBIDDEN: Admins cannot revoke owner invitations'
      USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.organization_invitations
  WHERE id = v_invitation.id;

  INSERT INTO public.audit_logs (
    organization_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    metadata
  ) VALUES (
    p_organization_id,
    v_actor_id,
    'member.invitation_revoked',
    'organization_invitation',
    v_invitation.id,
    jsonb_build_object(
      'email', v_invitation.email,
      'role', v_invitation.role
    )
  );

  RETURN jsonb_build_object('revoked', true);
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_organization_invitation(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_organization_invitation(UUID, UUID) TO authenticated;
