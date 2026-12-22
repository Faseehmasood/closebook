-- =============================================================================
-- Closebook — Cycle 7 Migration: Human-in-the-Loop AI Suggestions
-- =============================================================================
-- One tenant-scoped table, `ai_suggestions`: a proposed SOFT CIRCLE amount with the verbatim
-- sentence it came from. The AI never changes a deal; only `approve_ai_suggestion`, called by
-- an authorized user, does, and only through the unchanged `move_deal_stage`.
--
-- Authority layers:
--   1. Grants: `authenticated` has SELECT only; `anon` / `service_role` / PUBLIC hold nothing.
--   2. RLS: owner/admin/deal_lead of the org, AND the source communication must be visible to
--      the caller under the live `communications` policies (inherited, not copied).
--   3. RPCs: authorize / approve / dismiss for `authenticated`; record for `service_role` only.
--   4. Guard trigger: identity, proposal and model are frozen; `pending` is the only state
--      that can move; the quote can only ever be cleared.
--
-- Lock order: communications -> ai_suggestions -> (move_deal_stage) funds -> lp -> deals.
-- Sync ingest takes communications then ai_suggestions, so the two cannot deadlock.
-- PGlite is single-connection: lock waits are not provable there.
--
-- Also closes audit finding F2: the four Cycle 2 tables no longer grant anything to
-- `service_role` (no code path uses those grants: every write goes through definer RPCs).
-- =============================================================================

REVOKE ALL ON
  public.organizations,
  public.organization_members,
  public.organization_invitations,
  public.audit_logs
FROM service_role;

-- -----------------------------------------------------------------------------
-- 1. Table & Indexes
-- -----------------------------------------------------------------------------
-- Actor columns intentionally have NO FK to `auth.users` (historical ids).
-- Parent FKs are NO ACTION: an organization cascade still succeeds.
CREATE TABLE public.ai_suggestions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  communication_id UUID NOT NULL,
  deal_id UUID NOT NULL,
  -- `communications.last_provider_event_id` at extraction time: the source version.
  source_event_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'soft_circle',
  proposed_amount_cents BIGINT NOT NULL,
  currency TEXT NOT NULL,
  evidence_quote TEXT,
  model TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  final_amount_cents BIGINT,
  requested_by UUID NOT NULL,
  decided_by UUID,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ai_suggestions_org_id_unique UNIQUE (organization_id, id),
  CONSTRAINT ai_suggestions_source_unique
    UNIQUE (organization_id, communication_id, deal_id, source_event_id),
  CONSTRAINT ai_suggestions_communication_fk FOREIGN KEY (organization_id, communication_id)
    REFERENCES public.communications (organization_id, id)
    ON DELETE NO ACTION,
  CONSTRAINT ai_suggestions_deal_fk FOREIGN KEY (organization_id, deal_id)
    REFERENCES public.deals (organization_id, id)
    ON DELETE NO ACTION,
  CONSTRAINT ai_suggestions_event_id_chk CHECK (source_event_id ~ '^[A-Za-z0-9._:-]{1,200}$'),
  CONSTRAINT ai_suggestions_kind_chk CHECK (kind = 'soft_circle'),
  CONSTRAINT ai_suggestions_proposed_chk CHECK (
    proposed_amount_cents BETWEEN 1 AND 9007199254740991
  ),
  CONSTRAINT ai_suggestions_currency_chk CHECK (currency IN ('USD', 'EUR', 'GBP')),
  CONSTRAINT ai_suggestions_quote_chk CHECK (
    (evidence_quote IS NULL OR char_length(evidence_quote) BETWEEN 1 AND 1000)
    AND (status <> 'pending' OR evidence_quote IS NOT NULL)
  ),
  CONSTRAINT ai_suggestions_model_chk CHECK (
    char_length(btrim(model)) BETWEEN 1 AND 100 AND model !~ '[[:cntrl:]]'
  ),
  CONSTRAINT ai_suggestions_status_chk CHECK (
    status IN ('pending', 'approved', 'dismissed', 'superseded')
  ),
  CONSTRAINT ai_suggestions_final_chk CHECK (
    (status = 'approved') = (final_amount_cents IS NOT NULL)
    AND (final_amount_cents IS NULL OR final_amount_cents BETWEEN 1 AND 9007199254740991)
  ),
  CONSTRAINT ai_suggestions_decision_chk CHECK (
    (status IN ('approved', 'dismissed')) = (decided_by IS NOT NULL)
    AND (status IN ('approved', 'dismissed')) = (decided_at IS NOT NULL)
  )
);

-- `ai_suggestions_source_unique` leads with (organization_id, communication_id): it backs
-- that FK, the RLS EXISTS and the supersede trigger.
CREATE INDEX idx_ai_suggestions_org_status_created
  ON public.ai_suggestions (organization_id, status, created_at DESC);
CREATE INDEX idx_ai_suggestions_org_deal
  ON public.ai_suggestions (organization_id, deal_id);
-- Backs the daily extraction quota count.
CREATE INDEX idx_audit_logs_org_ai_requested
  ON public.audit_logs (organization_id, created_at DESC)
  WHERE action = 'ai_suggestion.requested';

-- -----------------------------------------------------------------------------
-- 2. Row-Level Security & Grants
-- -----------------------------------------------------------------------------
ALTER TABLE public.ai_suggestions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.ai_suggestions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ai_suggestions TO authenticated;

-- The EXISTS runs with the caller's privileges, so the `communications` policies apply:
-- the strict deal_lead rule and tombstone hiding come with it.
CREATE POLICY "ai_suggestions_select_visible_source" ON public.ai_suggestions
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[])
    )
    AND EXISTS (
      SELECT 1 FROM public.communications c
      WHERE c.organization_id = ai_suggestions.organization_id
        AND c.id = ai_suggestions.communication_id
    )
  );

-- -----------------------------------------------------------------------------
-- 3. Guard Trigger
-- -----------------------------------------------------------------------------
CREATE FUNCTION private.trg_ai_suggestions_guard()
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
    RAISE EXCEPTION 'IMMUTABLE_ROW: AI suggestions cannot be deleted'
      USING ERRCODE = '42501';
  END IF;

  v_trusted := private.is_trusted_seed_session();

  IF TG_OP = 'INSERT' THEN
    -- Trusted seed sessions may write sample rows in any state; everyone else starts pending.
    IF NOT v_trusted THEN
      PERFORM private.crm_assert_org_writable(NEW.organization_id);
      NEW.status := 'pending';
      NEW.final_amount_cents := NULL;
      NEW.decided_by := NULL;
      NEW.decided_at := NULL;
      NEW.created_at := now();
      NEW.updated_at := now();
    END IF;
    RETURN NEW;
  END IF;

  IF NOT v_trusted THEN
    PERFORM private.crm_assert_org_writable(OLD.organization_id);
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.communication_id IS DISTINCT FROM OLD.communication_id
     OR NEW.deal_id IS DISTINCT FROM OLD.deal_id
     OR NEW.source_event_id IS DISTINCT FROM OLD.source_event_id
     OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.proposed_amount_cents IS DISTINCT FROM OLD.proposed_amount_cents
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.model IS DISTINCT FROM OLD.model
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'IMMUTABLE_COLUMN: suggestion identity, source, proposal and model cannot be modified'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.evidence_quote IS DISTINCT FROM OLD.evidence_quote AND NEW.evidence_quote IS NOT NULL THEN
    RAISE EXCEPTION 'IMMUTABLE_COLUMN: the evidence quote can only be cleared'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status <> 'pending' THEN
      RAISE EXCEPTION 'IMMUTABLE_ROW: A decided suggestion is final'
        USING ERRCODE = '42501';
    END IF;
    IF NOT v_trusted AND NEW.status IN ('approved', 'dismissed') THEN
      NEW.decided_by := (SELECT auth.uid());
      NEW.decided_at := now();
    END IF;
  ELSIF NEW.final_amount_cents IS DISTINCT FROM OLD.final_amount_cents
     OR NEW.decided_by IS DISTINCT FROM OLD.decided_by
     OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
  THEN
    RAISE EXCEPTION 'IMMUTABLE_COLUMN: the decision cannot be modified'
      USING ERRCODE = '42501';
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_ai_suggestions_guard() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_10_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.ai_suggestions
  FOR EACH ROW EXECUTE FUNCTION private.trg_ai_suggestions_guard();

-- -----------------------------------------------------------------------------
-- 4. Source changes: purge quotes and supersede pending rows, in the ingest transaction
-- -----------------------------------------------------------------------------
CREATE FUNCTION private.trg_ai_supersede_on_source_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row RECORD;
BEGIN
  FOR v_row IN
    UPDATE public.ai_suggestions s
    SET status = 'superseded', evidence_quote = NULL
    WHERE s.organization_id = NEW.organization_id
      AND s.communication_id = NEW.id
      AND s.status = 'pending'
    RETURNING s.id, s.deal_id, s.model
  LOOP
    PERFORM private.vdr_write_audit(
      NEW.organization_id, 'ai_suggestion.superseded', 'ai_suggestion', v_row.id,
      jsonb_build_object('deal_id', v_row.deal_id, 'model', v_row.model)
    );
  END LOOP;

  UPDATE public.ai_suggestions s
  SET evidence_quote = NULL
  WHERE s.organization_id = NEW.organization_id
    AND s.communication_id = NEW.id
    AND s.evidence_quote IS NOT NULL;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_ai_supersede_on_source_change()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_50_ai_supersede
  AFTER UPDATE ON public.communications
  FOR EACH ROW
  WHEN (
    OLD.last_provider_event_id IS DISTINCT FROM NEW.last_provider_event_id
    OR (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  )
  EXECUTE FUNCTION private.trg_ai_supersede_on_source_change();

-- -----------------------------------------------------------------------------
-- 5. Private helpers
-- -----------------------------------------------------------------------------

-- Mirror of the two `communications` SELECT policies, for definer functions (which bypass
-- RLS). NULL-safe: anything unknown is "not visible". Keep in step with those policies.
CREATE FUNCTION private.ai_source_visible(p_role public.org_member_role, p_comm public.communications)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(
    p_comm.id IS NOT NULL
    AND p_comm.deleted_at IS NULL
    AND (
      p_role IN ('owner', 'admin')
      OR (p_role = 'deal_lead' AND p_comm.match_state = 'matched' AND p_comm.unknown_participant_count = 0)
    ),
    false
  );
$$;

REVOKE ALL ON FUNCTION private.ai_source_visible(public.org_member_role, public.communications)
  FROM PUBLIC, anon, authenticated, service_role;

-- Is this deal a valid target for a soft-circle suggestion from this communication?
-- Returns the fund currency. Takes no locks: approval re-checks inside move_deal_stage.
CREATE FUNCTION private.ai_eligible_deal_currency(p_org UUID, p_communication UUID, p_deal UUID)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_row RECORD;
BEGIN
  SELECT d.stage, d.lp_institution_id, f.status AS fund_status, f.currency, i.archived_at AS lp_archived_at
  INTO v_row
  FROM public.deals d
  JOIN public.funds f ON f.organization_id = d.organization_id AND f.id = d.fund_id
  JOIN public.lp_institutions i ON i.organization_id = d.organization_id AND i.id = d.lp_institution_id
  WHERE d.organization_id = p_org AND d.id = p_deal;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.communication_participants p
    WHERE p.organization_id = p_org
      AND p.communication_id = p_communication
      AND p.lp_institution_id = v_row.lp_institution_id
  ) THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: The institution of this deal is not a participant of this communication'
      USING ERRCODE = '22023';
  END IF;

  IF v_row.fund_status = 'archived' OR v_row.lp_archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Archived records are read-only' USING ERRCODE = '42501';
  END IF;
  IF v_row.fund_status NOT IN ('planning', 'raising') THEN
    RAISE EXCEPTION 'FUND_NOT_RAISING: The fund is not open for pipeline changes' USING ERRCODE = 'P0001';
  END IF;
  IF v_row.stage NOT IN ('prospect', 'engaged', 'soft_circle') THEN
    RAISE EXCEPTION 'INVALID_TRANSITION: A suggestion can only apply to a prospect, engaged or soft circle deal'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN v_row.currency;
END;
$$;

REVOKE ALL ON FUNCTION private.ai_eligible_deal_currency(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 6. RPCs
-- -----------------------------------------------------------------------------

-- Step 1 of an extraction, with the USER's JWT: permission, eligibility, quota, source text.
CREATE FUNCTION public.authorize_ai_extraction(p_org UUID, p_communication UUID, p_deal UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_role public.org_member_role;
  v_comm public.communications;
  v_currency TEXT;
  v_existing public.ai_suggestions;
  v_used INTEGER;
BEGIN
  v_role := private.vdr_authorize(p_org, ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[]);

  IF p_communication IS NULL OR p_deal IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Communication and deal are required' USING ERRCODE = '22023';
  END IF;

  SELECT c.* INTO v_comm
  FROM public.communications c
  WHERE c.organization_id = p_org AND c.id = p_communication;
  IF NOT private.ai_source_visible(v_role, v_comm) THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  v_currency := private.ai_eligible_deal_currency(p_org, p_communication, p_deal);

  SELECT s.* INTO v_existing
  FROM public.ai_suggestions s
  WHERE s.organization_id = p_org AND s.communication_id = p_communication
    AND s.deal_id = p_deal AND s.source_event_id = v_comm.last_provider_event_id;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'existing', jsonb_build_object('suggestion_id', v_existing.id, 'status', v_existing.status)
    );
  END IF;

  IF v_comm.body_text IS NULL OR v_comm.body_text !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'NO_SOURCE_TEXT: This communication has no text to analyze' USING ERRCODE = 'P0001';
  END IF;
  IF octet_length(v_comm.body_text) > 16384 THEN
    RAISE EXCEPTION 'INPUT_TOO_LARGE: This communication is too long to analyze' USING ERRCODE = 'P0001';
  END IF;

  -- Serialises the count-then-insert per organization. 732006 is taken by sync.
  PERFORM pg_advisory_xact_lock(732007, hashtext(p_org::text));
  SELECT count(*) INTO v_used
  FROM public.audit_logs a
  WHERE a.organization_id = p_org
    AND a.action = 'ai_suggestion.requested'
    AND a.created_at > now() - interval '24 hours';
  IF v_used >= 20 THEN
    RAISE EXCEPTION 'RATE_LIMITED: The daily AI extraction limit for this workspace is reached'
      USING ERRCODE = 'P0001';
  END IF;

  -- Entity is the deal, not the communication: deal leads can read every audit row.
  PERFORM private.vdr_write_audit(
    p_org, 'ai_suggestion.requested', 'deal', p_deal, jsonb_build_object('deal_id', p_deal)
  );

  RETURN jsonb_build_object(
    'existing', NULL,
    'source', jsonb_build_object(
      'source_event_id', v_comm.last_provider_event_id,
      'kind', v_comm.kind,
      'occurred_at', v_comm.occurred_at,
      'subject', v_comm.subject,
      'body_text', v_comm.body_text
    ),
    'currency', v_currency,
    'requested_by', (SELECT auth.uid())
  );
END;
$$;

-- Step 2, `service_role` only (the Edge Function). Nothing from the model is trusted: the
-- requester, the source version, the quote and the currency are all re-checked here.
CREATE FUNCTION public.record_ai_suggestion(
  p_org UUID,
  p_communication UUID,
  p_deal UUID,
  p_requested_by UUID,
  p_source_event_id TEXT,
  p_proposed_amount_cents BIGINT,
  p_currency TEXT,
  p_evidence_quote TEXT,
  p_model TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_role public.org_member_role;
  v_comm public.communications;
  v_currency TEXT;
  v_row public.ai_suggestions;
BEGIN
  IF (SELECT auth.uid()) IS NOT NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: Recording a suggestion is not a user operation' USING ERRCODE = '42501';
  END IF;

  IF p_org IS NULL OR p_communication IS NULL OR p_deal IS NULL OR p_requested_by IS NULL
     OR p_source_event_id IS NULL OR p_currency IS NULL
     OR p_proposed_amount_cents IS NULL
     OR p_proposed_amount_cents NOT BETWEEN 1 AND 9007199254740991
     OR p_evidence_quote IS NULL OR char_length(p_evidence_quote) > 1000
     OR p_evidence_quote !~ '[^[:space:]]'
     OR p_model IS NULL OR char_length(btrim(p_model)) NOT BETWEEN 1 AND 100 OR p_model ~ '[[:cntrl:]]'
  THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Invalid suggestion' USING ERRCODE = '22023';
  END IF;

  IF NOT private.vdr_org_exists(p_org) THEN
    PERFORM private.vdr_raise_not_found();
  END IF;
  PERFORM private.crm_assert_org_writable(p_org);

  SELECT om.role INTO v_role
  FROM public.organization_members om
  WHERE om.organization_id = p_org AND om.user_id = p_requested_by AND om.status = 'active'
    AND om.role IN ('owner', 'admin', 'deal_lead');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FORBIDDEN: The requester no longer has permission' USING ERRCODE = '42501';
  END IF;

  -- Conflicts with sync ingest's FOR UPDATE: the source cannot change until we commit.
  SELECT c.* INTO v_comm
  FROM public.communications c
  WHERE c.organization_id = p_org AND c.id = p_communication
  FOR SHARE;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;
  IF v_comm.deleted_at IS NOT NULL OR v_comm.last_provider_event_id <> p_source_event_id THEN
    RAISE EXCEPTION 'SOURCE_CHANGED: The source communication changed' USING ERRCODE = 'P0001';
  END IF;
  IF NOT private.ai_source_visible(v_role, v_comm) THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  v_currency := private.ai_eligible_deal_currency(p_org, p_communication, p_deal);

  -- COALESCE: a NULL body must reject, never slip through.
  IF COALESCE(strpos(v_comm.body_text, p_evidence_quote), 0) = 0 THEN
    RAISE EXCEPTION 'EVIDENCE_NOT_FOUND: The quote is not in the source text' USING ERRCODE = 'P0001';
  END IF;
  IF p_currency <> v_currency THEN
    RAISE EXCEPTION 'CURRENCY_MISMATCH: The currency differs from the fund currency' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.ai_suggestions (
    organization_id, communication_id, deal_id, source_event_id,
    proposed_amount_cents, currency, evidence_quote, model, requested_by
  ) VALUES (
    p_org, p_communication, p_deal, p_source_event_id,
    p_proposed_amount_cents, p_currency, p_evidence_quote, p_model, p_requested_by
  )
  ON CONFLICT ON CONSTRAINT ai_suggestions_source_unique DO NOTHING
  RETURNING * INTO v_row;

  IF v_row.id IS NOT NULL THEN
    RETURN jsonb_build_object('suggestion_id', v_row.id, 'status', v_row.status, 'created', true);
  END IF;

  SELECT s.* INTO v_row
  FROM public.ai_suggestions s
  WHERE s.organization_id = p_org AND s.communication_id = p_communication
    AND s.deal_id = p_deal AND s.source_event_id = p_source_event_id;
  RETURN jsonb_build_object('suggestion_id', v_row.id, 'status', v_row.status, 'created', false);
END;
$$;

-- Approve, or edit and approve. The deal write, the decision and the audit row are one
-- transaction: any error from move_deal_stage rolls all of it back.
CREATE FUNCTION public.approve_ai_suggestion(
  p_org UUID,
  p_suggestion UUID,
  p_expected_deal_version INTEGER,
  p_amount_cents BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_role public.org_member_role;
  v_communication UUID;
  v_comm public.communications;
  v_sug public.ai_suggestions;
  v_deal public.deals;
  v_moved JSONB;
  v_edited BOOLEAN;
BEGIN
  v_role := private.vdr_authorize(p_org, ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[]);

  IF p_suggestion IS NULL OR p_expected_deal_version IS NULL OR p_amount_cents IS NULL
     OR p_amount_cents NOT BETWEEN 1 AND 9007199254740991
  THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Suggestion, deal version and a positive amount are required'
      USING ERRCODE = '22023';
  END IF;

  -- communication_id is immutable: this unlocked read only tells us what to lock first.
  SELECT s.communication_id INTO v_communication
  FROM public.ai_suggestions s
  WHERE s.organization_id = p_org AND s.id = p_suggestion;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  SELECT c.* INTO v_comm
  FROM public.communications c
  WHERE c.organization_id = p_org AND c.id = v_communication
  FOR SHARE;
  IF NOT private.ai_source_visible(v_role, v_comm) THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  SELECT s.* INTO v_sug
  FROM public.ai_suggestions s
  WHERE s.organization_id = p_org AND s.id = p_suggestion
  FOR UPDATE;

  IF v_sug.status = 'approved' AND v_sug.decided_by = (SELECT auth.uid())
     AND v_sug.final_amount_cents = p_amount_cents
  THEN
    SELECT d.* INTO v_deal FROM public.deals d WHERE d.organization_id = p_org AND d.id = v_sug.deal_id;
    RETURN jsonb_build_object(
      'suggestion', jsonb_build_object(
        'id', v_sug.id, 'status', v_sug.status, 'final_amount_cents', v_sug.final_amount_cents
      ),
      'deal', private.pipeline_deal_json(v_deal),
      'edited', v_sug.final_amount_cents <> v_sug.proposed_amount_cents,
      'replayed', true
    );
  END IF;
  IF v_sug.status <> 'pending' THEN
    RAISE EXCEPTION 'ALREADY_DECIDED: This suggestion is no longer pending' USING ERRCODE = 'P0001';
  END IF;
  IF v_comm.last_provider_event_id <> v_sug.source_event_id THEN
    RAISE EXCEPTION 'SOURCE_CHANGED: The source communication changed' USING ERRCODE = 'P0001';
  END IF;

  -- NEVER downgrade a hard circle or a closed deal (move_deal_stage would allow
  -- hard_circle -> soft_circle). Race-free without an extra lock: the stage is accepted only
  -- for the exact row_version passed on to move_deal_stage, every update bumps row_version,
  -- and move_deal_stage compares it on the LOCKED row. So a change that lands after this
  -- read raises STALE_WRITE there, and guessing a future version is refused here.
  SELECT d.* INTO v_deal
  FROM public.deals d
  WHERE d.organization_id = p_org AND d.id = v_sug.deal_id;
  IF v_deal.stage NOT IN ('prospect', 'engaged', 'soft_circle') THEN
    RAISE EXCEPTION 'INVALID_TRANSITION: A suggestion can only apply to a prospect, engaged or soft circle deal'
      USING ERRCODE = 'P0001';
  END IF;
  IF v_deal.row_version <> p_expected_deal_version THEN
    RAISE EXCEPTION 'STALE_WRITE: The deal was changed by someone else' USING ERRCODE = 'P0001';
  END IF;

  v_moved := public.move_deal_stage(
    p_org, v_sug.deal_id, p_expected_deal_version, 'soft_circle'::public.deal_stage, p_amount_cents
  );

  UPDATE public.ai_suggestions
  SET status = 'approved', final_amount_cents = p_amount_cents,
      decided_by = (SELECT auth.uid()), decided_at = now()
  WHERE organization_id = p_org AND id = v_sug.id
  RETURNING * INTO v_sug;

  v_edited := v_sug.final_amount_cents <> v_sug.proposed_amount_cents;
  PERFORM private.vdr_write_audit(
    p_org,
    CASE WHEN v_edited THEN 'ai_suggestion.edited_and_approved' ELSE 'ai_suggestion.approved' END,
    'ai_suggestion', v_sug.id,
    jsonb_build_object('deal_id', v_sug.deal_id, 'model', v_sug.model)
  );

  RETURN jsonb_build_object(
    'suggestion', jsonb_build_object(
      'id', v_sug.id, 'status', v_sug.status, 'final_amount_cents', v_sug.final_amount_cents
    ),
    'deal', v_moved -> 'deal',
    'edited', v_edited,
    'replayed', false
  );
END;
$$;

CREATE FUNCTION public.dismiss_ai_suggestion(p_org UUID, p_suggestion UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_role public.org_member_role;
  v_communication UUID;
  v_comm public.communications;
  v_sug public.ai_suggestions;
  v_replayed BOOLEAN := false;
BEGIN
  v_role := private.vdr_authorize(p_org, ARRAY['owner', 'admin', 'deal_lead']::public.org_member_role[]);

  IF p_suggestion IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Suggestion is required' USING ERRCODE = '22023';
  END IF;

  SELECT s.communication_id INTO v_communication
  FROM public.ai_suggestions s
  WHERE s.organization_id = p_org AND s.id = p_suggestion;
  IF NOT FOUND THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  SELECT c.* INTO v_comm
  FROM public.communications c
  WHERE c.organization_id = p_org AND c.id = v_communication
  FOR SHARE;
  IF NOT private.ai_source_visible(v_role, v_comm) THEN
    PERFORM private.vdr_raise_not_found();
  END IF;

  SELECT s.* INTO v_sug
  FROM public.ai_suggestions s
  WHERE s.organization_id = p_org AND s.id = p_suggestion
  FOR UPDATE;

  IF v_sug.status = 'dismissed' AND v_sug.decided_by = (SELECT auth.uid()) THEN
    v_replayed := true;
  ELSIF v_sug.status <> 'pending' THEN
    RAISE EXCEPTION 'ALREADY_DECIDED: This suggestion is no longer pending' USING ERRCODE = 'P0001';
  ELSE
    UPDATE public.ai_suggestions
    SET status = 'dismissed', decided_by = (SELECT auth.uid()), decided_at = now()
    WHERE organization_id = p_org AND id = v_sug.id
    RETURNING * INTO v_sug;

    PERFORM private.vdr_write_audit(
      p_org, 'ai_suggestion.dismissed', 'ai_suggestion', v_sug.id,
      jsonb_build_object('deal_id', v_sug.deal_id, 'model', v_sug.model)
    );
  END IF;

  RETURN jsonb_build_object(
    'suggestion', jsonb_build_object('id', v_sug.id, 'status', v_sug.status),
    'replayed', v_replayed
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 7. Function privileges
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.authorize_ai_extraction(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.record_ai_suggestion(UUID, UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.approve_ai_suggestion(UUID, UUID, INTEGER, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.dismiss_ai_suggestion(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.authorize_ai_extraction(UUID, UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_ai_suggestion(UUID, UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_ai_suggestion(UUID, UUID, INTEGER, BIGINT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dismiss_ai_suggestion(UUID, UUID) TO authenticated;
