-- =============================================================================
-- Closebook — Cycle 5 Migration: Virtual Data Room (VDR)
-- =============================================================================
-- Tables (all tenant-scoped, RLS on, SELECT-only grants, every write is a
-- SECURITY DEFINER RPC):
--   lp_portal_access       links an ACTIVE external_lp membership to ONE LP institution
--   vdr_folders            flat folders per fund
--   vdr_documents          a document (title, visibility, pointer to its current version)
--   vdr_document_versions  one uploaded PDF per row; status machine enforced by trigger
--   vdr_permissions        institution-level share grants (one-way revocation)
--   vdr_access_logs        append-only access audit (authorized -> signed | sign_failed)
--
-- Storage: private bucket `vdr-documents`. Users get exactly ONE storage policy:
-- INSERT of their own pending, unexpired, server-generated path. There is NO
-- SELECT / UPDATE / DELETE policy for any user role on this bucket, so ordinary
-- users can never read, list, sign, overwrite or remove VDR objects. Only the
-- `vdr-access` Edge Function (service role, after `authorize_vdr_access` /
-- `authorize_vdr_discard` succeeded for the caller's JWT) signs and removes.
--
-- Authority layers (every layer is required; none replaces another):
--   1. Grants: `authenticated` has SELECT only; `anon` / `service_role` / PUBLIC
--      hold no table privileges.
--   2. RLS: internal team (owner/admin/deal_lead) reads metadata. external_lp has
--      NO table reads; LPs use `list_lp_shared_vdr_documents` and
--      `authorize_vdr_access` only.
--   3. RPCs authorize FIRST (uid -> active membership role -> role allowed ->
--      sandbox lock) and only then look rows up, always by organization_id AND id.
--   4. Guard triggers: identity/tenant freeze, version status machine, one-way
--      revocations, append-only access log, current-version integrity.
--   5. Revocation triggers on Cycle 2/3 tables: member removal / suspension /
--      role change, institution archive and fund archive revoke live access.
--      Nothing is ever restored automatically.
--
-- Lock order used by every writer: fund -> institution -> document -> version.
-- `finalize_vdr_upload`, `authorize_vdr_discard` and `finalize_vdr_discard` all
-- lock document THEN version, so a concurrent finalize and discard serialise:
-- finalize refuses a non-pending version, discard refuses an available one.
-- PGlite is single-connection: lock waits are not provable there.
--
-- Errors: stable message prefixes with fixed SQLSTATEs (P0002 NOT_FOUND, 42501
-- FORBIDDEN / SANDBOX_LOCKED / ARCHIVED_RECORD / IMMUTABLE_*, 22023
-- VALIDATION_ERROR, P0001 domain errors). The TypeScript layer maps by prefix
-- and never forwards raw database text.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Tables & Indexes
-- -----------------------------------------------------------------------------
-- Actor columns intentionally have NO FK to `auth.users` (historical ids).

-- 1.1 lp_portal_access -------------------------------------------------------
-- `membership_id` is a plain UUID (like `invited_by`): the link is valid only while
-- THAT membership row is the caller's CURRENT active external_lp membership. A
-- removed-and-reinvited member gets a NEW membership id, so old links never match.
CREATE TABLE public.lp_portal_access (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  membership_id UUID NOT NULL,
  user_id UUID NOT NULL,
  lp_institution_id UUID NOT NULL,
  granted_by UUID,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  revoked_by UUID,
  revoke_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT lp_portal_access_org_id_unique UNIQUE (organization_id, id),
  CONSTRAINT lp_portal_access_institution_fk FOREIGN KEY (organization_id, lp_institution_id)
    REFERENCES public.lp_institutions (organization_id, id)
    ON DELETE NO ACTION,
  CONSTRAINT lp_portal_access_revoke_chk CHECK (
    (revoked_at IS NULL AND revoked_by IS NULL AND revoke_reason IS NULL)
    OR (
      revoked_at IS NOT NULL
      AND revoke_reason IN (
        'manual', 'member_removed', 'member_suspended', 'role_changed', 'institution_archived'
      )
    )
  )
);

-- One ACTIVE link per (organization, user).
CREATE UNIQUE INDEX uq_lp_portal_access_active_user
  ON public.lp_portal_access (organization_id, user_id)
  WHERE revoked_at IS NULL;
CREATE INDEX idx_lp_portal_access_org_institution
  ON public.lp_portal_access (organization_id, lp_institution_id);
CREATE INDEX idx_lp_portal_access_org_membership
  ON public.lp_portal_access (organization_id, membership_id)
  WHERE revoked_at IS NULL;

-- 1.2 vdr_folders --------------------------------------------------------------
CREATE TABLE public.vdr_folders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  fund_id UUID NOT NULL,
  name TEXT NOT NULL,
  name_key TEXT GENERATED ALWAYS AS (
    lower(regexp_replace(btrim(normalize(name, NFKC)), '\s+', ' ', 'g'))
  ) STORED,
  archived_at TIMESTAMPTZ,
  archived_by UUID,
  row_version INTEGER NOT NULL DEFAULT 1,
  created_by UUID,
  updated_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT vdr_folders_org_id_unique UNIQUE (organization_id, id),
  -- Target of the document folder FK: a document's folder must belong to the SAME fund.
  CONSTRAINT vdr_folders_org_fund_id_unique UNIQUE (organization_id, fund_id, id),
  CONSTRAINT vdr_folders_fund_fk FOREIGN KEY (organization_id, fund_id)
    REFERENCES public.funds (organization_id, id)
    ON DELETE NO ACTION,
  CONSTRAINT vdr_folders_name_chk CHECK (
    char_length(btrim(name)) BETWEEN 1 AND 120 AND name !~ '[[:cntrl:]]'
  )
);

CREATE UNIQUE INDEX uq_vdr_folders_org_fund_name_active
  ON public.vdr_folders (organization_id, fund_id, name_key)
  WHERE archived_at IS NULL;

-- 1.3 vdr_documents ------------------------------------------------------------
CREATE TABLE public.vdr_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  fund_id UUID NOT NULL,
  folder_id UUID,
  title TEXT NOT NULL,
  internal_only BOOLEAN NOT NULL DEFAULT true,
  -- NULL until the first upload is finalized. When set it ALWAYS points at an
  -- `available` version of THIS document (composite FK + guard trigger).
  current_version_id UUID,
  archived_at TIMESTAMPTZ,
  archived_by UUID,
  -- Set when a never-published draft lost all of its versions to discard.
  discarded_at TIMESTAMPTZ,
  row_version INTEGER NOT NULL DEFAULT 1,
  created_by UUID,
  updated_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT vdr_documents_org_id_unique UNIQUE (organization_id, id),
  CONSTRAINT vdr_documents_fund_fk FOREIGN KEY (organization_id, fund_id)
    REFERENCES public.funds (organization_id, id)
    ON DELETE NO ACTION,
  -- MATCH SIMPLE (default) on purpose: a NULL folder_id skips the check; a non-null
  -- folder must belong to the same organization AND the same fund.
  CONSTRAINT vdr_documents_folder_fk FOREIGN KEY (organization_id, fund_id, folder_id)
    REFERENCES public.vdr_folders (organization_id, fund_id, id)
    ON DELETE NO ACTION,
  CONSTRAINT vdr_documents_title_chk CHECK (
    char_length(btrim(title)) BETWEEN 1 AND 200 AND title !~ '[[:cntrl:]]'
  ),
  CONSTRAINT vdr_documents_discarded_chk CHECK (
    discarded_at IS NULL OR current_version_id IS NULL
  )
);

CREATE INDEX idx_vdr_documents_org_fund_created
  ON public.vdr_documents (organization_id, fund_id, created_at DESC);
CREATE INDEX idx_vdr_documents_org_fund_folder
  ON public.vdr_documents (organization_id, fund_id, folder_id);

-- 1.4 vdr_document_versions ----------------------------------------------------
-- Status machine (trigger-enforced):
--   pending    -> available | failed | discarding
--   failed     -> discarding
--   discarding -> discarded | failed
--   available and discarded are terminal (available is never discarded or edited).
-- A pending version past `upload_expires_at` counts as failed (expired) everywhere.
CREATE TABLE public.vdr_document_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  document_id UUID NOT NULL,
  version_number INTEGER NOT NULL,
  -- Server-generated, never derived from the filename.
  storage_path TEXT NOT NULL,
  -- Sanitized display name only.
  original_filename TEXT NOT NULL,
  declared_size_bytes BIGINT NOT NULL,
  declared_mime TEXT NOT NULL DEFAULT 'application/pdf',
  status TEXT NOT NULL DEFAULT 'pending',
  uploaded_by UUID NOT NULL,
  upload_expires_at TIMESTAMPTZ NOT NULL,
  finalized_at TIMESTAMPTZ,
  -- Copied from Storage object metadata at finalize (declared Content-Type and size).
  size_bytes BIGINT,
  mime TEXT,
  failure_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT vdr_document_versions_org_id_unique UNIQUE (organization_id, id),
  -- Target of vdr_documents.current_version FK: the pointer must reference THIS document.
  CONSTRAINT vdr_document_versions_org_id_document_unique UNIQUE (organization_id, id, document_id),
  -- Target of vdr_access_logs FK.
  CONSTRAINT vdr_document_versions_org_document_id_unique UNIQUE (organization_id, document_id, id),
  CONSTRAINT vdr_document_versions_number_unique UNIQUE (organization_id, document_id, version_number),
  CONSTRAINT vdr_document_versions_storage_path_unique UNIQUE (storage_path),
  CONSTRAINT vdr_document_versions_document_fk FOREIGN KEY (organization_id, document_id)
    REFERENCES public.vdr_documents (organization_id, id)
    ON DELETE NO ACTION,
  CONSTRAINT vdr_document_versions_number_chk CHECK (version_number BETWEEN 1 AND 10000),
  CONSTRAINT vdr_document_versions_path_chk CHECK (
    storage_path = 'org/' || organization_id::text || '/doc/' || document_id::text
      || '/v/' || id::text || '.pdf'
  ),
  CONSTRAINT vdr_document_versions_filename_chk CHECK (
    char_length(original_filename) BETWEEN 1 AND 200
    AND original_filename = btrim(original_filename)
    AND original_filename !~ '[[:cntrl:]/\\]'
  ),
  CONSTRAINT vdr_document_versions_declared_size_chk CHECK (
    declared_size_bytes BETWEEN 1 AND 26214400
  ),
  CONSTRAINT vdr_document_versions_declared_mime_chk CHECK (declared_mime = 'application/pdf'),
  CONSTRAINT vdr_document_versions_status_chk CHECK (
    status IN ('pending', 'available', 'failed', 'discarding', 'discarded')
  ),
  CONSTRAINT vdr_document_versions_expiry_chk CHECK (upload_expires_at > created_at),
  -- finalized_at / size / mime exist exactly for an available version.
  CONSTRAINT vdr_document_versions_available_chk CHECK (
    (status = 'available'
      AND finalized_at IS NOT NULL
      AND size_bytes BETWEEN 1 AND 26214400
      AND mime = 'application/pdf')
    OR (status <> 'available' AND finalized_at IS NULL AND size_bytes IS NULL AND mime IS NULL)
  ),
  CONSTRAINT vdr_document_versions_failure_chk CHECK (
    (status <> 'failed' OR failure_reason IS NOT NULL)
    AND (status NOT IN ('pending', 'available') OR failure_reason IS NULL)
    AND (failure_reason IS NULL OR failure_reason ~ '^[a-z_]{1,64}$')
  )
);

ALTER TABLE public.vdr_documents
  ADD CONSTRAINT vdr_documents_current_version_fk
  FOREIGN KEY (organization_id, current_version_id, id)
  REFERENCES public.vdr_document_versions (organization_id, id, document_id)
  ON DELETE NO ACTION;

CREATE INDEX idx_vdr_documents_org_current_version
  ON public.vdr_documents (organization_id, current_version_id, id);
CREATE INDEX idx_vdr_document_versions_org_status_expiry
  ON public.vdr_document_versions (organization_id, status, upload_expires_at);

-- 1.5 vdr_permissions ----------------------------------------------------------
CREATE TABLE public.vdr_permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  document_id UUID NOT NULL,
  lp_institution_id UUID NOT NULL,
  granted_by UUID,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  revoked_by UUID,
  revoke_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT vdr_permissions_org_id_unique UNIQUE (organization_id, id),
  CONSTRAINT vdr_permissions_document_fk FOREIGN KEY (organization_id, document_id)
    REFERENCES public.vdr_documents (organization_id, id)
    ON DELETE NO ACTION,
  CONSTRAINT vdr_permissions_institution_fk FOREIGN KEY (organization_id, lp_institution_id)
    REFERENCES public.lp_institutions (organization_id, id)
    ON DELETE NO ACTION,
  CONSTRAINT vdr_permissions_revoke_chk CHECK (
    (revoked_at IS NULL AND revoked_by IS NULL AND revoke_reason IS NULL)
    OR (
      revoked_at IS NOT NULL
      AND revoke_reason IN (
        'manual', 'made_internal', 'document_archived', 'institution_archived', 'fund_archived'
      )
    )
  )
);

-- One ACTIVE grant per (document, institution). Re-sharing after a revoke creates a NEW row.
CREATE UNIQUE INDEX uq_vdr_permissions_active
  ON public.vdr_permissions (organization_id, document_id, lp_institution_id)
  WHERE revoked_at IS NULL;
CREATE INDEX idx_vdr_permissions_org_document_granted
  ON public.vdr_permissions (organization_id, document_id, granted_at DESC);
CREATE INDEX idx_vdr_permissions_org_institution
  ON public.vdr_permissions (organization_id, lp_institution_id);

-- 1.6 vdr_access_logs ----------------------------------------------------------
-- One `authorized` row per access attempt (id = attempt_id) and AT MOST ONE terminal
-- row (`signed` or `sign_failed`) referencing it. The self-referencing composite FK
-- forces the terminal row to carry the authorized row's org / actor / document /
-- version. NEVER stores URLs, tokens or signatures.
CREATE TABLE public.vdr_access_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  attempt_id UUID NOT NULL,
  event TEXT NOT NULL,
  actor_user_id UUID NOT NULL,
  document_id UUID NOT NULL,
  version_id UUID NOT NULL,
  -- NULL for internal-team access.
  lp_institution_id UUID,
  ttl_seconds INTEGER NOT NULL,
  expires_at TIMESTAMPTZ,
  error_code TEXT,
  watermark JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT vdr_access_logs_org_id_unique UNIQUE (organization_id, id),
  CONSTRAINT vdr_access_logs_attempt_target_unique
    UNIQUE (organization_id, id, actor_user_id, document_id, version_id),
  CONSTRAINT vdr_access_logs_attempt_fk
    FOREIGN KEY (organization_id, attempt_id, actor_user_id, document_id, version_id)
    REFERENCES public.vdr_access_logs (organization_id, id, actor_user_id, document_id, version_id)
    ON DELETE NO ACTION,
  CONSTRAINT vdr_access_logs_version_fk FOREIGN KEY (organization_id, document_id, version_id)
    REFERENCES public.vdr_document_versions (organization_id, document_id, id)
    ON DELETE NO ACTION,
  CONSTRAINT vdr_access_logs_institution_fk FOREIGN KEY (organization_id, lp_institution_id)
    REFERENCES public.lp_institutions (organization_id, id)
    ON DELETE NO ACTION,
  CONSTRAINT vdr_access_logs_event_chk CHECK (event IN ('authorized', 'signed', 'sign_failed')),
  CONSTRAINT vdr_access_logs_attempt_identity_chk CHECK ((event = 'authorized') = (id = attempt_id)),
  CONSTRAINT vdr_access_logs_ttl_chk CHECK (ttl_seconds BETWEEN 1 AND 300),
  CONSTRAINT vdr_access_logs_expires_chk CHECK ((event = 'signed') = (expires_at IS NOT NULL)),
  CONSTRAINT vdr_access_logs_error_chk CHECK (
    ((event = 'sign_failed') = (error_code IS NOT NULL))
    AND (error_code IS NULL OR error_code ~ '^[a-z0-9_]{1,64}$')
  ),
  CONSTRAINT vdr_access_logs_watermark_chk CHECK (jsonb_typeof(watermark) = 'object')
);

CREATE UNIQUE INDEX uq_vdr_access_logs_authorized
  ON public.vdr_access_logs (attempt_id)
  WHERE event = 'authorized';
-- At most ONE terminal outcome per attempt.
CREATE UNIQUE INDEX uq_vdr_access_logs_terminal
  ON public.vdr_access_logs (attempt_id)
  WHERE event IN ('signed', 'sign_failed');
CREATE INDEX idx_vdr_access_logs_org_created
  ON public.vdr_access_logs (organization_id, created_at DESC);
CREATE INDEX idx_vdr_access_logs_org_attempt_target
  ON public.vdr_access_logs (organization_id, attempt_id, actor_user_id, document_id, version_id);
CREATE INDEX idx_vdr_access_logs_org_document_version
  ON public.vdr_access_logs (organization_id, document_id, version_id);
CREATE INDEX idx_vdr_access_logs_org_institution
  ON public.vdr_access_logs (organization_id, lp_institution_id)
  WHERE lp_institution_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 2. Row-Level Security & Grants (SELECT only; all writes are RPC-only)
-- -----------------------------------------------------------------------------
ALTER TABLE public.lp_portal_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vdr_folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vdr_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vdr_document_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vdr_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vdr_access_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON
  public.lp_portal_access,
  public.vdr_folders,
  public.vdr_documents,
  public.vdr_document_versions,
  public.vdr_permissions,
  public.vdr_access_logs
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON
  public.lp_portal_access,
  public.vdr_folders,
  public.vdr_documents,
  public.vdr_document_versions,
  public.vdr_permissions,
  public.vdr_access_logs
TO authenticated;

CREATE POLICY "lp_portal_access_select_internal_team" ON public.lp_portal_access
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[])
    )
  );

CREATE POLICY "vdr_folders_select_internal_team" ON public.vdr_folders
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[])
    )
  );

CREATE POLICY "vdr_documents_select_internal_team" ON public.vdr_documents
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[])
    )
  );

CREATE POLICY "vdr_document_versions_select_internal_team" ON public.vdr_document_versions
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[])
    )
  );

CREATE POLICY "vdr_permissions_select_internal_team" ON public.vdr_permissions
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[])
    )
  );

CREATE POLICY "vdr_access_logs_select_internal_team" ON public.vdr_access_logs
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[])
    )
  );

-- -----------------------------------------------------------------------------
-- 3. Guard Triggers
-- -----------------------------------------------------------------------------

-- Shared "only the organization cascade may delete" check.
CREATE FUNCTION private.vdr_org_exists(p_org UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = p_org);
$$;

REVOKE ALL ON FUNCTION private.vdr_org_exists(UUID) FROM PUBLIC, anon, authenticated, service_role;

-- 3.1 lp_portal_access / vdr_permissions: insert, then ONE one-way revocation.
CREATE FUNCTION private.trg_lp_portal_access_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT private.vdr_org_exists(OLD.organization_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'IMMUTABLE_ROW: Portal links cannot be deleted; revoke them instead'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NOT private.is_trusted_seed_session() THEN
      PERFORM private.crm_assert_org_writable(NEW.organization_id);
      NEW.granted_by := (SELECT auth.uid());
      NEW.granted_at := now();
      NEW.created_at := now();
      NEW.updated_at := now();
    END IF;
    NEW.revoked_at := NULL;
    NEW.revoked_by := NULL;
    NEW.revoke_reason := NULL;
    RETURN NEW;
  END IF;

  -- UPDATE: the ONLY permitted change is a one-way revocation (never cleared). Revoking
  -- only reduces access, so it is allowed in every organization (also by cascades).
  IF OLD.revoked_at IS NOT NULL
     OR NEW.revoked_at IS NULL
     OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.membership_id IS DISTINCT FROM OLD.membership_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.lp_institution_id IS DISTINCT FROM OLD.lp_institution_id
     OR NEW.granted_by IS DISTINCT FROM OLD.granted_by
     OR NEW.granted_at IS DISTINCT FROM OLD.granted_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: Portal links can only be revoked, once'
      USING ERRCODE = '42501';
  END IF;

  NEW.revoked_at := now();
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_lp_portal_access_guard() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.trg_vdr_permissions_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT private.vdr_org_exists(OLD.organization_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'IMMUTABLE_ROW: Share grants cannot be deleted; revoke them instead'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NOT private.is_trusted_seed_session() THEN
      PERFORM private.crm_assert_org_writable(NEW.organization_id);
      NEW.granted_by := (SELECT auth.uid());
      NEW.granted_at := now();
      NEW.created_at := now();
      NEW.updated_at := now();
    END IF;
    NEW.revoked_at := NULL;
    NEW.revoked_by := NULL;
    NEW.revoke_reason := NULL;
    RETURN NEW;
  END IF;

  IF OLD.revoked_at IS NOT NULL
     OR NEW.revoked_at IS NULL
     OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.document_id IS DISTINCT FROM OLD.document_id
     OR NEW.lp_institution_id IS DISTINCT FROM OLD.lp_institution_id
     OR NEW.granted_by IS DISTINCT FROM OLD.granted_by
     OR NEW.granted_at IS DISTINCT FROM OLD.granted_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: Share grants can only be revoked, once'
      USING ERRCODE = '42501';
  END IF;

  NEW.revoked_at := now();
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_vdr_permissions_guard() FROM PUBLIC, anon, authenticated, service_role;

-- 3.2 vdr_folders
CREATE FUNCTION private.trg_vdr_folders_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_trusted BOOLEAN;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT private.vdr_org_exists(OLD.organization_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'IMMUTABLE_ROW: Folders cannot be deleted; archive them instead'
      USING ERRCODE = '42501';
  END IF;

  v_trusted := private.is_trusted_seed_session();

  IF TG_OP = 'INSERT' THEN
    IF NOT v_trusted THEN
      PERFORM private.crm_assert_org_writable(NEW.organization_id);
      NEW.created_by := (SELECT auth.uid());
      NEW.updated_by := (SELECT auth.uid());
      NEW.created_at := now();
      NEW.updated_at := now();
    END IF;
    NEW.row_version := 1;
    NEW.archived_at := NULL;
    NEW.archived_by := NULL;
    RETURN NEW;
  END IF;

  IF NOT v_trusted THEN
    PERFORM private.crm_assert_org_writable(OLD.organization_id);
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.fund_id IS DISTINCT FROM OLD.fund_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'IMMUTABLE_COLUMN: folder identity, tenant, fund and creation fields cannot be modified'
      USING ERRCODE = '42501';
  END IF;

  -- Archiving is one-way; an archived folder is frozen.
  IF OLD.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Archived folders are read-only'
      USING ERRCODE = '42501';
  END IF;
  IF NEW.archived_at IS NOT NULL THEN
    NEW.archived_at := now();
    NEW.archived_by := (SELECT auth.uid());
  ELSE
    NEW.archived_by := NULL;
  END IF;

  NEW.updated_at := now();
  NEW.updated_by := (SELECT auth.uid());
  NEW.row_version := OLD.row_version + 1;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_vdr_folders_guard() FROM PUBLIC, anon, authenticated, service_role;

-- 3.3 vdr_documents
CREATE FUNCTION private.trg_vdr_documents_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_trusted BOOLEAN;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT private.vdr_org_exists(OLD.organization_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'IMMUTABLE_ROW: Documents cannot be deleted; archive them instead'
      USING ERRCODE = '42501';
  END IF;

  v_trusted := private.is_trusted_seed_session();

  IF TG_OP = 'INSERT' THEN
    IF NOT v_trusted THEN
      PERFORM private.crm_assert_org_writable(NEW.organization_id);
      NEW.created_by := (SELECT auth.uid());
      NEW.updated_by := (SELECT auth.uid());
      NEW.created_at := now();
      NEW.updated_at := now();
    END IF;
    -- A document is always born unpublished: the pointer is set only by finalize.
    NEW.current_version_id := NULL;
    NEW.archived_at := NULL;
    NEW.archived_by := NULL;
    NEW.discarded_at := NULL;
    NEW.row_version := 1;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.fund_id IS DISTINCT FROM OLD.fund_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'IMMUTABLE_COLUMN: document identity, tenant, fund and creation fields cannot be modified'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.discarded_at IS NOT NULL OR OLD.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Archived or discarded documents are read-only'
      USING ERRCODE = '42501';
  END IF;

  -- A discard can only mark a never-published draft (finalize_vdr_discard, service role,
  -- which only ever runs for versions authorized in a non-sandbox organization).
  IF NEW.discarded_at IS NOT NULL THEN
    IF NEW.current_version_id IS NOT NULL THEN
      RAISE EXCEPTION 'IMMUTABLE_ROW: A published document cannot be discarded'
        USING ERRCODE = '42501';
    END IF;
    NEW.discarded_at := now();
  ELSIF NOT v_trusted THEN
    PERFORM private.crm_assert_org_writable(OLD.organization_id);
  END IF;

  IF NEW.archived_at IS NOT NULL THEN
    NEW.archived_at := now();
    NEW.archived_by := (SELECT auth.uid());
  ELSE
    NEW.archived_by := NULL;
  END IF;

  -- The current-version pointer is never cleared and always targets an AVAILABLE
  -- version of THIS document (the composite FK pins the document).
  IF NEW.current_version_id IS DISTINCT FROM OLD.current_version_id THEN
    IF NEW.current_version_id IS NULL
       OR NOT EXISTS (
         SELECT 1 FROM public.vdr_document_versions v
         WHERE v.organization_id = NEW.organization_id
           AND v.document_id = NEW.id
           AND v.id = NEW.current_version_id
           AND v.status = 'available'
       )
    THEN
      RAISE EXCEPTION 'IMMUTABLE_ROW: The current version must be an available version of this document'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  NEW.updated_at := now();
  NEW.updated_by := (SELECT auth.uid());
  NEW.row_version := OLD.row_version + 1;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_vdr_documents_guard() FROM PUBLIC, anon, authenticated, service_role;

-- 3.4 vdr_document_versions: append-only except the status machine.
CREATE FUNCTION private.trg_vdr_document_versions_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_trusted BOOLEAN;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT private.vdr_org_exists(OLD.organization_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'IMMUTABLE_ROW: Document versions cannot be deleted'
      USING ERRCODE = '42501';
  END IF;

  v_trusted := private.is_trusted_seed_session();

  IF TG_OP = 'INSERT' THEN
    IF NOT v_trusted THEN
      PERFORM private.crm_assert_org_writable(NEW.organization_id);
      NEW.uploaded_by := (SELECT auth.uid());
      NEW.created_at := now();
      NEW.updated_at := now();
      NEW.upload_expires_at := NEW.created_at + interval '1 hour';
    ELSE
      NEW.upload_expires_at := COALESCE(NEW.upload_expires_at, NEW.created_at + interval '1 hour');
    END IF;
    NEW.status := 'pending';
    NEW.declared_mime := 'application/pdf';
    NEW.finalized_at := NULL;
    NEW.size_bytes := NULL;
    NEW.mime := NULL;
    NEW.failure_reason := NULL;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.document_id IS DISTINCT FROM OLD.document_id
     OR NEW.version_number IS DISTINCT FROM OLD.version_number
     OR NEW.storage_path IS DISTINCT FROM OLD.storage_path
     OR NEW.original_filename IS DISTINCT FROM OLD.original_filename
     OR NEW.declared_size_bytes IS DISTINCT FROM OLD.declared_size_bytes
     OR NEW.declared_mime IS DISTINCT FROM OLD.declared_mime
     OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.upload_expires_at IS DISTINCT FROM OLD.upload_expires_at
  THEN
    RAISE EXCEPTION 'IMMUTABLE_COLUMN: version identity, path, upload and creation fields cannot be modified'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.status IN ('available', 'discarded') THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: Available and discarded versions are final'
      USING ERRCODE = '42501';
  END IF;

  IF NOT (
    (OLD.status = 'pending' AND NEW.status IN ('available', 'failed', 'discarding'))
    OR (OLD.status = 'failed' AND NEW.status = 'discarding')
    OR (OLD.status = 'discarding' AND NEW.status IN ('discarded', 'failed'))
  ) THEN
    RAISE EXCEPTION 'INVALID_STATE: This version status change is not allowed'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.status = 'available' THEN
    IF NOT v_trusted THEN
      PERFORM private.crm_assert_org_writable(OLD.organization_id);
    END IF;
    NEW.finalized_at := now();
  ELSE
    NEW.finalized_at := NULL;
    NEW.size_bytes := NULL;
    NEW.mime := NULL;
  END IF;

  IF NEW.status <> 'failed' THEN
    NEW.failure_reason := OLD.failure_reason;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_vdr_document_versions_guard() FROM PUBLIC, anon, authenticated, service_role;

-- 3.5 vdr_access_logs: append-only, terminal rows must mirror their authorized row.
CREATE FUNCTION private.trg_vdr_access_logs_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_auth public.vdr_access_logs;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: VDR access logs are append-only'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF NOT private.vdr_org_exists(OLD.organization_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'IMMUTABLE_ROW: VDR access logs cannot be deleted'
      USING ERRCODE = '42501';
  END IF;

  NEW.created_at := now();
  NEW.updated_at := now();

  IF NEW.event <> 'authorized' THEN
    SELECT l.* INTO v_auth
    FROM public.vdr_access_logs l
    WHERE l.id = NEW.attempt_id AND l.organization_id = NEW.organization_id;
    IF NOT FOUND
       OR v_auth.event <> 'authorized'
       OR v_auth.actor_user_id IS DISTINCT FROM NEW.actor_user_id
       OR v_auth.document_id IS DISTINCT FROM NEW.document_id
       OR v_auth.version_id IS DISTINCT FROM NEW.version_id
       OR v_auth.lp_institution_id IS DISTINCT FROM NEW.lp_institution_id
    THEN
      RAISE EXCEPTION 'INVALID_ATTEMPT: A terminal access event must match its authorized attempt'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_vdr_access_logs_guard() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_10_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.lp_portal_access
  FOR EACH ROW EXECUTE FUNCTION private.trg_lp_portal_access_guard();

CREATE TRIGGER trg_10_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.vdr_permissions
  FOR EACH ROW EXECUTE FUNCTION private.trg_vdr_permissions_guard();

CREATE TRIGGER trg_10_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.vdr_folders
  FOR EACH ROW EXECUTE FUNCTION private.trg_vdr_folders_guard();

CREATE TRIGGER trg_10_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.vdr_documents
  FOR EACH ROW EXECUTE FUNCTION private.trg_vdr_documents_guard();

CREATE TRIGGER trg_10_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.vdr_document_versions
  FOR EACH ROW EXECUTE FUNCTION private.trg_vdr_document_versions_guard();

CREATE TRIGGER trg_10_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.vdr_access_logs
  FOR EACH ROW EXECUTE FUNCTION private.trg_vdr_access_logs_guard();

-- -----------------------------------------------------------------------------
-- 4. Audit triggers (audit_logs). Metadata holds ONLY ids, statuses, short reason
--    codes and changed column names: never names, titles, filenames, emails, paths.
-- -----------------------------------------------------------------------------
CREATE FUNCTION private.vdr_write_audit(
  p_org UUID,
  p_action TEXT,
  p_entity_type TEXT,
  p_entity_id UUID,
  p_metadata JSONB
)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NOT private.vdr_org_exists(p_org) THEN
    RETURN;
  END IF;
  INSERT INTO public.audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (p_org, private.crm_audit_actor(), p_action, p_entity_type, p_entity_id, jsonb_strip_nulls(p_metadata));
END;
$$;

REVOKE ALL ON FUNCTION private.vdr_write_audit(UUID, TEXT, TEXT, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.trg_lp_portal_access_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM private.vdr_write_audit(
      NEW.organization_id, 'vdr.portal_link_granted', 'lp_portal_access', NEW.id,
      jsonb_build_object(
        'link_id', NEW.id,
        'membership_id', NEW.membership_id,
        'target_user_id', NEW.user_id,
        'lp_institution_id', NEW.lp_institution_id
      )
    );
  ELSIF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
    PERFORM private.vdr_write_audit(
      NEW.organization_id, 'vdr.portal_link_revoked', 'lp_portal_access', NEW.id,
      jsonb_build_object(
        'link_id', NEW.id,
        'membership_id', NEW.membership_id,
        'target_user_id', NEW.user_id,
        'lp_institution_id', NEW.lp_institution_id,
        'revoke_reason', NEW.revoke_reason
      )
    );
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_lp_portal_access_audit() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.trg_vdr_permissions_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM private.vdr_write_audit(
      NEW.organization_id, 'vdr.document_shared', 'vdr_document', NEW.document_id,
      jsonb_build_object(
        'permission_id', NEW.id,
        'document_id', NEW.document_id,
        'lp_institution_id', NEW.lp_institution_id
      )
    );
  ELSIF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
    PERFORM private.vdr_write_audit(
      NEW.organization_id, 'vdr.share_revoked', 'vdr_document', NEW.document_id,
      jsonb_build_object(
        'permission_id', NEW.id,
        'document_id', NEW.document_id,
        'lp_institution_id', NEW.lp_institution_id,
        'revoke_reason', NEW.revoke_reason
      )
    );
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_vdr_permissions_audit() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.trg_vdr_folders_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_action TEXT;
  v_metadata JSONB;
BEGIN
  v_metadata := jsonb_build_object('folder_id', NEW.id, 'fund_id', NEW.fund_id);
  IF TG_OP = 'INSERT' THEN
    v_action := 'vdr.folder_created';
  ELSE
    v_action := CASE
      WHEN OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL THEN 'vdr.folder_archived'
      ELSE 'vdr.folder_renamed'
    END;
    v_metadata := v_metadata || jsonb_build_object(
      'changed_fields', private.crm_changed_fields(to_jsonb(OLD), to_jsonb(NEW))
    );
  END IF;
  PERFORM private.vdr_write_audit(NEW.organization_id, v_action, 'vdr_folder', NEW.id, v_metadata);
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_vdr_folders_audit() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.trg_vdr_documents_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_base JSONB;
BEGIN
  v_base := jsonb_build_object('document_id', NEW.id, 'fund_id', NEW.fund_id);

  IF TG_OP = 'INSERT' THEN
    PERFORM private.vdr_write_audit(
      NEW.organization_id, 'vdr.document_created', 'vdr_document', NEW.id,
      v_base || jsonb_build_object('folder_id', NEW.folder_id, 'internal_only', NEW.internal_only)
    );
    RETURN NULL;
  END IF;

  IF NEW.internal_only IS DISTINCT FROM OLD.internal_only THEN
    PERFORM private.vdr_write_audit(
      NEW.organization_id, 'vdr.internal_only_changed', 'vdr_document', NEW.id,
      v_base || jsonb_build_object(
        'internal_only', NEW.internal_only,
        'changed_fields', jsonb_build_array('internal_only')
      )
    );
  END IF;
  IF NEW.current_version_id IS DISTINCT FROM OLD.current_version_id THEN
    PERFORM private.vdr_write_audit(
      NEW.organization_id, 'vdr.current_version_changed', 'vdr_document', NEW.id,
      v_base || jsonb_build_object(
        'previous_version_id', OLD.current_version_id,
        'current_version_id', NEW.current_version_id
      )
    );
  END IF;
  IF OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL THEN
    PERFORM private.vdr_write_audit(NEW.organization_id, 'vdr.document_archived', 'vdr_document', NEW.id, v_base);
  END IF;
  IF OLD.discarded_at IS NULL AND NEW.discarded_at IS NOT NULL THEN
    PERFORM private.vdr_write_audit(NEW.organization_id, 'vdr.document_discarded', 'vdr_document', NEW.id, v_base);
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_vdr_documents_audit() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.trg_vdr_document_versions_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_action TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_action := CASE WHEN NEW.version_number = 1 THEN 'vdr.upload_begun' ELSE 'vdr.replacement_begun' END;
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    v_action := CASE
      WHEN NEW.status = 'available' THEN 'vdr.upload_finalized'
      WHEN NEW.status = 'failed' AND OLD.status = 'pending' THEN 'vdr.upload_failed'
      WHEN NEW.status = 'failed' THEN 'vdr.discard_failed'
      WHEN NEW.status = 'discarding' THEN 'vdr.discard_begun'
      ELSE 'vdr.discarded'
    END;
  ELSE
    RETURN NULL;
  END IF;

  PERFORM private.vdr_write_audit(
    NEW.organization_id, v_action, 'vdr_document_version', NEW.id,
    jsonb_build_object(
      'document_id', NEW.document_id,
      'version_id', NEW.id,
      'version_number', NEW.version_number,
      'from_status', CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END,
      'to_status', NEW.status,
      'failure_reason', NEW.failure_reason
    )
  );
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_vdr_document_versions_audit() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_40_audit
  AFTER INSERT OR UPDATE ON public.lp_portal_access
  FOR EACH ROW EXECUTE FUNCTION private.trg_lp_portal_access_audit();

CREATE TRIGGER trg_40_audit
  AFTER INSERT OR UPDATE ON public.vdr_permissions
  FOR EACH ROW EXECUTE FUNCTION private.trg_vdr_permissions_audit();

CREATE TRIGGER trg_40_audit
  AFTER INSERT OR UPDATE ON public.vdr_folders
  FOR EACH ROW EXECUTE FUNCTION private.trg_vdr_folders_audit();

CREATE TRIGGER trg_40_audit
  AFTER INSERT OR UPDATE ON public.vdr_documents
  FOR EACH ROW EXECUTE FUNCTION private.trg_vdr_documents_audit();

CREATE TRIGGER trg_40_audit
  AFTER INSERT OR UPDATE ON public.vdr_document_versions
  FOR EACH ROW EXECUTE FUNCTION private.trg_vdr_document_versions_audit();

-- -----------------------------------------------------------------------------
-- 5. Revocation triggers on Cycle 2/3 tables (additive; earlier migrations untouched)
-- -----------------------------------------------------------------------------
-- Revocations only ever REDUCE access. Reactivation, unarchive or making a document
-- shareable again restores NOTHING: owners must re-link / re-share explicitly.

CREATE FUNCTION private.trg_organization_members_vdr_revoke()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_reason TEXT;
  v_member public.organization_members;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_member := OLD;
    -- An organization cascade removes the links itself.
    IF NOT private.vdr_org_exists(OLD.organization_id) THEN
      RETURN NULL;
    END IF;
    v_reason := 'member_removed';
  ELSE
    v_member := NEW;
    IF OLD.status = 'active' AND NEW.status <> 'active' THEN
      v_reason := 'member_suspended';
    ELSIF OLD.role = 'external_lp' AND NEW.role <> 'external_lp' THEN
      v_reason := 'role_changed';
    ELSE
      RETURN NULL;
    END IF;
  END IF;

  UPDATE public.lp_portal_access l
  SET revoked_at = now(), revoked_by = (SELECT auth.uid()), revoke_reason = v_reason
  WHERE l.organization_id = v_member.organization_id
    AND l.membership_id = v_member.id
    AND l.revoked_at IS NULL;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_organization_members_vdr_revoke() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_organization_members_vdr_revoke
  AFTER UPDATE OR DELETE ON public.organization_members
  FOR EACH ROW EXECUTE FUNCTION private.trg_organization_members_vdr_revoke();

CREATE FUNCTION private.trg_lp_institutions_vdr_revoke()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL THEN
    UPDATE public.lp_portal_access l
    SET revoked_at = now(), revoked_by = (SELECT auth.uid()), revoke_reason = 'institution_archived'
    WHERE l.organization_id = NEW.organization_id
      AND l.lp_institution_id = NEW.id
      AND l.revoked_at IS NULL;

    UPDATE public.vdr_permissions p
    SET revoked_at = now(), revoked_by = (SELECT auth.uid()), revoke_reason = 'institution_archived'
    WHERE p.organization_id = NEW.organization_id
      AND p.lp_institution_id = NEW.id
      AND p.revoked_at IS NULL;
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_lp_institutions_vdr_revoke() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_45_vdr_revoke
  AFTER UPDATE ON public.lp_institutions
  FOR EACH ROW EXECUTE FUNCTION private.trg_lp_institutions_vdr_revoke();

CREATE FUNCTION private.trg_funds_vdr_revoke()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'archived' THEN
    UPDATE public.vdr_permissions p
    SET revoked_at = now(), revoked_by = (SELECT auth.uid()), revoke_reason = 'fund_archived'
    FROM public.vdr_documents d
    WHERE p.organization_id = NEW.organization_id
      AND p.revoked_at IS NULL
      AND d.organization_id = p.organization_id
      AND d.id = p.document_id
      AND d.fund_id = NEW.id;
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_funds_vdr_revoke() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_45_vdr_revoke
  AFTER UPDATE ON public.funds
  FOR EACH ROW EXECUTE FUNCTION private.trg_funds_vdr_revoke();

-- -----------------------------------------------------------------------------
-- 6. Private RPC helpers (callable only from the definer RPCs below)
-- -----------------------------------------------------------------------------

-- Steps 1-4 of every user write RPC, BEFORE any tenant row is read or locked:
-- (1) a signed-in user, (2) an ACTIVE membership in the organization (a NULL role is
-- rejected, never skipped), (3) an allowed role, (4) not a sandbox organization.
-- Identical FORBIDDEN for a real and a random organization / row id.
CREATE FUNCTION private.vdr_authorize(p_org UUID, p_roles public.org_member_role[])
RETURNS public.org_member_role
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_role public.org_member_role;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: Authentication required'
      USING ERRCODE = '42501';
  END IF;

  v_role := CASE WHEN p_org IS NULL THEN NULL ELSE private.current_user_org_role(p_org) END;
  IF v_role IS NULL OR NOT (v_role = ANY (p_roles)) THEN
    RAISE EXCEPTION 'FORBIDDEN: You do not have permission to perform this action'
      USING ERRCODE = '42501';
  END IF;

  PERFORM private.crm_assert_org_writable(p_org);
  RETURN v_role;
END;
$$;

REVOKE ALL ON FUNCTION private.vdr_authorize(UUID, public.org_member_role[])
  FROM PUBLIC, anon, authenticated, service_role;

-- Display-only filename: last path segment, control characters removed, trimmed, 200 chars.
CREATE FUNCTION private.vdr_sanitize_filename(p_name TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT btrim(left(
    btrim(regexp_replace(regexp_replace(COALESCE(p_name, ''), '^.*[/\\]', ''), '[[:cntrl:]]', '', 'g')),
    200
  ));
$$;

REVOKE ALL ON FUNCTION private.vdr_sanitize_filename(TEXT) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.vdr_raise_not_found()
RETURNS VOID
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
END;
$$;

REVOKE ALL ON FUNCTION private.vdr_raise_not_found() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.vdr_document_json(p public.vdr_documents)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', p.id,
    'organization_id', p.organization_id,
    'fund_id', p.fund_id,
    'folder_id', p.folder_id,
    'title', p.title,
    'internal_only', p.internal_only,
    'current_version_id', p.current_version_id,
    'archived_at', p.archived_at,
    'discarded_at', p.discarded_at,
    'row_version', p.row_version,
    'created_by', p.created_by,
    'created_at', p.created_at,
    'updated_at', p.updated_at
  );
$$;

REVOKE ALL ON FUNCTION private.vdr_document_json(public.vdr_documents) FROM PUBLIC, anon, authenticated, service_role;

-- RPC payloads omit storage_path (only the upload/authorize RPCs return it). NOTE: this is
-- payload hygiene, not secrecy: the internal team (owner/admin/deal_lead) can SELECT
-- vdr_document_versions.storage_path under RLS. A path is not a credential: no user role has a
-- SELECT/UPDATE/DELETE storage policy, so knowing it does not allow reading or signing the object.
CREATE FUNCTION private.vdr_version_json(p public.vdr_document_versions)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', p.id,
    'organization_id', p.organization_id,
    'document_id', p.document_id,
    'version_number', p.version_number,
    'original_filename', p.original_filename,
    'declared_size_bytes', p.declared_size_bytes,
    'status', p.status,
    'uploaded_by', p.uploaded_by,
    'upload_expires_at', p.upload_expires_at,
    'finalized_at', p.finalized_at,
    'size_bytes', p.size_bytes,
    'failure_reason', p.failure_reason,
    'created_at', p.created_at
  );
$$;

REVOKE ALL ON FUNCTION private.vdr_version_json(public.vdr_document_versions)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.vdr_folder_json(p public.vdr_folders)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', p.id,
    'organization_id', p.organization_id,
    'fund_id', p.fund_id,
    'name', p.name,
    'archived_at', p.archived_at,
    'row_version', p.row_version,
    'created_at', p.created_at,
    'updated_at', p.updated_at
  );
$$;

REVOKE ALL ON FUNCTION private.vdr_folder_json(public.vdr_folders) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.vdr_permission_json(p public.vdr_permissions)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', p.id,
    'organization_id', p.organization_id,
    'document_id', p.document_id,
    'lp_institution_id', p.lp_institution_id,
    'granted_by', p.granted_by,
    'granted_at', p.granted_at,
    'revoked_at', p.revoked_at,
    'revoke_reason', p.revoke_reason
  );
$$;

REVOKE ALL ON FUNCTION private.vdr_permission_json(public.vdr_permissions)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.vdr_link_json(p public.lp_portal_access)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', p.id,
    'organization_id', p.organization_id,
    'membership_id', p.membership_id,
    'user_id', p.user_id,
    'lp_institution_id', p.lp_institution_id,
    'granted_by', p.granted_by,
    'granted_at', p.granted_at,
    'revoked_at', p.revoked_at,
    'revoke_reason', p.revoke_reason
  );
$$;

REVOKE ALL ON FUNCTION private.vdr_link_json(public.lp_portal_access) FROM PUBLIC, anon, authenticated, service_role;

-- THE external-LP access predicate (single source of truth for the LP list and for
-- authorize_vdr_access). Returns the institution id when membership `p_membership`
-- may open `p_document` RIGHT NOW, else NULL. Every condition is re-evaluated live:
--   * an ACTIVE portal link for exactly this membership id, whose membership is still
--     active with role external_lp (a reinvite has a new id, so old links never match);
--   * that institution is not archived;
--   * an ACTIVE share grant for (document, institution);
--   * the document is not internal_only, not archived, not discarded;
--   * its fund is not archived;
--   * its current version exists, belongs to it and is `available`.
CREATE FUNCTION private.vdr_lp_document_institution(p_org UUID, p_membership UUID, p_document UUID)
RETURNS UUID
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT l.lp_institution_id
  FROM public.lp_portal_access l
  JOIN public.organization_members om
    ON om.id = l.membership_id
   AND om.organization_id = l.organization_id
   AND om.user_id = l.user_id
   AND om.status = 'active'
   AND om.role = 'external_lp'
  JOIN public.lp_institutions i
    ON i.organization_id = l.organization_id
   AND i.id = l.lp_institution_id
   AND i.archived_at IS NULL
  JOIN public.vdr_permissions p
    ON p.organization_id = l.organization_id
   AND p.lp_institution_id = l.lp_institution_id
   AND p.document_id = p_document
   AND p.revoked_at IS NULL
  JOIN public.vdr_documents d
    ON d.organization_id = l.organization_id
   AND d.id = p_document
   AND d.internal_only = false
   AND d.archived_at IS NULL
   AND d.discarded_at IS NULL
   AND d.current_version_id IS NOT NULL
  JOIN public.funds f
    ON f.organization_id = d.organization_id
   AND f.id = d.fund_id
   AND f.status <> 'archived'
  JOIN public.vdr_document_versions v
    ON v.organization_id = d.organization_id
   AND v.id = d.current_version_id
   AND v.document_id = d.id
   AND v.status = 'available'
  WHERE l.organization_id = p_org
    AND l.membership_id = p_membership
    AND l.revoked_at IS NULL
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION private.vdr_lp_document_institution(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 7. Storage: private bucket + the single user policy
-- -----------------------------------------------------------------------------
-- Upsert the bucket as PRIVATE. Ownership of storage.objects and its RLS setting are
-- NOT touched by this migration (Supabase manages them).
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('vdr-documents', 'vdr-documents', false, 26214400, ARRAY['application/pdf'])
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- TRUE only for the caller's OWN pending, unexpired, server-generated path, while the
-- caller is still an active owner/admin/deal_lead of a non-sandbox organization and
-- the document is still open. Replacements (version > 1) need owner/admin.
CREATE FUNCTION private.vdr_can_insert_object(p_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT (SELECT auth.uid()) IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.vdr_document_versions v
      JOIN public.vdr_documents d
        ON d.organization_id = v.organization_id
       AND d.id = v.document_id
       AND d.archived_at IS NULL
       AND d.discarded_at IS NULL
      JOIN public.organizations o
        ON o.id = v.organization_id
       AND NOT o.is_sandbox
      JOIN public.organization_members om
        ON om.organization_id = v.organization_id
       AND om.user_id = (SELECT auth.uid())
       AND om.status = 'active'
       AND om.role IN ('owner', 'admin', 'deal_lead')
      WHERE v.storage_path = p_name
        AND v.status = 'pending'
        AND v.upload_expires_at > now()
        AND v.uploaded_by = (SELECT auth.uid())
        AND (v.version_number = 1 OR om.role IN ('owner', 'admin'))
    );
$$;

REVOKE ALL ON FUNCTION private.vdr_can_insert_object(TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.vdr_can_insert_object(TEXT) TO authenticated;

-- The ONLY user policy on this bucket. Upload with `upsert: false` (plain INSERT). No
-- SELECT / UPDATE / DELETE policy exists for users: reads, lists, overwrites and
-- removals are impossible for every user role; the Edge Function signs and removes
-- with the service role after an authorize RPC succeeded.
CREATE POLICY "vdr_documents_insert_own_pending_upload"
  ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'vdr-documents'
    AND private.vdr_can_insert_object(name)
  );

-- -----------------------------------------------------------------------------
-- 8. Authenticated RPCs (SECURITY DEFINER, search_path '', authorize FIRST)
-- -----------------------------------------------------------------------------

-- 8.1 Portal links (owner/admin). Linking never matches by email: the caller names
-- the membership row explicitly.
CREATE FUNCTION public.grant_lp_portal_access(p_org UUID, p_membership_id UUID, p_lp_institution UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_inst_archived TIMESTAMPTZ;
  v_member public.organization_members;
  v_link public.lp_portal_access;
BEGIN
  PERFORM private.vdr_authorize(p_org, ARRAY['owner', 'admin']::public.org_member_role[]);

  IF p_membership_id IS NULL OR p_lp_institution IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Membership and institution are required' USING ERRCODE = '22023';
  END IF;

  -- Lock order: institution -> membership (both FOR SHARE: an archive or a role/status
  -- change of either waits for us, and its revocation trigger then sees our new link).
  SELECT i.archived_at INTO v_inst_archived
  FROM public.lp_institutions i
  WHERE i.id = p_lp_institution AND i.organization_id = p_org
  FOR SHARE;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;
  IF v_inst_archived IS NOT NULL THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Archived institutions cannot be linked' USING ERRCODE = '42501';
  END IF;

  SELECT om.* INTO v_member
  FROM public.organization_members om
  WHERE om.id = p_membership_id AND om.organization_id = p_org
  FOR SHARE;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;
  IF v_member.status <> 'active' OR v_member.role <> 'external_lp' THEN
    RAISE EXCEPTION 'INVALID_MEMBER: Only an active external LP member can be linked' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.lp_portal_access l
    WHERE l.organization_id = p_org AND l.user_id = v_member.user_id AND l.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'ALREADY_LINKED: This member is already linked to an institution' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.lp_portal_access (organization_id, membership_id, user_id, lp_institution_id)
  VALUES (p_org, v_member.id, v_member.user_id, p_lp_institution)
  RETURNING * INTO v_link;

  RETURN jsonb_build_object('link', private.vdr_link_json(v_link));
END;
$$;

CREATE FUNCTION public.revoke_lp_portal_access(p_org UUID, p_link_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.lp_portal_access;
BEGIN
  PERFORM private.vdr_authorize(p_org, ARRAY['owner', 'admin']::public.org_member_role[]);

  SELECT l.* INTO v_link
  FROM public.lp_portal_access l
  WHERE l.id = p_link_id AND l.organization_id = p_org
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;
  IF v_link.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'ALREADY_REVOKED: This access was already revoked' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.lp_portal_access
  SET revoked_at = now(), revoked_by = (SELECT auth.uid()), revoke_reason = 'manual'
  WHERE id = v_link.id AND organization_id = p_org
  RETURNING * INTO v_link;

  RETURN jsonb_build_object('link', private.vdr_link_json(v_link));
END;
$$;

-- 8.2 Folders (owner/admin)
CREATE FUNCTION public.create_vdr_folder(p_org UUID, p_fund UUID, p_name TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_fund_status public.fund_status;
  v_folder public.vdr_folders;
BEGIN
  PERFORM private.vdr_authorize(p_org, ARRAY['owner', 'admin']::public.org_member_role[]);

  IF p_fund IS NULL OR p_name IS NULL OR char_length(btrim(p_name)) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: A folder name of 1 to 120 characters is required' USING ERRCODE = '22023';
  END IF;

  SELECT f.status INTO v_fund_status
  FROM public.funds f
  WHERE f.id = p_fund AND f.organization_id = p_org
  FOR SHARE;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;
  IF v_fund_status = 'archived' THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Archived funds are read-only' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.vdr_folders (organization_id, fund_id, name)
  VALUES (p_org, p_fund, btrim(p_name))
  RETURNING * INTO v_folder;

  RETURN jsonb_build_object('folder', private.vdr_folder_json(v_folder));
END;
$$;

CREATE FUNCTION public.rename_vdr_folder(p_org UUID, p_folder UUID, p_name TEXT, p_expected_row_version INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_fund_id UUID;
  v_fund_status public.fund_status;
  v_folder public.vdr_folders;
BEGIN
  PERFORM private.vdr_authorize(p_org, ARRAY['owner', 'admin']::public.org_member_role[]);

  IF p_folder IS NULL OR p_expected_row_version IS NULL
     OR p_name IS NULL OR char_length(btrim(p_name)) NOT BETWEEN 1 AND 120
  THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: A folder name of 1 to 120 characters is required' USING ERRCODE = '22023';
  END IF;

  SELECT fo.fund_id INTO v_fund_id
  FROM public.vdr_folders fo
  WHERE fo.id = p_folder AND fo.organization_id = p_org;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  SELECT f.status INTO v_fund_status
  FROM public.funds f
  WHERE f.id = v_fund_id AND f.organization_id = p_org
  FOR SHARE;

  SELECT fo.* INTO v_folder
  FROM public.vdr_folders fo
  WHERE fo.id = p_folder AND fo.organization_id = p_org
  FOR UPDATE;

  IF v_fund_status = 'archived' OR v_folder.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Archived records are read-only' USING ERRCODE = '42501';
  END IF;
  IF v_folder.row_version <> p_expected_row_version THEN
    RAISE EXCEPTION 'STALE_WRITE: The folder was changed by someone else' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.vdr_folders
  SET name = btrim(p_name)
  WHERE id = v_folder.id AND organization_id = p_org
  RETURNING * INTO v_folder;

  RETURN jsonb_build_object('folder', private.vdr_folder_json(v_folder));
END;
$$;

CREATE FUNCTION public.archive_vdr_folder(p_org UUID, p_folder UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_folder public.vdr_folders;
BEGIN
  PERFORM private.vdr_authorize(p_org, ARRAY['owner', 'admin']::public.org_member_role[]);

  SELECT fo.* INTO v_folder
  FROM public.vdr_folders fo
  WHERE fo.id = p_folder AND fo.organization_id = p_org
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;
  IF v_folder.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: This folder is already archived' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.vdr_documents d
    WHERE d.organization_id = p_org
      AND d.fund_id = v_folder.fund_id
      AND d.folder_id = v_folder.id
      AND d.archived_at IS NULL
      AND d.discarded_at IS NULL
  ) THEN
    RAISE EXCEPTION 'FOLDER_NOT_EMPTY: Archive or move the documents in this folder first' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.vdr_folders
  SET archived_at = now()
  WHERE id = v_folder.id AND organization_id = p_org
  RETURNING * INTO v_folder;

  RETURN jsonb_build_object('folder', private.vdr_folder_json(v_folder));
END;
$$;

-- 8.3 Uploads
-- begin_vdr_upload: owner/admin/deal_lead. Creates a draft document (no current version,
-- invisible to LPs, unshareable) and its pending version 1. A deal_lead's document is
-- ALWAYS internal_only = true, whatever was requested.
CREATE FUNCTION public.begin_vdr_upload(
  p_org UUID,
  p_fund UUID,
  p_folder UUID,
  p_title TEXT,
  p_internal_only BOOLEAN,
  p_original_filename TEXT,
  p_declared_size_bytes BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_role public.org_member_role;
  v_fund_status public.fund_status;
  v_folder_archived TIMESTAMPTZ;
  v_filename TEXT;
  v_internal BOOLEAN;
  v_doc public.vdr_documents;
  v_ver public.vdr_document_versions;
  v_version_id UUID := gen_random_uuid();
BEGIN
  v_role := private.vdr_authorize(p_org, ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[]);

  v_filename := private.vdr_sanitize_filename(p_original_filename);
  IF p_fund IS NULL
     OR p_title IS NULL OR char_length(btrim(p_title)) NOT BETWEEN 1 AND 200
     OR char_length(v_filename) NOT BETWEEN 1 AND 200
     OR p_declared_size_bytes IS NULL OR p_declared_size_bytes NOT BETWEEN 1 AND 26214400
  THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Title, a PDF filename and a size up to 25 MB are required'
      USING ERRCODE = '22023';
  END IF;

  v_internal := CASE WHEN v_role = 'deal_lead' THEN true ELSE COALESCE(p_internal_only, true) END;

  SELECT f.status INTO v_fund_status
  FROM public.funds f
  WHERE f.id = p_fund AND f.organization_id = p_org
  FOR SHARE;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;
  IF v_fund_status = 'archived' THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Archived funds are read-only' USING ERRCODE = '42501';
  END IF;

  IF p_folder IS NOT NULL THEN
    SELECT fo.archived_at INTO v_folder_archived
    FROM public.vdr_folders fo
    WHERE fo.id = p_folder AND fo.organization_id = p_org AND fo.fund_id = p_fund
    FOR SHARE;
    IF NOT FOUND THEN
      PERFORM private.vdr_raise_not_found();
    END IF;
    IF v_folder_archived IS NOT NULL THEN
      RAISE EXCEPTION 'ARCHIVED_RECORD: Archived folders are read-only' USING ERRCODE = '42501';
    END IF;
  END IF;

  INSERT INTO public.vdr_documents (organization_id, fund_id, folder_id, title, internal_only)
  VALUES (p_org, p_fund, p_folder, btrim(p_title), v_internal)
  RETURNING * INTO v_doc;

  INSERT INTO public.vdr_document_versions (
    id, organization_id, document_id, version_number, storage_path,
    original_filename, declared_size_bytes
  ) VALUES (
    v_version_id, p_org, v_doc.id, 1,
    'org/' || p_org::text || '/doc/' || v_doc.id::text || '/v/' || v_version_id::text || '.pdf',
    v_filename, p_declared_size_bytes
  )
  RETURNING * INTO v_ver;

  RETURN jsonb_build_object(
    'document', private.vdr_document_json(v_doc),
    'version', private.vdr_version_json(v_ver),
    'upload', jsonb_build_object(
      'bucket', 'vdr-documents',
      'storage_path', v_ver.storage_path,
      'upload_expires_at', v_ver.upload_expires_at
    )
  );
END;
$$;

-- begin_vdr_replacement: owner/admin only. A new pending version of an open document;
-- the current version is untouched until this one is finalized.
CREATE FUNCTION public.begin_vdr_replacement(
  p_org UUID,
  p_document UUID,
  p_original_filename TEXT,
  p_declared_size_bytes BIGINT,
  p_expected_row_version INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_fund_id UUID;
  v_fund_status public.fund_status;
  v_filename TEXT;
  v_doc public.vdr_documents;
  v_ver public.vdr_document_versions;
  v_next INTEGER;
  v_version_id UUID := gen_random_uuid();
BEGIN
  PERFORM private.vdr_authorize(p_org, ARRAY['owner', 'admin']::public.org_member_role[]);

  v_filename := private.vdr_sanitize_filename(p_original_filename);
  IF p_document IS NULL OR p_expected_row_version IS NULL
     OR char_length(v_filename) NOT BETWEEN 1 AND 200
     OR p_declared_size_bytes IS NULL OR p_declared_size_bytes NOT BETWEEN 1 AND 26214400
  THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: A PDF filename and a size up to 25 MB are required'
      USING ERRCODE = '22023';
  END IF;

  SELECT d.fund_id INTO v_fund_id
  FROM public.vdr_documents d
  WHERE d.id = p_document AND d.organization_id = p_org;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  SELECT f.status INTO v_fund_status
  FROM public.funds f
  WHERE f.id = v_fund_id AND f.organization_id = p_org
  FOR SHARE;

  SELECT d.* INTO v_doc
  FROM public.vdr_documents d
  WHERE d.id = p_document AND d.organization_id = p_org
  FOR UPDATE;

  IF v_fund_status = 'archived' OR v_doc.archived_at IS NOT NULL OR v_doc.discarded_at IS NOT NULL THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Archived records are read-only' USING ERRCODE = '42501';
  END IF;
  IF v_doc.row_version <> p_expected_row_version THEN
    RAISE EXCEPTION 'STALE_WRITE: The document was changed by someone else' USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(max(v.version_number), 0) + 1 INTO v_next
  FROM public.vdr_document_versions v
  WHERE v.organization_id = p_org AND v.document_id = v_doc.id;

  -- Bump the document's row_version so a second replacement with the same expected
  -- version is rejected as STALE_WRITE.
  UPDATE public.vdr_documents
  SET updated_at = now()
  WHERE id = v_doc.id AND organization_id = p_org
  RETURNING * INTO v_doc;

  INSERT INTO public.vdr_document_versions (
    id, organization_id, document_id, version_number, storage_path,
    original_filename, declared_size_bytes
  ) VALUES (
    v_version_id, p_org, v_doc.id, v_next,
    'org/' || p_org::text || '/doc/' || v_doc.id::text || '/v/' || v_version_id::text || '.pdf',
    v_filename, p_declared_size_bytes
  )
  RETURNING * INTO v_ver;

  RETURN jsonb_build_object(
    'document', private.vdr_document_json(v_doc),
    'version', private.vdr_version_json(v_ver),
    'upload', jsonb_build_object(
      'bucket', 'vdr-documents',
      'storage_path', v_ver.storage_path,
      'upload_expires_at', v_ver.upload_expires_at
    )
  );
END;
$$;

-- finalize_vdr_upload: the uploader, or an owner/admin (a replacement always needs
-- owner/admin). Locks document THEN version (same order as the discard RPCs).
--
-- IMPORTANT: the Storage check below reads the object's metadata (`size`,
-- `mimetype`), i.e. the DECLARED Content-Type and byte size recorded by Storage. It does
-- NOT inspect the file contents: a non-PDF uploaded with Content-Type application/pdf
-- passes. Content inspection (magic bytes / AV scan) is out of scope for this cycle.
--
-- Verification failures do NOT raise: they persist `failed` + a reason and return
-- outcome = 'failed' (raising would roll the status change back). A failed FIRST upload
-- leaves the document with no current version (hidden from LPs, unshareable); a failed
-- replacement leaves the previous current version untouched.
CREATE FUNCTION public.finalize_vdr_upload(p_org UUID, p_version UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_role public.org_member_role;
  v_doc_id UUID;
  v_doc public.vdr_documents;
  v_ver public.vdr_document_versions;
  v_fund_status public.fund_status;
  v_meta JSONB;
  v_size BIGINT;
  v_mime TEXT;
  v_reason TEXT;
BEGIN
  v_role := private.vdr_authorize(p_org, ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[]);

  SELECT v.document_id INTO v_doc_id
  FROM public.vdr_document_versions v
  WHERE v.id = p_version AND v.organization_id = p_org;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  SELECT d.* INTO v_doc
  FROM public.vdr_documents d
  WHERE d.id = v_doc_id AND d.organization_id = p_org
  FOR UPDATE;
  SELECT v.* INTO v_ver
  FROM public.vdr_document_versions v
  WHERE v.id = p_version AND v.organization_id = p_org
  FOR UPDATE;

  IF (v_ver.uploaded_by IS DISTINCT FROM (SELECT auth.uid()) OR v_ver.version_number > 1)
     AND v_role NOT IN ('owner', 'admin')
  THEN
    RAISE EXCEPTION 'FORBIDDEN: Only the uploader or an owner/admin can finalize this upload'
      USING ERRCODE = '42501';
  END IF;

  SELECT f.status INTO v_fund_status
  FROM public.funds f
  WHERE f.id = v_doc.fund_id AND f.organization_id = p_org;
  IF v_fund_status = 'archived' OR v_doc.archived_at IS NOT NULL OR v_doc.discarded_at IS NOT NULL THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Archived records are read-only' USING ERRCODE = '42501';
  END IF;
  IF v_ver.status <> 'pending' THEN
    RAISE EXCEPTION 'INVALID_STATE: This upload is no longer pending' USING ERRCODE = 'P0001';
  END IF;

  IF now() >= v_ver.upload_expires_at THEN
    v_reason := 'expired';
  ELSE
    SELECT o.metadata INTO v_meta
    FROM storage.objects o
    WHERE o.bucket_id = 'vdr-documents' AND o.name = v_ver.storage_path;
    IF NOT FOUND THEN
      v_reason := 'object_missing';
    ELSE
      v_mime := v_meta ->> 'mimetype';
      IF COALESCE(v_meta ->> 'size', '') ~ '^[0-9]{1,15}$' THEN
        v_size := (v_meta ->> 'size')::bigint;
      END IF;
      IF v_size IS NULL THEN
        v_reason := 'invalid_metadata';
      ELSIF v_size <= 0 THEN
        v_reason := 'empty';
      ELSIF v_size > 26214400 THEN
        v_reason := 'too_large';
      ELSIF v_mime IS DISTINCT FROM 'application/pdf' THEN
        v_reason := 'wrong_mime';
      END IF;
    END IF;
  END IF;

  IF v_reason IS NULL THEN
    UPDATE public.vdr_document_versions
    SET status = 'available', size_bytes = v_size, mime = v_mime
    WHERE id = v_ver.id AND organization_id = p_org
    RETURNING * INTO v_ver;

    UPDATE public.vdr_documents
    SET current_version_id = v_ver.id
    WHERE id = v_doc.id AND organization_id = p_org
    RETURNING * INTO v_doc;
  ELSE
    UPDATE public.vdr_document_versions
    SET status = 'failed', failure_reason = v_reason
    WHERE id = v_ver.id AND organization_id = p_org
    RETURNING * INTO v_ver;
  END IF;

  RETURN jsonb_build_object(
    'outcome', CASE WHEN v_reason IS NULL THEN 'available' ELSE 'failed' END,
    'failure_reason', v_reason,
    'document', private.vdr_document_json(v_doc),
    'version', private.vdr_version_json(v_ver)
  );
END;
$$;

-- 8.4 Sharing (owner/admin)
CREATE FUNCTION public.share_vdr_document(p_org UUID, p_document UUID, p_lp_institution UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_fund_id UUID;
  v_fund_status public.fund_status;
  v_inst_archived TIMESTAMPTZ;
  v_doc public.vdr_documents;
  v_perm public.vdr_permissions;
BEGIN
  PERFORM private.vdr_authorize(p_org, ARRAY['owner', 'admin']::public.org_member_role[]);

  IF p_document IS NULL OR p_lp_institution IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Document and institution are required' USING ERRCODE = '22023';
  END IF;

  SELECT d.fund_id INTO v_fund_id
  FROM public.vdr_documents d
  WHERE d.id = p_document AND d.organization_id = p_org;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  -- Lock order: fund -> institution -> document.
  SELECT f.status INTO v_fund_status
  FROM public.funds f
  WHERE f.id = v_fund_id AND f.organization_id = p_org
  FOR SHARE;

  SELECT i.archived_at INTO v_inst_archived
  FROM public.lp_institutions i
  WHERE i.id = p_lp_institution AND i.organization_id = p_org
  FOR SHARE;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  SELECT d.* INTO v_doc
  FROM public.vdr_documents d
  WHERE d.id = p_document AND d.organization_id = p_org
  FOR UPDATE;

  IF v_fund_status = 'archived' OR v_inst_archived IS NOT NULL
     OR v_doc.archived_at IS NOT NULL OR v_doc.discarded_at IS NOT NULL
  THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Archived records cannot be shared' USING ERRCODE = '42501';
  END IF;
  IF v_doc.internal_only THEN
    RAISE EXCEPTION 'INTERNAL_ONLY: Internal-only documents cannot be shared' USING ERRCODE = 'P0001';
  END IF;
  IF v_doc.current_version_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.vdr_document_versions v
    WHERE v.organization_id = p_org AND v.id = v_doc.current_version_id
      AND v.document_id = v_doc.id AND v.status = 'available'
  ) THEN
    RAISE EXCEPTION 'NOT_PUBLISHED: Finish uploading this document before sharing it' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.vdr_permissions p
    WHERE p.organization_id = p_org AND p.document_id = v_doc.id
      AND p.lp_institution_id = p_lp_institution AND p.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'ALREADY_SHARED: This document is already shared with this institution' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.vdr_permissions (organization_id, document_id, lp_institution_id)
  VALUES (p_org, v_doc.id, p_lp_institution)
  RETURNING * INTO v_perm;

  RETURN jsonb_build_object('permission', private.vdr_permission_json(v_perm));
END;
$$;

CREATE FUNCTION public.revoke_vdr_permission(p_org UUID, p_permission UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_perm public.vdr_permissions;
BEGIN
  PERFORM private.vdr_authorize(p_org, ARRAY['owner', 'admin']::public.org_member_role[]);

  SELECT p.* INTO v_perm
  FROM public.vdr_permissions p
  WHERE p.id = p_permission AND p.organization_id = p_org
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;
  IF v_perm.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'ALREADY_REVOKED: This share was already revoked' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.vdr_permissions
  SET revoked_at = now(), revoked_by = (SELECT auth.uid()), revoke_reason = 'manual'
  WHERE id = v_perm.id AND organization_id = p_org
  RETURNING * INTO v_perm;

  RETURN jsonb_build_object('permission', private.vdr_permission_json(v_perm));
END;
$$;

-- set_vdr_document_internal_only (owner/admin). Setting TRUE revokes ALL active grants in
-- the same transaction (reason made_internal). Setting FALSE restores NOTHING.
CREATE FUNCTION public.set_vdr_document_internal_only(
  p_org UUID,
  p_document UUID,
  p_internal_only BOOLEAN,
  p_expected_row_version INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_fund_id UUID;
  v_fund_status public.fund_status;
  v_doc public.vdr_documents;
  v_revoked INTEGER := 0;
BEGIN
  PERFORM private.vdr_authorize(p_org, ARRAY['owner', 'admin']::public.org_member_role[]);

  IF p_document IS NULL OR p_internal_only IS NULL OR p_expected_row_version IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Document, visibility and version are required' USING ERRCODE = '22023';
  END IF;

  SELECT d.fund_id INTO v_fund_id
  FROM public.vdr_documents d
  WHERE d.id = p_document AND d.organization_id = p_org;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  SELECT f.status INTO v_fund_status
  FROM public.funds f
  WHERE f.id = v_fund_id AND f.organization_id = p_org
  FOR SHARE;

  SELECT d.* INTO v_doc
  FROM public.vdr_documents d
  WHERE d.id = p_document AND d.organization_id = p_org
  FOR UPDATE;

  IF v_fund_status = 'archived' OR v_doc.archived_at IS NOT NULL OR v_doc.discarded_at IS NOT NULL THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Archived records are read-only' USING ERRCODE = '42501';
  END IF;
  IF v_doc.row_version <> p_expected_row_version THEN
    RAISE EXCEPTION 'STALE_WRITE: The document was changed by someone else' USING ERRCODE = 'P0001';
  END IF;

  IF v_doc.internal_only IS DISTINCT FROM p_internal_only THEN
    UPDATE public.vdr_documents
    SET internal_only = p_internal_only
    WHERE id = v_doc.id AND organization_id = p_org
    RETURNING * INTO v_doc;

    IF p_internal_only THEN
      UPDATE public.vdr_permissions p
      SET revoked_at = now(), revoked_by = (SELECT auth.uid()), revoke_reason = 'made_internal'
      WHERE p.organization_id = p_org AND p.document_id = v_doc.id AND p.revoked_at IS NULL;
      GET DIAGNOSTICS v_revoked = ROW_COUNT;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'document', private.vdr_document_json(v_doc),
    'revoked_permission_count', v_revoked
  );
END;
$$;

-- archive_vdr_document (owner/admin): one-way; revokes every active grant.
CREATE FUNCTION public.archive_vdr_document(p_org UUID, p_document UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_doc public.vdr_documents;
  v_revoked INTEGER := 0;
BEGIN
  PERFORM private.vdr_authorize(p_org, ARRAY['owner', 'admin']::public.org_member_role[]);

  SELECT d.* INTO v_doc
  FROM public.vdr_documents d
  WHERE d.id = p_document AND d.organization_id = p_org
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;
  IF v_doc.archived_at IS NOT NULL OR v_doc.discarded_at IS NOT NULL THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: This document is already archived' USING ERRCODE = '42501';
  END IF;

  UPDATE public.vdr_permissions p
  SET revoked_at = now(), revoked_by = (SELECT auth.uid()), revoke_reason = 'document_archived'
  WHERE p.organization_id = p_org AND p.document_id = v_doc.id AND p.revoked_at IS NULL;
  GET DIAGNOSTICS v_revoked = ROW_COUNT;

  UPDATE public.vdr_documents
  SET archived_at = now()
  WHERE id = v_doc.id AND organization_id = p_org
  RETURNING * INTO v_doc;

  RETURN jsonb_build_object(
    'document', private.vdr_document_json(v_doc),
    'revoked_permission_count', v_revoked
  );
END;
$$;

-- 8.5 LP list: only documents passing the full live access check. Returns no folder
-- names and never internal documents. Anyone else (and sandbox orgs) gets an empty list.
CREATE FUNCTION public.list_lp_shared_vdr_documents(p_org UUID)
RETURNS TABLE (
  document_id UUID,
  title TEXT,
  fund_id UUID,
  fund_name TEXT,
  version_number INTEGER,
  size_bytes BIGINT,
  finalized_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_member UUID;
BEGIN
  IF (SELECT auth.uid()) IS NULL OR p_org IS NULL THEN
    RETURN;
  END IF;

  SELECT om.id INTO v_member
  FROM public.organization_members om
  WHERE om.organization_id = p_org
    AND om.user_id = (SELECT auth.uid())
    AND om.status = 'active'
    AND om.role = 'external_lp';
  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = p_org AND o.is_sandbox) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT d.id, d.title, f.id, f.name, v.version_number, v.size_bytes, v.finalized_at
  FROM public.lp_portal_access l
  JOIN public.vdr_permissions p
    ON p.organization_id = l.organization_id
   AND p.lp_institution_id = l.lp_institution_id
   AND p.revoked_at IS NULL
  JOIN public.vdr_documents d
    ON d.organization_id = p.organization_id
   AND d.id = p.document_id
  JOIN public.funds f
    ON f.organization_id = d.organization_id
   AND f.id = d.fund_id
  JOIN public.vdr_document_versions v
    ON v.organization_id = d.organization_id
   AND v.id = d.current_version_id
  WHERE l.organization_id = p_org
    AND l.membership_id = v_member
    AND l.revoked_at IS NULL
    -- The single source of truth for LP access (see the helper's comment).
    AND private.vdr_lp_document_institution(p_org, v_member, d.id) IS NOT NULL
  ORDER BY v.finalized_at DESC, d.id
  LIMIT 500;
END;
$$;

-- 8.6 authorize_vdr_access: the LIVE check, re-run on every call / retry. It never relies
-- on an earlier log row. On success it writes the `authorized` access-log row and
-- returns what the Edge Function needs to sign. TTL is a server constant (60 s); callers
-- never supply bucket, path, version or TTL. Every denial is the same NOT_FOUND.
CREATE FUNCTION public.authorize_vdr_access(p_org UUID, p_document UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c_ttl CONSTANT INTEGER := 60;
  v_uid UUID := (SELECT auth.uid());
  v_member_id UUID;
  v_role public.org_member_role;
  v_doc public.vdr_documents;
  v_ver public.vdr_document_versions;
  v_fund_status public.fund_status;
  v_inst_id UUID;
  v_inst_name TEXT;
  v_attempt UUID := gen_random_uuid();
  v_watermark JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: Authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_org IS NULL OR p_document IS NULL THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  SELECT om.id, om.role INTO v_member_id, v_role
  FROM public.organization_members om
  WHERE om.organization_id = p_org AND om.user_id = v_uid AND om.status = 'active';
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  PERFORM private.crm_assert_org_writable(p_org);

  SELECT d.* INTO v_doc
  FROM public.vdr_documents d
  WHERE d.id = p_document AND d.organization_id = p_org;
  IF NOT FOUND
     OR v_doc.archived_at IS NOT NULL
     OR v_doc.discarded_at IS NOT NULL
     OR v_doc.current_version_id IS NULL
  THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  SELECT f.status INTO v_fund_status
  FROM public.funds f
  WHERE f.id = v_doc.fund_id AND f.organization_id = p_org;
  IF NOT FOUND OR v_fund_status = 'archived' THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  SELECT v.* INTO v_ver
  FROM public.vdr_document_versions v
  WHERE v.id = v_doc.current_version_id
    AND v.organization_id = p_org
    AND v.document_id = v_doc.id
    AND v.status = 'available';
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  IF v_role IN ('owner', 'admin', 'deal_lead') THEN
    v_inst_id := NULL;
  ELSIF v_role = 'external_lp' THEN
    v_inst_id := private.vdr_lp_document_institution(p_org, v_member_id, v_doc.id);
    IF v_inst_id IS NULL THEN
      PERFORM private.vdr_raise_not_found();
    END IF;
    SELECT i.name INTO v_inst_name
    FROM public.lp_institutions i
    WHERE i.id = v_inst_id AND i.organization_id = p_org;
  ELSE
    PERFORM private.vdr_raise_not_found();
  END IF;

  -- Watermark metadata: ids, institution name and issue time. NEVER an email.
  v_watermark := jsonb_strip_nulls(jsonb_build_object(
    'attempt_id', v_attempt,
    'actor_user_id', v_uid,
    'lp_institution_id', v_inst_id,
    'lp_institution_name', v_inst_name,
    'document_id', v_doc.id,
    'version_id', v_ver.id,
    'issued_at', now()
  ));

  INSERT INTO public.vdr_access_logs (
    id, organization_id, attempt_id, event, actor_user_id, document_id, version_id,
    lp_institution_id, ttl_seconds, watermark
  ) VALUES (
    v_attempt, p_org, v_attempt, 'authorized', v_uid, v_doc.id, v_ver.id,
    v_inst_id, c_ttl, v_watermark
  );

  RETURN jsonb_build_object(
    'attempt_id', v_attempt,
    'organization_id', p_org,
    'document_id', v_doc.id,
    'version_id', v_ver.id,
    'bucket', 'vdr-documents',
    'storage_path', v_ver.storage_path,
    'ttl_seconds', c_ttl,
    'watermark', v_watermark
  );
END;
$$;

-- 8.7 authorize_vdr_discard: owner/admin any eligible version; deal_lead only their OWN.
-- Eligible = failed, or pending (expired or not); never available / discarding /
-- discarded; never the document's current version. Locks document THEN version.
-- A pending upload whose window is still open can only be discarded by its own uploader
-- (others wait for expiry). A `discarding` lease older than 2 minutes (crashed Edge
-- Function) may be re-authorized; a fresh one is refused.
CREATE FUNCTION public.authorize_vdr_discard(p_org UUID, p_version UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_role public.org_member_role;
  v_doc_id UUID;
  v_doc public.vdr_documents;
  v_ver public.vdr_document_versions;
BEGIN
  v_role := private.vdr_authorize(p_org, ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[]);

  SELECT v.document_id INTO v_doc_id
  FROM public.vdr_document_versions v
  WHERE v.id = p_version AND v.organization_id = p_org;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  SELECT d.* INTO v_doc
  FROM public.vdr_documents d
  WHERE d.id = v_doc_id AND d.organization_id = p_org
  FOR UPDATE;
  SELECT v.* INTO v_ver
  FROM public.vdr_document_versions v
  WHERE v.id = p_version AND v.organization_id = p_org
  FOR UPDATE;

  IF v_role = 'deal_lead' AND v_ver.uploaded_by IS DISTINCT FROM (SELECT auth.uid()) THEN
    RAISE EXCEPTION 'FORBIDDEN: Deal leads can only discard their own uploads' USING ERRCODE = '42501';
  END IF;
  IF v_ver.id IS NOT DISTINCT FROM v_doc.current_version_id THEN
    RAISE EXCEPTION 'INVALID_STATE: Only a pending or failed upload can be discarded' USING ERRCODE = 'P0001';
  END IF;

  IF v_ver.status = 'discarding' THEN
    -- Stale lease: a previous discard was authorized but never finalized (e.g. the Edge
    -- Function crashed). After 2 minutes the same caller rules allow a retry. The row is NOT
    -- updated (discarding -> discarding is not a valid transition); a fresh lease is refused.
    IF v_ver.updated_at >= now() - interval '2 minutes' THEN
      RAISE EXCEPTION 'INVALID_STATE: This upload is already being discarded' USING ERRCODE = 'P0001';
    END IF;
  ELSIF v_ver.status NOT IN ('pending', 'failed') THEN
    RAISE EXCEPTION 'INVALID_STATE: Only a pending or failed upload can be discarded' USING ERRCODE = 'P0001';
  ELSE
    -- A LIVE upload (pending, window still open) may only be cancelled by its own uploader;
    -- anyone else must wait for it to expire, so a discard never races someone's in-flight PUT.
    IF v_ver.status = 'pending'
       AND v_ver.upload_expires_at > now()
       AND v_ver.uploaded_by IS DISTINCT FROM (SELECT auth.uid())
    THEN
      RAISE EXCEPTION 'INVALID_STATE: Another member''s upload is still in progress' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.vdr_document_versions
    SET status = 'discarding'
    WHERE id = v_ver.id AND organization_id = p_org
    RETURNING * INTO v_ver;
  END IF;

  RETURN jsonb_build_object(
    'version_id', v_ver.id,
    'document_id', v_ver.document_id,
    'organization_id', p_org,
    'bucket', 'vdr-documents',
    'storage_path', v_ver.storage_path
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 9. service_role-only RPCs (called by the `vdr-access` Edge Function AFTER the
--    user-JWT authorize RPC succeeded). They work with auth.uid() = NULL and validate
--    every input against stored rows.
-- -----------------------------------------------------------------------------

-- record_vdr_sign_result: exactly ONE terminal row per attempt. A second call (any
-- outcome) fails with ALREADY_RECORDED and never creates a second terminal row.
-- Attempts older than 5 minutes are rejected.
CREATE FUNCTION public.record_vdr_sign_result(p_attempt_id UUID, p_outcome TEXT, p_error_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_auth public.vdr_access_logs;
  v_row public.vdr_access_logs;
BEGIN
  IF p_attempt_id IS NULL OR p_outcome IS NULL OR p_outcome NOT IN ('signed', 'sign_failed') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Outcome must be signed or sign_failed' USING ERRCODE = '22023';
  END IF;
  IF p_outcome = 'sign_failed' AND (p_error_code IS NULL OR p_error_code !~ '^[a-z0-9_]{1,64}$') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: A short error code is required' USING ERRCODE = '22023';
  END IF;
  IF p_outcome = 'signed' AND p_error_code IS NOT NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: A signed outcome carries no error code' USING ERRCODE = '22023';
  END IF;

  SELECT l.* INTO v_auth
  FROM public.vdr_access_logs l
  WHERE l.id = p_attempt_id AND l.attempt_id = p_attempt_id AND l.event = 'authorized'
  FOR SHARE;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;
  IF v_auth.created_at < now() - interval '5 minutes' THEN
    RAISE EXCEPTION 'ATTEMPT_EXPIRED: This access attempt is too old to record' USING ERRCODE = 'P0001';
  END IF;

  BEGIN
    INSERT INTO public.vdr_access_logs (
      organization_id, attempt_id, event, actor_user_id, document_id, version_id,
      lp_institution_id, ttl_seconds, expires_at, error_code, watermark
    ) VALUES (
      v_auth.organization_id, v_auth.id, p_outcome, v_auth.actor_user_id, v_auth.document_id,
      v_auth.version_id, v_auth.lp_institution_id, v_auth.ttl_seconds,
      CASE WHEN p_outcome = 'signed' THEN now() + make_interval(secs => v_auth.ttl_seconds) END,
      CASE WHEN p_outcome = 'sign_failed' THEN p_error_code END,
      v_auth.watermark
    )
    RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'ALREADY_RECORDED: This access attempt already has an outcome' USING ERRCODE = 'P0001';
  END;

  RETURN jsonb_build_object(
    'log_id', v_row.id,
    'attempt_id', v_row.attempt_id,
    'event', v_row.event,
    'expires_at', v_row.expires_at
  );
END;
$$;

-- finalize_vdr_discard: only from `discarding`. success -> discarded (and a draft that
-- never had a current version and has no other non-discarded version is marked
-- discarded); failure -> back to failed (retryable). If the object is present at the path
-- on a reported success (an in-flight upload landed after removal), the version goes to
-- failed with reason object_reappeared instead, so the discard can be retried.
CREATE FUNCTION public.finalize_vdr_discard(p_version UUID, p_success BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_doc_id UUID;
  v_org UUID;
  v_doc public.vdr_documents;
  v_ver public.vdr_document_versions;
  v_doc_discarded BOOLEAN := false;
BEGIN
  IF p_version IS NULL OR p_success IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Version and outcome are required' USING ERRCODE = '22023';
  END IF;

  SELECT v.document_id, v.organization_id INTO v_doc_id, v_org
  FROM public.vdr_document_versions v
  WHERE v.id = p_version;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  SELECT d.* INTO v_doc
  FROM public.vdr_documents d
  WHERE d.id = v_doc_id AND d.organization_id = v_org
  FOR UPDATE;
  SELECT v.* INTO v_ver
  FROM public.vdr_document_versions v
  WHERE v.id = p_version AND v.organization_id = v_org
  FOR UPDATE;

  IF v_ver.status <> 'discarding' THEN
    RAISE EXCEPTION 'INVALID_STATE: This version is not being discarded' USING ERRCODE = 'P0001';
  END IF;

  IF p_success AND EXISTS (
    SELECT 1 FROM storage.objects o
    WHERE o.bucket_id = 'vdr-documents' AND o.name = v_ver.storage_path
  ) THEN
    -- The remove reported success but an object is (again) at the path: an upload that was
    -- in flight landed after the removal. Keep the version retryable instead of `discarded`.
    UPDATE public.vdr_document_versions
    SET status = 'failed', failure_reason = 'object_reappeared'
    WHERE id = v_ver.id AND organization_id = v_org
    RETURNING * INTO v_ver;
  ELSIF p_success THEN
    UPDATE public.vdr_document_versions
    SET status = 'discarded'
    WHERE id = v_ver.id AND organization_id = v_org
    RETURNING * INTO v_ver;

    IF v_doc.current_version_id IS NULL
       AND v_doc.discarded_at IS NULL
       AND v_doc.archived_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.vdr_document_versions o
         WHERE o.organization_id = v_org AND o.document_id = v_doc.id AND o.status <> 'discarded'
       )
    THEN
      UPDATE public.vdr_documents
      SET discarded_at = now()
      WHERE id = v_doc.id AND organization_id = v_org;
      v_doc_discarded := true;
    END IF;
  ELSE
    UPDATE public.vdr_document_versions
    SET status = 'failed', failure_reason = 'storage_remove_failed'
    WHERE id = v_ver.id AND organization_id = v_org
    RETURNING * INTO v_ver;
  END IF;

  RETURN jsonb_build_object(
    'version_id', v_ver.id,
    'status', v_ver.status,
    'document_discarded', v_doc_discarded
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 10. RPC privileges (explicit REVOKE defeats Supabase default privileges)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.grant_lp_portal_access(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.revoke_lp_portal_access(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_vdr_folder(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.rename_vdr_folder(UUID, UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.archive_vdr_folder(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.begin_vdr_upload(UUID, UUID, UUID, TEXT, BOOLEAN, TEXT, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.begin_vdr_replacement(UUID, UUID, TEXT, BIGINT, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.finalize_vdr_upload(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.share_vdr_document(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.revoke_vdr_permission(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_vdr_document_internal_only(UUID, UUID, BOOLEAN, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.archive_vdr_document(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.list_lp_shared_vdr_documents(UUID) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.authorize_vdr_access(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.authorize_vdr_discard(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.record_vdr_sign_result(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.finalize_vdr_discard(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.grant_lp_portal_access(UUID, UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_lp_portal_access(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_vdr_folder(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rename_vdr_folder(UUID, UUID, TEXT, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.archive_vdr_folder(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.begin_vdr_upload(UUID, UUID, UUID, TEXT, BOOLEAN, TEXT, BIGINT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.begin_vdr_replacement(UUID, UUID, TEXT, BIGINT, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_vdr_upload(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.share_vdr_document(UUID, UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_vdr_permission(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_vdr_document_internal_only(UUID, UUID, BOOLEAN, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.archive_vdr_document(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_lp_shared_vdr_documents(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.authorize_vdr_access(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.authorize_vdr_discard(UUID, UUID) TO authenticated;

-- service_role: EXECUTE on exactly these two functions; no table privileges (the definer
-- owner does the table work).
GRANT EXECUTE ON FUNCTION public.record_vdr_sign_result(UUID, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.finalize_vdr_discard(UUID, BOOLEAN) TO service_role;
