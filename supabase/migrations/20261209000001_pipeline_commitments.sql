-- =============================================================================
-- Closebook — Cycle 4 Migration: Capital Formation Pipeline & Commitments
-- =============================================================================
-- Tables: `deals`, `deal_commitments` (append-only closed-money ledger),
--         `deal_stage_events` (append-only history). All tenant-scoped, RLS on.
--
-- Authority layers (every layer is required; none replaces another):
--   1. Grants: `authenticated` has SELECT ONLY. There is no INSERT/UPDATE/DELETE
--      grant and no write policy: every write goes through the SECURITY DEFINER
--      RPCs in section 7. `anon` and `service_role` hold NO privileges at all.
--   2. RLS: reads for active owner/admin/deal_lead only.
--   3. RPCs: authorize FIRST (uid -> active membership role -> role allowed ->
--      sandbox lock) and only then look rows up, always by organization_id AND id.
--   4. Guard triggers (defense in depth): identity/tenant freeze, server-set
--      actor/timestamps/version, append-only ledger, archived-parent lock,
--      hard-cap invariant re-check, audit mirror of every event, and a commitments
--      INSERT gate: rows may only be created by private.pipeline_apply_close (the
--      shared close core used by record_deal_close and the seed-only
--      private.seed_record_deal_close), for every session including trusted ones.
--
-- Money model: amounts have NO currency column. They are denominated in the
-- parent fund's currency. `deals.open_amount_cents` is the not-yet-closed
-- indication (soft_circle / hard_circle); `deal_commitments.amount_cents` is
-- closed money. Closing MOVES money from open to the ledger in one transaction,
-- so soft + hard + closed buckets are disjoint by construction.
--
-- CONCURRENCY DESIGN
--   Lock order is ALWAYS: fund row -> institution row -> deal row.
--   * record_deal_close / void_deal_commitment / release_deal_open_amount take the
--     FUND row FOR NO KEY UPDATE, so every close/void/release on one fund
--     serialises. hard_cap / status are read from THAT locked read.
--   * create_deal / move_deal_stage take the fund row FOR SHARE (they run in
--     parallel with each other but conflict with closes and with fund edits) and
--     the LP row FOR SHARE (conflicts with an LP archive/edit).
--   * `trg_20_hard_cap` on deal_commitments re-takes the fund lock FOR NO KEY
--     UPDATE (never upgrading a weaker lock) and re-sums live closed money, so the
--     hard-cap invariant holds even if an RPC has a bug.
--   * `trg_25_pipeline_guard` on funds / lp_institutions runs inside the UPDATE
--     that already holds the row lock, so a concurrent close either finishes first
--     (and is counted) or waits and then sees the new cap / status.
--   PGlite is single-connection: none of the above is provable there.
--
-- Foreign keys to parents use ON DELETE NO ACTION: a direct delete of a fund / LP /
-- deal that still has children is rejected, while an organization cascade (which
-- removes every child via its own organization_id FK) still succeeds. This was
-- verified on PostgreSQL 17 (PGlite): the NO ACTION checks run after the whole
-- cascade statement, so no DEFERRABLE clause is needed.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Domain Enum
-- -----------------------------------------------------------------------------
CREATE TYPE public.deal_stage AS ENUM (
  'prospect',
  'engaged',
  'soft_circle',
  'hard_circle',
  'closed',
  'declined'
);

-- -----------------------------------------------------------------------------
-- 2. Tables & Indexes
-- -----------------------------------------------------------------------------
-- Actor columns intentionally have NO FK to `auth.users` (historical ids).

CREATE TABLE public.deals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  fund_id UUID NOT NULL,
  lp_institution_id UUID NOT NULL,
  stage public.deal_stage NOT NULL DEFAULT 'prospect',
  open_amount_cents BIGINT,
  row_version INTEGER NOT NULL DEFAULT 1,
  created_by UUID,
  updated_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT deals_org_id_unique UNIQUE (organization_id, id),
  CONSTRAINT deals_org_id_fund_unique UNIQUE (organization_id, id, fund_id),
  -- ONE deal per organization + fund + LP institution.
  CONSTRAINT deals_org_fund_lp_unique UNIQUE (organization_id, fund_id, lp_institution_id),
  CONSTRAINT deals_fund_fk FOREIGN KEY (organization_id, fund_id)
    REFERENCES public.funds (organization_id, id)
    ON DELETE NO ACTION,
  CONSTRAINT deals_lp_institution_fk FOREIGN KEY (organization_id, lp_institution_id)
    REFERENCES public.lp_institutions (organization_id, id)
    ON DELETE NO ACTION,
  -- soft/hard circle <=> an open amount in range; every other stage has none.
  -- IS NOT NULL is explicit: a NULL amount must not slip through three-valued logic.
  CONSTRAINT deals_stage_amount_chk CHECK (
    (
      stage IN ('soft_circle', 'hard_circle')
      AND open_amount_cents IS NOT NULL
      AND open_amount_cents BETWEEN 1 AND 9007199254740991
    )
    OR (
      stage NOT IN ('soft_circle', 'hard_circle')
      AND open_amount_cents IS NULL
    )
  )
);

-- `deals_org_fund_lp_unique` leads with (organization_id, fund_id): it backs the fund FK.
CREATE INDEX idx_deals_org_lp ON public.deals (organization_id, lp_institution_id);
CREATE INDEX idx_deals_org_fund_stage ON public.deals (organization_id, fund_id, stage);
-- Fund close / archive and LP archive guards look for "any open amount".
CREATE INDEX idx_deals_org_fund_open ON public.deals (organization_id, fund_id)
  WHERE open_amount_cents IS NOT NULL;

CREATE TABLE public.deal_commitments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  deal_id UUID NOT NULL,
  fund_id UUID NOT NULL,
  amount_cents BIGINT NOT NULL,
  close_number SMALLINT NOT NULL,
  closed_on DATE NOT NULL,
  client_request_id UUID NOT NULL,
  voided_at TIMESTAMPTZ,
  voided_by UUID,
  void_reason TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT deal_commitments_org_id_unique UNIQUE (organization_id, id),
  -- Target of the stage-event FK: an event may only reference a commitment of ITS OWN deal.
  CONSTRAINT deal_commitments_org_deal_id_unique UNIQUE (organization_id, deal_id, id),
  CONSTRAINT deal_commitments_deal_fk FOREIGN KEY (organization_id, deal_id, fund_id)
    REFERENCES public.deals (organization_id, id, fund_id)
    ON DELETE NO ACTION,
  CONSTRAINT deal_commitments_amount_chk CHECK (
    amount_cents > 0 AND amount_cents <= 9007199254740991
  ),
  CONSTRAINT deal_commitments_close_number_chk CHECK (close_number BETWEEN 1 AND 20),
  CONSTRAINT deal_commitments_closed_on_chk CHECK (
    closed_on BETWEEN DATE '1990-01-01' AND DATE '2100-12-31'
  ),
  -- Void columns are all NULL or all set, with a real reason.
  CONSTRAINT deal_commitments_void_chk CHECK (
    (voided_at IS NULL AND voided_by IS NULL AND void_reason IS NULL)
    OR (
      voided_at IS NOT NULL
      AND voided_by IS NOT NULL
      AND void_reason IS NOT NULL
      AND char_length(btrim(void_reason)) BETWEEN 3 AND 300
    )
  ),
  CONSTRAINT uq_deal_commitments_request UNIQUE (organization_id, deal_id, client_request_id)
);

CREATE UNIQUE INDEX uq_deal_commitments_live_close
  ON public.deal_commitments (organization_id, deal_id, close_number)
  WHERE voided_at IS NULL;
CREATE INDEX idx_deal_commitments_org_fund_close
  ON public.deal_commitments (organization_id, fund_id, close_number)
  INCLUDE (amount_cents)
  WHERE voided_at IS NULL;
-- Backs the composite FK to deals (the unique indexes above do not lead with fund_id).
CREATE INDEX idx_deal_commitments_org_deal_fund
  ON public.deal_commitments (organization_id, deal_id, fund_id);

CREATE TABLE public.deal_stage_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  deal_id UUID NOT NULL,
  event_type TEXT NOT NULL,
  from_stage public.deal_stage,
  to_stage public.deal_stage,
  from_open_cents BIGINT,
  to_open_cents BIGINT,
  commitment_id UUID,
  actor_user_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT deal_stage_events_deal_fk FOREIGN KEY (organization_id, deal_id)
    REFERENCES public.deals (organization_id, id)
    ON DELETE NO ACTION,
  -- The referenced commitment must belong to the SAME organization AND the SAME deal.
  -- MATCH SIMPLE (the default, chosen deliberately): the check is skipped whenever ANY
  -- referencing column is NULL. organization_id and deal_id are NOT NULL, so the only
  -- column that can switch the check off is commitment_id: events that carry no
  -- commitment (created / stage_changed / amount_changed / released) have
  -- commitment_id = NULL with a non-null deal_id and still pass, while every non-null
  -- commitment_id is fully verified. Do NOT change this to MATCH FULL.
  CONSTRAINT deal_stage_events_commitment_fk FOREIGN KEY (organization_id, deal_id, commitment_id)
    REFERENCES public.deal_commitments (organization_id, deal_id, id)
    MATCH SIMPLE
    ON DELETE NO ACTION,
  CONSTRAINT deal_stage_events_type_chk CHECK (
    event_type IN (
      'created', 'stage_changed', 'amount_changed',
      'close_recorded', 'commitment_voided', 'released'
    )
  )
);

CREATE INDEX idx_deal_stage_events_org_deal_created
  ON public.deal_stage_events (organization_id, deal_id, created_at DESC);
CREATE INDEX idx_deal_stage_events_org_commitment
  ON public.deal_stage_events (organization_id, deal_id, commitment_id)
  WHERE commitment_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 3. Row-Level Security & Grants (SELECT only: all writes are RPC-only)
-- -----------------------------------------------------------------------------
ALTER TABLE public.deals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deal_commitments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deal_stage_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.deals, public.deal_commitments, public.deal_stage_events
  FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON public.deals, public.deal_commitments, public.deal_stage_events TO authenticated;

CREATE POLICY "deals_select_internal_team" ON public.deals
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[])
    )
  );

CREATE POLICY "deal_commitments_select_internal_team" ON public.deal_commitments
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[])
    )
  );

CREATE POLICY "deal_stage_events_select_internal_team" ON public.deal_stage_events
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[])
    )
  );

-- -----------------------------------------------------------------------------
-- 4. Guard Triggers on the pipeline tables
-- -----------------------------------------------------------------------------
-- Domain errors use SQLSTATE P0001 with a STABLE message prefix; authorization,
-- sandbox, archived and immutability errors use 42501. The TypeScript layer maps
-- by prefix and never forwards raw database text.

CREATE FUNCTION private.trg_deals_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_trusted BOOLEAN;
  v_fund_status public.fund_status;
  v_lp_archived_at TIMESTAMPTZ;
BEGIN
  v_trusted := private.is_trusted_seed_session();

  IF TG_OP = 'DELETE' THEN
    -- Only the organization cascade may remove deals.
    IF NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = OLD.organization_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'IMMUTABLE_ROW: Deals cannot be deleted'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NOT v_trusted THEN
      NEW.created_by := (SELECT auth.uid());
      NEW.updated_by := (SELECT auth.uid());
      NEW.created_at := now();
      NEW.updated_at := now();
      NEW.row_version := 1;
      -- A deal is always born as a prospect with no amount.
      NEW.stage := 'prospect';
      NEW.open_amount_cents := NULL;
      PERFORM private.crm_assert_org_writable(NEW.organization_id);
    END IF;
  ELSE
    IF NOT v_trusted THEN
      PERFORM private.crm_assert_org_writable(OLD.organization_id);
      -- Defense in depth for move_deal_stage: leaving `closed` (a reopen, or the
      -- void restoring hard_circle) is owner/admin only for every non-trusted session.
      IF OLD.stage = 'closed' AND NEW.stage IS DISTINCT FROM OLD.stage
         AND COALESCE(private.current_user_org_role(OLD.organization_id)::text, '') NOT IN ('owner', 'admin')
      THEN
        RAISE EXCEPTION 'FORBIDDEN: Only an owner or admin may reopen a closed deal'
          USING ERRCODE = '42501';
      END IF;
    END IF;

    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
       OR NEW.fund_id IS DISTINCT FROM OLD.fund_id
       OR NEW.lp_institution_id IS DISTINCT FROM OLD.lp_institution_id
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_COLUMN: deal identity, tenant, fund, institution and creation fields cannot be modified'
        USING ERRCODE = '42501';
    END IF;

    -- Live (non-voided) commitments pin the deal to hard_circle / closed.
    IF NEW.stage IS DISTINCT FROM OLD.stage
       AND NEW.stage NOT IN ('hard_circle', 'closed')
       AND EXISTS (
         SELECT 1 FROM public.deal_commitments c
         WHERE c.organization_id = OLD.organization_id
           AND c.deal_id = OLD.id
           AND c.voided_at IS NULL
       )
    THEN
      RAISE EXCEPTION 'INVALID_TRANSITION: A deal with recorded closes cannot move to this stage'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Lock order: fund -> institution (-> this deal row, already locked by the statement).
  SELECT f.status INTO v_fund_status
  FROM public.funds f
  WHERE f.id = NEW.fund_id AND f.organization_id = NEW.organization_id
  FOR SHARE;
  IF FOUND AND v_fund_status = 'archived' THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Deals under an archived fund are read-only'
      USING ERRCODE = '42501';
  END IF;

  SELECT i.archived_at INTO v_lp_archived_at
  FROM public.lp_institutions i
  WHERE i.id = NEW.lp_institution_id AND i.organization_id = NEW.organization_id
  FOR SHARE;
  IF FOUND AND v_lp_archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Deals of an archived institution are read-only'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    NEW.updated_at := now();
    NEW.updated_by := (SELECT auth.uid());
    NEW.row_version := OLD.row_version + 1;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_deals_guard() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.trg_deal_commitments_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_trusted BOOLEAN;
  v_fund_status public.fund_status;
  v_lp_id UUID;
  v_lp_archived_at TIMESTAMPTZ;
BEGIN
  v_trusted := private.is_trusted_seed_session();

  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = OLD.organization_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'IMMUTABLE_ROW: Commitment history cannot be deleted'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- A commitment row may ONLY be created by private.pipeline_apply_close, which moves
    -- the money out of the deal's open amount in the same transaction. The core sets a
    -- transaction-local flag around its INSERT and clears it right after. This applies to
    -- EVERY session, including a trusted seed session: a direct INSERT would book closed
    -- money without reducing the open amount. SUPPORTED SEED RULE: seeds create closes
    -- only through private.seed_record_deal_close(...), never with INSERT.
    -- (A superuser can still set the flag by hand; tests do that on purpose to reach the
    -- hard-cap trigger. The flag guards against mistakes, not against a hostile superuser.)
    IF COALESCE(current_setting('closebook.pipeline_close_core', true), '') <> 'on' THEN
      RAISE EXCEPTION 'IMMUTABLE_ROW: Commitments are created only by the close routine'
        USING ERRCODE = '42501';
    END IF;
    IF NOT v_trusted THEN
      NEW.created_by := (SELECT auth.uid());
      NEW.created_at := now();
      NEW.updated_at := now();
      NEW.voided_at := NULL;
      NEW.voided_by := NULL;
      NEW.void_reason := NULL;
      PERFORM private.crm_assert_org_writable(NEW.organization_id);
    END IF;
  ELSE
    IF NOT v_trusted THEN
      PERFORM private.crm_assert_org_writable(OLD.organization_id);
    END IF;

    -- Append-only: the single permitted update is the one-way void.
    IF OLD.voided_at IS NOT NULL
       OR NEW.voided_at IS NULL
       OR NEW.id IS DISTINCT FROM OLD.id
       OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
       OR NEW.deal_id IS DISTINCT FROM OLD.deal_id
       OR NEW.fund_id IS DISTINCT FROM OLD.fund_id
       OR NEW.amount_cents IS DISTINCT FROM OLD.amount_cents
       OR NEW.close_number IS DISTINCT FROM OLD.close_number
       OR NEW.closed_on IS DISTINCT FROM OLD.closed_on
       OR NEW.client_request_id IS DISTINCT FROM OLD.client_request_id
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_ROW: Commitments are append-only; only a one-way void is permitted'
        USING ERRCODE = '42501';
    END IF;

    IF NOT v_trusted THEN
      NEW.voided_at := now();
      NEW.voided_by := (SELECT auth.uid());
    END IF;
    NEW.updated_at := now();
  END IF;

  -- Lock order: fund (NO KEY UPDATE, never upgraded later) -> institution.
  SELECT f.status INTO v_fund_status
  FROM public.funds f
  WHERE f.id = NEW.fund_id AND f.organization_id = NEW.organization_id
  FOR NO KEY UPDATE;
  IF FOUND AND v_fund_status = 'archived' THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Commitments under an archived fund are read-only'
      USING ERRCODE = '42501';
  END IF;

  SELECT d.lp_institution_id INTO v_lp_id
  FROM public.deals d
  WHERE d.id = NEW.deal_id AND d.organization_id = NEW.organization_id;
  IF FOUND THEN
    SELECT i.archived_at INTO v_lp_archived_at
    FROM public.lp_institutions i
    WHERE i.id = v_lp_id AND i.organization_id = NEW.organization_id
    FOR SHARE;
    IF FOUND AND v_lp_archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'ARCHIVED_RECORD: Commitments of an archived institution are read-only'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_deal_commitments_guard() FROM PUBLIC, anon, authenticated, service_role;

-- Hard-cap invariant, enforced for EVERY session (including a trusted one) and
-- independent of the RPC pre-check. SUM(bigint) is numeric in PostgreSQL, so the
-- running total cannot overflow silently.
CREATE FUNCTION private.trg_deal_commitments_hard_cap()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_hard_cap BIGINT;
  v_live_total NUMERIC;
BEGIN
  -- Always lock, even when the cap is NULL: a concurrent cap edit must serialise with us.
  SELECT f.hard_cap_cents INTO v_hard_cap
  FROM public.funds f
  WHERE f.id = NEW.fund_id AND f.organization_id = NEW.organization_id
  FOR NO KEY UPDATE;

  IF NOT FOUND OR v_hard_cap IS NULL OR NEW.voided_at IS NOT NULL THEN
    RETURN NEW; -- a missing fund is rejected by the composite FK
  END IF;

  SELECT COALESCE(SUM(c.amount_cents), 0) INTO v_live_total
  FROM public.deal_commitments c
  WHERE c.organization_id = NEW.organization_id
    AND c.fund_id = NEW.fund_id
    AND c.voided_at IS NULL;

  IF v_live_total + NEW.amount_cents > v_hard_cap THEN
    RAISE EXCEPTION 'HARD_CAP_EXCEEDED: This close would exceed the fund hard cap'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_deal_commitments_hard_cap() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.trg_deal_stage_events_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: Stage events are append-only'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = OLD.organization_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'IMMUTABLE_ROW: Stage events cannot be deleted'
      USING ERRCODE = '42501';
  END IF;

  IF NOT private.is_trusted_seed_session() THEN
    NEW.actor_user_id := (SELECT auth.uid());
    NEW.created_at := now();
    NEW.updated_at := now();
    PERFORM private.crm_assert_org_writable(NEW.organization_id);
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_deal_stage_events_guard() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_10_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.deals
  FOR EACH ROW EXECUTE FUNCTION private.trg_deals_guard();

CREATE TRIGGER trg_10_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.deal_commitments
  FOR EACH ROW EXECUTE FUNCTION private.trg_deal_commitments_guard();

CREATE TRIGGER trg_20_hard_cap
  BEFORE INSERT ON public.deal_commitments
  FOR EACH ROW EXECUTE FUNCTION private.trg_deal_commitments_hard_cap();

CREATE TRIGGER trg_10_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.deal_stage_events
  FOR EACH ROW EXECUTE FUNCTION private.trg_deal_stage_events_guard();

-- -----------------------------------------------------------------------------
-- 5. Audit mirror: every event row writes exactly one audit_logs row
-- -----------------------------------------------------------------------------
-- Metadata holds ONLY ids and stage names: never amounts, institution or fund names.
CREATE FUNCTION private.trg_deal_stage_events_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_fund_id UUID;
  v_action TEXT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = NEW.organization_id) THEN
    RETURN NULL;
  END IF;

  SELECT d.fund_id INTO v_fund_id
  FROM public.deals d
  WHERE d.id = NEW.deal_id AND d.organization_id = NEW.organization_id;

  v_action := CASE NEW.event_type
    WHEN 'created' THEN 'deal.created'
    WHEN 'stage_changed' THEN 'deal.stage_changed'
    WHEN 'amount_changed' THEN 'deal.amount_changed'
    WHEN 'close_recorded' THEN 'deal.close_recorded'
    WHEN 'commitment_voided' THEN 'deal.commitment_voided'
    ELSE 'deal.released'
  END;

  INSERT INTO public.audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (
    NEW.organization_id,
    private.crm_audit_actor(),
    v_action,
    'deal',
    NEW.deal_id,
    jsonb_strip_nulls(jsonb_build_object(
      'deal_id', NEW.deal_id,
      'fund_id', v_fund_id,
      'event_id', NEW.id,
      'commitment_id', NEW.commitment_id,
      'from_stage', NEW.from_stage,
      'to_stage', NEW.to_stage
    ))
  );
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_deal_stage_events_audit() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_40_audit
  AFTER INSERT ON public.deal_stage_events
  FOR EACH ROW EXECUTE FUNCTION private.trg_deal_stage_events_audit();

-- -----------------------------------------------------------------------------
-- 6. New guards on the Cycle 3 tables (additive: the Cycle 3 migration is untouched)
-- -----------------------------------------------------------------------------
-- `trg_25_pipeline_guard` sorts after `trg_10_guard` (authorization, sandbox,
-- immutability) and before `trg_40_audit`, so only an already-authorized owner or
-- admin ever reaches these checks.

CREATE FUNCTION private.trg_funds_pipeline_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_live_total NUMERIC;
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('closed', 'archived') THEN
    -- The UPDATE already holds this row; make the lock explicit so a concurrent
    -- close either finished first (and is counted here) or waits for us.
    PERFORM 1 FROM public.funds f
    WHERE f.id = OLD.id AND f.organization_id = OLD.organization_id
    FOR NO KEY UPDATE;

    IF EXISTS (
      SELECT 1 FROM public.deals d
      WHERE d.organization_id = OLD.organization_id
        AND d.fund_id = OLD.id
        AND d.open_amount_cents IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'OPEN_PIPELINE: fund still has deals with an open amount; release or decline them first'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF NEW.hard_cap_cents IS NOT NULL
     AND NEW.hard_cap_cents IS DISTINCT FROM OLD.hard_cap_cents
  THEN
    PERFORM 1 FROM public.funds f
    WHERE f.id = OLD.id AND f.organization_id = OLD.organization_id
    FOR NO KEY UPDATE;

    SELECT COALESCE(SUM(c.amount_cents), 0) INTO v_live_total
    FROM public.deal_commitments c
    WHERE c.organization_id = OLD.organization_id
      AND c.fund_id = OLD.id
      AND c.voided_at IS NULL;

    IF v_live_total > NEW.hard_cap_cents THEN
      RAISE EXCEPTION 'HARD_CAP_BELOW_CLOSED: hard cap cannot be lower than the money already closed'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_funds_pipeline_guard() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.trg_lp_institutions_pipeline_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL THEN
    -- The UPDATE already holds this LP row (NO KEY UPDATE); a concurrent
    -- create_deal / move_deal_stage holds it FOR SHARE and finishes first.
    IF EXISTS (
      SELECT 1 FROM public.deals d
      WHERE d.organization_id = OLD.organization_id
        AND d.lp_institution_id = OLD.id
        AND d.open_amount_cents IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'OPEN_PIPELINE: institution still has deals with an open amount; release or decline them first'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_lp_institutions_pipeline_guard() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_25_pipeline_guard
  BEFORE UPDATE ON public.funds
  FOR EACH ROW EXECUTE FUNCTION private.trg_funds_pipeline_guard();

CREATE TRIGGER trg_25_pipeline_guard
  BEFORE UPDATE ON public.lp_institutions
  FOR EACH ROW EXECUTE FUNCTION private.trg_lp_institutions_pipeline_guard();

-- -----------------------------------------------------------------------------
-- 7. RPC helpers (private; callable only from the definer RPCs below)
-- -----------------------------------------------------------------------------

-- Steps 1-4 of every RPC, BEFORE any tenant row is read or locked:
--   (1) a signed-in user, (2) an ACTIVE membership in the target organization
--   (a NULL role is rejected, never skipped), (3) a role allowed for the action,
--   (4) not a sandbox organization.
-- A non-member therefore gets the same FORBIDDEN for a real and a random id.
CREATE FUNCTION private.pipeline_authorize(p_org UUID, p_manager_only BOOLEAN)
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

  v_role := private.current_user_org_role(p_org);

  IF v_role IS NULL
     OR v_role NOT IN ('owner', 'admin', 'deal_lead')
     OR (p_manager_only AND v_role NOT IN ('owner', 'admin'))
  THEN
    RAISE EXCEPTION 'FORBIDDEN: You do not have permission to perform this action'
      USING ERRCODE = '42501';
  END IF;

  PERFORM private.crm_assert_org_writable(p_org);
  RETURN v_role;
END;
$$;

REVOKE ALL ON FUNCTION private.pipeline_authorize(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.pipeline_deal_json(p_deal public.deals)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', p_deal.id,
    'organization_id', p_deal.organization_id,
    'fund_id', p_deal.fund_id,
    'lp_institution_id', p_deal.lp_institution_id,
    'stage', p_deal.stage,
    'open_amount_cents', p_deal.open_amount_cents,
    'row_version', p_deal.row_version,
    'created_at', p_deal.created_at,
    'updated_at', p_deal.updated_at
  );
$$;

REVOKE ALL ON FUNCTION private.pipeline_deal_json(public.deals) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.pipeline_commitment_json(p_commitment public.deal_commitments)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', p_commitment.id,
    'organization_id', p_commitment.organization_id,
    'deal_id', p_commitment.deal_id,
    'fund_id', p_commitment.fund_id,
    'amount_cents', p_commitment.amount_cents,
    'close_number', p_commitment.close_number,
    'closed_on', p_commitment.closed_on,
    'voided_at', p_commitment.voided_at,
    'void_reason', p_commitment.void_reason,
    'created_at', p_commitment.created_at
  );
$$;

REVOKE ALL ON FUNCTION private.pipeline_commitment_json(public.deal_commitments)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.pipeline_record_event(
  p_deal public.deals,
  p_event_type TEXT,
  p_from_stage public.deal_stage,
  p_from_open BIGINT,
  p_commitment_id UUID
)
RETURNS VOID
LANGUAGE sql
SET search_path = ''
AS $$
  INSERT INTO public.deal_stage_events (
    organization_id, deal_id, event_type, from_stage, to_stage,
    from_open_cents, to_open_cents, commitment_id, actor_user_id
  ) VALUES (
    p_deal.organization_id, p_deal.id, p_event_type, p_from_stage, p_deal.stage,
    p_from_open, p_deal.open_amount_cents, p_commitment_id, (SELECT auth.uid())
  );
$$;

REVOKE ALL ON FUNCTION private.pipeline_record_event(public.deals, TEXT, public.deal_stage, BIGINT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 8. RPCs (SECURITY DEFINER, search_path '', EXECUTE for `authenticated` only)
-- -----------------------------------------------------------------------------
-- Every RPC returns {"deal": {...}, "commitment": {...} | null, "replayed": bool}.
-- NOT_FOUND is identical for a foreign-tenant id and a random id.

-- 8.1 create_deal
CREATE FUNCTION public.create_deal(p_org UUID, p_fund UUID, p_lp UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_fund_status public.fund_status;
  v_lp_archived_at TIMESTAMPTZ;
  v_deal public.deals;
BEGIN
  PERFORM private.pipeline_authorize(p_org, false);

  IF p_fund IS NULL OR p_lp IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Fund and institution are required' USING ERRCODE = '22023';
  END IF;

  -- Lock order: fund (SHARE) -> institution (SHARE).
  SELECT f.status INTO v_fund_status
  FROM public.funds f
  WHERE f.id = p_fund AND f.organization_id = p_org
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  SELECT i.archived_at INTO v_lp_archived_at
  FROM public.lp_institutions i
  WHERE i.id = p_lp AND i.organization_id = p_org
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  IF v_fund_status = 'archived' OR v_lp_archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Archived records are read-only' USING ERRCODE = '42501';
  END IF;
  IF v_fund_status NOT IN ('planning', 'raising') THEN
    RAISE EXCEPTION 'FUND_NOT_RAISING: The fund is not open for pipeline changes' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.deals d
    WHERE d.organization_id = p_org AND d.fund_id = p_fund AND d.lp_institution_id = p_lp
  ) THEN
    RAISE EXCEPTION 'DUPLICATE_DEAL: This institution already has a deal in this fund' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.deals (organization_id, fund_id, lp_institution_id)
  VALUES (p_org, p_fund, p_lp)
  RETURNING * INTO v_deal;

  PERFORM private.pipeline_record_event(v_deal, 'created', NULL, NULL, NULL);

  RETURN jsonb_build_object(
    'deal', private.pipeline_deal_json(v_deal), 'commitment', NULL, 'replayed', false
  );
END;
$$;

-- 8.2 move_deal_stage (never to `closed`: closing happens only through record_deal_close)
CREATE FUNCTION public.move_deal_stage(
  p_org UUID,
  p_deal UUID,
  p_expected_version INTEGER,
  p_to_stage public.deal_stage,
  p_open_amount_cents BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_fund_id UUID;
  v_lp_id UUID;
  v_fund_status public.fund_status;
  v_lp_archived_at TIMESTAMPTZ;
  v_deal public.deals;
  v_old_stage public.deal_stage;
  v_old_open BIGINT;
  v_has_live BOOLEAN;
  v_role public.org_member_role;
BEGIN
  v_role := private.pipeline_authorize(p_org, false);

  IF p_deal IS NULL OR p_expected_version IS NULL OR p_to_stage IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Deal, version and target stage are required' USING ERRCODE = '22023';
  END IF;
  IF p_to_stage = 'closed' THEN
    RAISE EXCEPTION 'INVALID_TRANSITION: A deal is closed by recording a close' USING ERRCODE = 'P0001';
  END IF;
  IF p_to_stage IN ('soft_circle', 'hard_circle') THEN
    IF p_open_amount_cents IS NULL OR p_open_amount_cents <= 0 THEN
      RAISE EXCEPTION 'AMOUNT_REQUIRED: A positive amount is required for this stage' USING ERRCODE = 'P0001';
    END IF;
    IF p_open_amount_cents > 9007199254740991 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Amount is too large' USING ERRCODE = '22023';
    END IF;
  ELSIF p_open_amount_cents IS NOT NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: This stage cannot carry an amount' USING ERRCODE = '22023';
  END IF;

  -- fund_id / lp_institution_id are immutable, so this unlocked read only discovers
  -- WHICH parents to lock; the deal row is re-read under its own lock below.
  SELECT d.fund_id, d.lp_institution_id INTO v_fund_id, v_lp_id
  FROM public.deals d
  WHERE d.id = p_deal AND d.organization_id = p_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  SELECT f.status INTO v_fund_status
  FROM public.funds f
  WHERE f.id = v_fund_id AND f.organization_id = p_org
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  SELECT i.archived_at INTO v_lp_archived_at
  FROM public.lp_institutions i
  WHERE i.id = v_lp_id AND i.organization_id = p_org
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  SELECT d.* INTO v_deal
  FROM public.deals d
  WHERE d.id = p_deal AND d.organization_id = p_org
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  -- Reopening a closed deal (closed -> hard_circle) is owner/admin only. Checked on the
  -- LOCKED row, after the general authorization above (non-members never get this far).
  IF v_deal.stage = 'closed' AND v_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'FORBIDDEN: Only an owner or admin may reopen a closed deal'
      USING ERRCODE = '42501';
  END IF;

  IF v_fund_status = 'archived' OR v_lp_archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Archived records are read-only' USING ERRCODE = '42501';
  END IF;
  IF v_fund_status NOT IN ('planning', 'raising') THEN
    RAISE EXCEPTION 'FUND_NOT_RAISING: The fund is not open for pipeline changes' USING ERRCODE = 'P0001';
  END IF;
  IF v_deal.row_version <> p_expected_version THEN
    RAISE EXCEPTION 'STALE_WRITE: The deal was changed by someone else' USING ERRCODE = 'P0001';
  END IF;
  IF v_deal.stage = p_to_stage AND v_deal.open_amount_cents IS NOT DISTINCT FROM p_open_amount_cents THEN
    RAISE EXCEPTION 'INVALID_TRANSITION: Nothing to change' USING ERRCODE = 'P0001';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.deal_commitments c
    WHERE c.organization_id = p_org AND c.deal_id = v_deal.id AND c.voided_at IS NULL
  ) INTO v_has_live;

  -- With live closes only: hard_circle -> hard_circle (new open amount) and
  -- closed -> hard_circle (new open amount for a later close).
  IF v_has_live AND NOT (
    (v_deal.stage = 'hard_circle' AND p_to_stage = 'hard_circle')
    OR (v_deal.stage = 'closed' AND p_to_stage = 'hard_circle')
  ) THEN
    RAISE EXCEPTION 'INVALID_TRANSITION: A deal with recorded closes cannot move to this stage'
      USING ERRCODE = 'P0001';
  END IF;

  v_old_stage := v_deal.stage;
  v_old_open := v_deal.open_amount_cents;

  UPDATE public.deals
  SET stage = p_to_stage, open_amount_cents = p_open_amount_cents
  WHERE id = v_deal.id AND organization_id = p_org
  RETURNING * INTO v_deal;

  PERFORM private.pipeline_record_event(
    v_deal,
    CASE WHEN v_old_stage = v_deal.stage THEN 'amount_changed' ELSE 'stage_changed' END,
    v_old_stage, v_old_open, NULL
  );

  RETURN jsonb_build_object(
    'deal', private.pipeline_deal_json(v_deal), 'commitment', NULL, 'replayed', false
  );
END;
$$;

-- 8.3 Close core, record_deal_close (owner/admin) and the seed-only entry point
--
-- private.pipeline_apply_close is the ONLY code that moves money from a deal's open
-- amount into the commitments ledger. It validates, locks (fund -> institution -> deal),
-- replays idempotent retries, enforces status / stage / amount / cap rules, inserts the
-- commitment (with the transaction-local flag the commitments guard requires), reduces
-- the open amount (stage `closed` at zero) and appends the stage event. It performs NO
-- authorization of its own: callers must have authorized already.
--   * public.record_deal_close:        authorize (owner/admin) -> core.
--   * private.seed_record_deal_close:  trusted-session check     -> core.
-- Nothing else may INSERT into deal_commitments (see trg_deal_commitments_guard).
CREATE FUNCTION private.pipeline_apply_close(
  p_org UUID,
  p_deal UUID,
  p_expected_version INTEGER,
  p_amount_cents BIGINT,
  p_close_number SMALLINT,
  p_closed_on DATE,
  p_client_request_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_fund_id UUID;
  v_lp_id UUID;
  v_fund_status public.fund_status;
  v_hard_cap BIGINT;
  v_lp_archived_at TIMESTAMPTZ;
  v_deal public.deals;
  v_commit public.deal_commitments;
  v_old_stage public.deal_stage;
  v_old_open BIGINT;
  v_live_total NUMERIC;
  v_new_open BIGINT;
BEGIN
  IF p_deal IS NULL OR p_expected_version IS NULL OR p_amount_cents IS NULL
     OR p_close_number IS NULL OR p_closed_on IS NULL OR p_client_request_id IS NULL
     OR p_amount_cents <= 0 OR p_amount_cents > 9007199254740991
     OR p_close_number < 1 OR p_close_number > 20
  THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Invalid close parameters' USING ERRCODE = '22023';
  END IF;

  SELECT d.fund_id, d.lp_institution_id INTO v_fund_id, v_lp_id
  FROM public.deals d
  WHERE d.id = p_deal AND d.organization_id = p_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  -- Lock order: fund (NO KEY UPDATE: serialises every close/void/release on the fund,
  -- and cap/status are read from THIS locked read) -> institution -> deal.
  SELECT f.status, f.hard_cap_cents INTO v_fund_status, v_hard_cap
  FROM public.funds f
  WHERE f.id = v_fund_id AND f.organization_id = p_org
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  SELECT i.archived_at INTO v_lp_archived_at
  FROM public.lp_institutions i
  WHERE i.id = v_lp_id AND i.organization_id = p_org
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  SELECT d.* INTO v_deal
  FROM public.deals d
  WHERE d.id = p_deal AND d.organization_id = p_org
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  -- Idempotent retry: same request id returns the stored result unchanged, in whatever
  -- state that commitment is NOW (including voided). See the contract above record_deal_close.
  SELECT c.* INTO v_commit
  FROM public.deal_commitments c
  WHERE c.organization_id = p_org AND c.deal_id = p_deal AND c.client_request_id = p_client_request_id;
  IF FOUND THEN
    IF v_commit.amount_cents <> p_amount_cents
       OR v_commit.close_number <> p_close_number
       OR v_commit.closed_on <> p_closed_on
    THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: This request id was used with different values'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object(
      'deal', private.pipeline_deal_json(v_deal),
      'commitment', private.pipeline_commitment_json(v_commit),
      'replayed', true
    );
  END IF;

  IF v_fund_status = 'archived' OR v_lp_archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Archived records are read-only' USING ERRCODE = '42501';
  END IF;
  IF v_fund_status <> 'raising' THEN
    RAISE EXCEPTION 'FUND_NOT_RAISING: Closes can only be recorded while the fund is raising'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.deal_commitments c
    WHERE c.organization_id = p_org AND c.deal_id = p_deal
      AND c.close_number = p_close_number AND c.voided_at IS NULL
  ) THEN
    RAISE EXCEPTION 'ALREADY_RECORDED: This close number is already recorded for the deal'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_deal.row_version <> p_expected_version THEN
    RAISE EXCEPTION 'STALE_WRITE: The deal was changed by someone else' USING ERRCODE = 'P0001';
  END IF;
  IF v_deal.stage <> 'hard_circle' THEN
    RAISE EXCEPTION 'INVALID_TRANSITION: Only a hard-circle deal can record a close'
      USING ERRCODE = 'P0001';
  END IF;
  IF p_amount_cents > v_deal.open_amount_cents THEN
    RAISE EXCEPTION 'AMOUNT_EXCEEDS_OPEN: The amount exceeds the open hard-circle amount'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_hard_cap IS NOT NULL THEN
    SELECT COALESCE(SUM(c.amount_cents), 0) INTO v_live_total
    FROM public.deal_commitments c
    WHERE c.organization_id = p_org AND c.fund_id = v_fund_id AND c.voided_at IS NULL;
    IF v_live_total + p_amount_cents > v_hard_cap THEN
      RAISE EXCEPTION 'HARD_CAP_EXCEEDED: This close would exceed the fund hard cap'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Open the guarded window for exactly this INSERT (transaction-local), then close it.
  PERFORM set_config('closebook.pipeline_close_core', 'on', true);
  INSERT INTO public.deal_commitments (
    organization_id, deal_id, fund_id, amount_cents, close_number, closed_on, client_request_id
  ) VALUES (
    p_org, v_deal.id, v_fund_id, p_amount_cents, p_close_number, p_closed_on, p_client_request_id
  )
  RETURNING * INTO v_commit;
  PERFORM set_config('closebook.pipeline_close_core', '', true);

  v_old_stage := v_deal.stage;
  v_old_open := v_deal.open_amount_cents;
  v_new_open := v_old_open - p_amount_cents;

  -- Money moves OUT of the open amount into the ledger in this one transaction.
  UPDATE public.deals
  SET stage = CASE WHEN v_new_open = 0 THEN 'closed'::public.deal_stage ELSE 'hard_circle'::public.deal_stage END,
      open_amount_cents = CASE WHEN v_new_open = 0 THEN NULL ELSE v_new_open END
  WHERE id = v_deal.id AND organization_id = p_org
  RETURNING * INTO v_deal;

  PERFORM private.pipeline_record_event(v_deal, 'close_recorded', v_old_stage, v_old_open, v_commit.id);

  RETURN jsonb_build_object(
    'deal', private.pipeline_deal_json(v_deal),
    'commitment', private.pipeline_commitment_json(v_commit),
    'replayed', false
  );
END;
$$;

REVOKE ALL ON FUNCTION private.pipeline_apply_close(UUID, UUID, INTEGER, BIGINT, SMALLINT, DATE, UUID)
  FROM PUBLIC, anon, authenticated, service_role;

-- Seed-only entry point. Supported seed rule: seeds (and any trusted migration/seed
-- session) create closes ONLY through this function; a direct INSERT into
-- deal_commitments is rejected for every session. It runs the SAME core as the RPC, so
-- the open amount decreases, the deal becomes `closed` at zero, the stage event is
-- written and the hard cap is enforced. EXECUTE is revoked from every API role and the
-- body raises unless the session is a trusted seed session.
CREATE FUNCTION private.seed_record_deal_close(
  p_org UUID,
  p_deal UUID,
  p_expected_version INTEGER,
  p_amount_cents BIGINT,
  p_close_number SMALLINT,
  p_closed_on DATE,
  p_client_request_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT private.is_trusted_seed_session() THEN
    RAISE EXCEPTION 'FORBIDDEN: seed_record_deal_close is only available to a trusted seed session'
      USING ERRCODE = '42501';
  END IF;
  RETURN private.pipeline_apply_close(
    p_org, p_deal, p_expected_version, p_amount_cents, p_close_number, p_closed_on, p_client_request_id
  );
END;
$$;

REVOKE ALL ON FUNCTION private.seed_record_deal_close(UUID, UUID, INTEGER, BIGINT, SMALLINT, DATE, UUID)
  FROM PUBLIC, anon, authenticated, service_role;

-- record_deal_close (owner/admin only)
--
-- IDEMPOTENCY CONTRACT (client_request_id), relied on by the Phase 2 UI:
--   * The SAME (deal, client_request_id) with the SAME values returns the STORED
--     commitment with replayed = true and changes NOTHING: no new row, no un-void,
--     no change to the deal's open amount, stage, closed totals, events or audit rows.
--   * That holds even after the commitment was voided: the replay returns it in its
--     VOIDED state (commitment.voided_at set). The caller must show "voided", never
--     "closed". To close again after a void, use a FRESH client_request_id.
--   * The SAME request id with different amount / close number / date raises
--     IDEMPOTENCY_CONFLICT.
--   * Retries are answered before the stale-version, fund-status and cap checks, so a
--     double click or network retry never fails spuriously.
CREATE FUNCTION public.record_deal_close(
  p_org UUID,
  p_deal UUID,
  p_expected_version INTEGER,
  p_amount_cents BIGINT,
  p_close_number SMALLINT,
  p_closed_on DATE,
  p_client_request_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- Authorization FIRST: no row is read or locked before it passes.
  PERFORM private.pipeline_authorize(p_org, true);

  RETURN private.pipeline_apply_close(
    p_org, p_deal, p_expected_version, p_amount_cents, p_close_number, p_closed_on, p_client_request_id
  );
END;
$$;

-- 8.4 void_deal_commitment (owner/admin only; fund must be `raising`)
CREATE FUNCTION public.void_deal_commitment(p_org UUID, p_commitment UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deal_id UUID;
  v_fund_id UUID;
  v_lp_id UUID;
  v_fund_status public.fund_status;
  v_lp_archived_at TIMESTAMPTZ;
  v_deal public.deals;
  v_commit public.deal_commitments;
  v_old_stage public.deal_stage;
  v_old_open BIGINT;
BEGIN
  PERFORM private.pipeline_authorize(p_org, true);

  IF p_commitment IS NULL OR p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 3 AND 300 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: A reason of 3 to 300 characters is required' USING ERRCODE = '22023';
  END IF;

  SELECT c.deal_id, c.fund_id INTO v_deal_id, v_fund_id
  FROM public.deal_commitments c
  WHERE c.id = p_commitment AND c.organization_id = p_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  SELECT d.lp_institution_id INTO v_lp_id
  FROM public.deals d
  WHERE d.id = v_deal_id AND d.organization_id = p_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  SELECT f.status INTO v_fund_status
  FROM public.funds f
  WHERE f.id = v_fund_id AND f.organization_id = p_org
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  SELECT i.archived_at INTO v_lp_archived_at
  FROM public.lp_institutions i
  WHERE i.id = v_lp_id AND i.organization_id = p_org
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  SELECT d.* INTO v_deal
  FROM public.deals d
  WHERE d.id = v_deal_id AND d.organization_id = p_org
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  SELECT c.* INTO v_commit
  FROM public.deal_commitments c
  WHERE c.id = p_commitment AND c.organization_id = p_org
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  IF v_commit.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'ALREADY_VOIDED: This commitment is already voided' USING ERRCODE = 'P0001';
  END IF;
  IF v_fund_status = 'archived' OR v_lp_archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Archived records are read-only' USING ERRCODE = '42501';
  END IF;
  -- A `closed` fund is read-only until an owner/admin reopens it to `raising`.
  IF v_fund_status <> 'raising' THEN
    RAISE EXCEPTION 'FUND_NOT_RAISING: Reopen the fund to raising before voiding a close'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.deal_commitments
  SET voided_at = now(), voided_by = (SELECT auth.uid()), void_reason = btrim(p_reason)
  WHERE id = v_commit.id AND organization_id = p_org
  RETURNING * INTO v_commit;

  v_old_stage := v_deal.stage;
  v_old_open := v_deal.open_amount_cents;

  UPDATE public.deals
  SET stage = 'hard_circle',
      open_amount_cents = COALESCE(v_old_open, 0) + v_commit.amount_cents
  WHERE id = v_deal.id AND organization_id = p_org
  RETURNING * INTO v_deal;

  PERFORM private.pipeline_record_event(v_deal, 'commitment_voided', v_old_stage, v_old_open, v_commit.id);

  RETURN jsonb_build_object(
    'deal', private.pipeline_deal_json(v_deal),
    'commitment', private.pipeline_commitment_json(v_commit),
    'replayed', false
  );
END;
$$;

-- 8.5 release_deal_open_amount (owner/admin only)
CREATE FUNCTION public.release_deal_open_amount(p_org UUID, p_deal UUID, p_expected_version INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_fund_id UUID;
  v_lp_id UUID;
  v_fund_status public.fund_status;
  v_lp_archived_at TIMESTAMPTZ;
  v_deal public.deals;
  v_old_stage public.deal_stage;
  v_old_open BIGINT;
BEGIN
  PERFORM private.pipeline_authorize(p_org, true);

  IF p_deal IS NULL OR p_expected_version IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Deal and version are required' USING ERRCODE = '22023';
  END IF;

  SELECT d.fund_id, d.lp_institution_id INTO v_fund_id, v_lp_id
  FROM public.deals d
  WHERE d.id = p_deal AND d.organization_id = p_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  SELECT f.status INTO v_fund_status
  FROM public.funds f
  WHERE f.id = v_fund_id AND f.organization_id = p_org
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  SELECT i.archived_at INTO v_lp_archived_at
  FROM public.lp_institutions i
  WHERE i.id = v_lp_id AND i.organization_id = p_org
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  SELECT d.* INTO v_deal
  FROM public.deals d
  WHERE d.id = p_deal AND d.organization_id = p_org
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  IF v_fund_status = 'archived' OR v_lp_archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Archived records are read-only' USING ERRCODE = '42501';
  END IF;
  IF v_fund_status NOT IN ('planning', 'raising') THEN
    RAISE EXCEPTION 'FUND_NOT_RAISING: The fund is not open for pipeline changes' USING ERRCODE = 'P0001';
  END IF;
  IF v_deal.row_version <> p_expected_version THEN
    RAISE EXCEPTION 'STALE_WRITE: The deal was changed by someone else' USING ERRCODE = 'P0001';
  END IF;
  IF v_deal.stage <> 'hard_circle'
     OR NOT EXISTS (
       SELECT 1 FROM public.deal_commitments c
       WHERE c.organization_id = p_org AND c.deal_id = v_deal.id AND c.voided_at IS NULL
     )
  THEN
    RAISE EXCEPTION 'INVALID_TRANSITION: Only a hard-circle deal with recorded closes can be released'
      USING ERRCODE = 'P0001';
  END IF;

  v_old_stage := v_deal.stage;
  v_old_open := v_deal.open_amount_cents;

  UPDATE public.deals
  SET stage = 'closed', open_amount_cents = NULL
  WHERE id = v_deal.id AND organization_id = p_org
  RETURNING * INTO v_deal;

  PERFORM private.pipeline_record_event(v_deal, 'released', v_old_stage, v_old_open, NULL);

  RETURN jsonb_build_object(
    'deal', private.pipeline_deal_json(v_deal), 'commitment', NULL, 'replayed', false
  );
END;
$$;

-- 8.6 fund_pipeline_summary: SECURITY INVOKER, so RLS decides what the caller sees.
-- Returns NULL when the fund is not visible. Buckets are disjoint:
--   soft_total   = open amounts of soft_circle deals
--   hard_total   = REMAINING open amounts of hard_circle deals
--   closed_total = live (non-voided) ledger money
-- SUM(bigint) yields numeric (no overflow); totals are cast back to bigint and the
-- TypeScript layer rejects anything above Number.MAX_SAFE_INTEGER.
CREATE FUNCTION public.fund_pipeline_summary(p_org UUID, p_fund UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_fund RECORD;
  v_soft NUMERIC;
  v_hard NUMERIC;
  v_closed NUMERIC;
  v_closes JSONB;
  v_counts JSONB;
BEGIN
  SELECT f.currency, f.target_size_cents, f.hard_cap_cents INTO v_fund
  FROM public.funds f
  WHERE f.organization_id = p_org AND f.id = p_fund;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT
    COALESCE(SUM(d.open_amount_cents) FILTER (WHERE d.stage = 'soft_circle'), 0),
    COALESCE(SUM(d.open_amount_cents) FILTER (WHERE d.stage = 'hard_circle'), 0),
    jsonb_build_object(
      'prospect', count(*) FILTER (WHERE d.stage = 'prospect'),
      'engaged', count(*) FILTER (WHERE d.stage = 'engaged'),
      'soft_circle', count(*) FILTER (WHERE d.stage = 'soft_circle'),
      'hard_circle', count(*) FILTER (WHERE d.stage = 'hard_circle'),
      'closed', count(*) FILTER (WHERE d.stage = 'closed'),
      'declined', count(*) FILTER (WHERE d.stage = 'declined')
    )
  INTO v_soft, v_hard, v_counts
  FROM public.deals d
  WHERE d.organization_id = p_org AND d.fund_id = p_fund;

  SELECT
    COALESCE(SUM(t.total), 0),
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'close_number', t.close_number,
          'total_cents', t.total::bigint,
          'commitment_count', t.n
        ) ORDER BY t.close_number
      ),
      '[]'::jsonb
    )
  INTO v_closed, v_closes
  FROM (
    SELECT c.close_number, SUM(c.amount_cents) AS total, count(*)::int AS n
    FROM public.deal_commitments c
    WHERE c.organization_id = p_org AND c.fund_id = p_fund AND c.voided_at IS NULL
    GROUP BY c.close_number
  ) t;

  RETURN jsonb_build_object(
    'currency', v_fund.currency,
    'target_size_cents', v_fund.target_size_cents,
    'hard_cap_cents', v_fund.hard_cap_cents,
    'soft_total_cents', v_soft::bigint,
    'hard_total_cents', v_hard::bigint,
    'closed_total_cents', v_closed::bigint,
    'closes', v_closes,
    'deal_counts', v_counts
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 9. RPC privileges: authenticated only (explicit REVOKE defeats default privileges)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.create_deal(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.move_deal_stage(UUID, UUID, INTEGER, public.deal_stage, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.record_deal_close(UUID, UUID, INTEGER, BIGINT, SMALLINT, DATE, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.void_deal_commitment(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.release_deal_open_amount(UUID, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fund_pipeline_summary(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.create_deal(UUID, UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.move_deal_stage(UUID, UUID, INTEGER, public.deal_stage, BIGINT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_deal_close(UUID, UUID, INTEGER, BIGINT, SMALLINT, DATE, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.void_deal_commitment(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.release_deal_open_amount(UUID, UUID, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fund_pipeline_summary(UUID, UUID) TO authenticated;
