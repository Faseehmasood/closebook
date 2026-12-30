-- =============================================================================
-- Closebook — Cycle 8.1 Migration: Audit Log Invitee Privacy
-- =============================================================================
-- Invitation audit rows carry the invitee's email address. A Deal Lead may not manage
-- invitations, so must not learn who was invited. The single Cycle 2 SELECT policy
-- `audit_logs_select_internal_team` is replaced by two:
--   * `audit_logs_select_owner_admin`: every row of the caller's organization.
--   * `audit_logs_select_deal_lead`: never `organization_invitation` rows, and never any
--     row whose metadata has an `email` key (second, independent guard).
--
-- Audit rows are immutable (M2), so old rows are HIDDEN from Deal Leads, not rewritten.
--
-- M2-M7 write an email into audit metadata in exactly three places, all with entity_type
-- `organization_invitation` and the key `email`: `member.invited`,
-- `member.invitation_superseded` and `member.invitation_revoked`.
--
-- No grant, table or index change.
-- =============================================================================

DROP POLICY "audit_logs_select_internal_team" ON public.audit_logs;

CREATE POLICY "audit_logs_select_owner_admin"
  ON public.audit_logs
  FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner','admin']::public.org_member_role[])
    )
  );

CREATE POLICY "audit_logs_select_deal_lead"
  ON public.audit_logs
  FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND entity_type <> 'organization_invitation'
    AND NOT (metadata ? 'email')
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['deal_lead']::public.org_member_role[])
    )
  );
