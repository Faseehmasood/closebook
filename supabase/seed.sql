-- =============================================================================
-- Closebook — Synthetic Institutional Seed Data (`supabase/seed.sql`)
-- =============================================================================
-- Compliance Mandate: 100% fictitious institutional entities and `.example`
-- synthetic identities ONLY. Zero real firms, zero real LP contacts, zero PII.
--
-- DEV-ONLY CREDENTIALS (read this before running):
--   All 6 synthetic users share ONE bcrypt (cost 10) hash of this plaintext password:
--       ClosebookDevOnly-Local-2026!
--   WARNING: this password is public in the repository. Run this seed ONLY via local
--   `supabase db reset` against the local Supabase CLI stack. NEVER run it against a
--   hosted/remote Supabase project. To use the interactive sandbox login locally, set
--       SANDBOX_DEMO_EMAIL=elena.vance@redwoodcrest.example
--       SANDBOX_DEMO_PASSWORD=ClosebookDevOnly-Local-2026!
--   The hash was generated with bcryptjs; a one-off bcryptjs comparison against the plaintext was
--   done OUTSIDE this repo (it is not re-verified in CI). tests/rls/seed-credentials.test.ts only
--   checks the hash FORMAT (bcrypt cost 10) and that all users share the same value (PGlite has no
--   pgcrypto). A real GoTrue sign-in with it is still pending real-Supabase verification.
--
-- Sandbox isolation: the shared sandbox demo user (Elena Vance, `is_sandbox_demo = true`)
-- holds memberships ONLY in `is_sandbox = true` organizations (Redwood + Solstice).
--
-- Seeded Organizations:
--   1. Redwood Crest Capital (`redwood-crest-capital`, USD, `is_sandbox = true`)
--      - Elena Vance (`owner`, `active`, `is_sandbox_demo = true`)
--      - Marcus Thorne (`admin`, `active`)
--      - Claire Beaumont — Borealis University Endowment (`external_lp`, `active`)
--   2. Solstice Municipal Partners (`solstice-municipal-partners`, USD, `is_sandbox = true`)
--      - Priya Nair (`owner`, `active`)
--      - Marcus Thorne (`admin`, `active`)
--      - Elena Vance (`deal_lead`, `active`)
--      - Claire Beaumont — Borealis University Endowment (`external_lp`, `active`)
--   3. Kestrel Heritage Office (`kestrel-heritage-office`, EUR, `is_sandbox = false`)
--      - Henrik Lindqvist (`owner`, `active`)
--      - Pending invitation: Amara Osei (Borealis University Endowment, `external_lp`; no account yet)
--   4. Unaffiliated Synthetic User for Onboarding & Consent Invite Flows:
--      - Nadia Okafor (`nadia.okafor@meridianpension.example`)
--
-- Funds & LP CRM (Cycle 3, all fictitious):
--   - Redwood (sandbox, read-only): 3 USD funds, 28 active + 1 archived LP institutions (so the
--     directory has a second page at 25 per page), 6 contacts (1 archived).
--   - Solstice (sandbox, read-only): 1 fund, 3 LP institutions, 2 contacts.
--   - Kestrel (writable): 2 EUR funds, 7 LP institutions with EUR/GBP/USD ticket ranges,
--     one-sided and unknown ranges and 1 archived LP, 4 contacts.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Synthetic `auth.users`
-- -----------------------------------------------------------------------------
INSERT INTO auth.users (
  instance_id,
  id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  raw_app_meta_data,
  raw_user_meta_data,
  created_at,
  updated_at,
  confirmation_token,
  email_change,
  email_change_token_new,
  recovery_token
) VALUES
  (
    '00000000-0000-0000-0000-000000000000',
    '11111111-1111-4111-8111-111111111101',
    'authenticated',
    'authenticated',
    'elena.vance@redwoodcrest.example',
    '$2a$10$Z/EkLU4baP1Vvt8c0FaUzu.PMcNnxJrTnUxFRPom6mpdkAUjNuTZG',
    '2026-01-10T09:00:00Z',
    '{"provider":"email","providers":["email"],"is_sandbox_demo":true}'::jsonb,
    '{"full_name":"Elena Vance","display_name":"Elena Vance","is_sandbox_demo":true}'::jsonb,
    '2026-01-10T09:00:00Z',
    '2026-01-10T09:00:00Z',
    '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '11111111-1111-4111-8111-111111111102',
    'authenticated',
    'authenticated',
    'marcus.thorne@redwoodcrest.example',
    '$2a$10$Z/EkLU4baP1Vvt8c0FaUzu.PMcNnxJrTnUxFRPom6mpdkAUjNuTZG',
    '2026-01-10T09:05:00Z',
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"full_name":"Marcus Thorne","display_name":"Marcus Thorne","is_sandbox_demo":false}'::jsonb,
    '2026-01-10T09:05:00Z',
    '2026-01-10T09:05:00Z',
    '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '11111111-1111-4111-8111-111111111103',
    'authenticated',
    'authenticated',
    'priya.nair@solsticemunicipal.example',
    '$2a$10$Z/EkLU4baP1Vvt8c0FaUzu.PMcNnxJrTnUxFRPom6mpdkAUjNuTZG',
    '2026-01-12T10:00:00Z',
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"full_name":"Priya Nair","display_name":"Priya Nair","is_sandbox_demo":false}'::jsonb,
    '2026-01-12T10:00:00Z',
    '2026-01-12T10:00:00Z',
    '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '11111111-1111-4111-8111-111111111104',
    'authenticated',
    'authenticated',
    'claire.beaumont@borealisendowment.example',
    '$2a$10$Z/EkLU4baP1Vvt8c0FaUzu.PMcNnxJrTnUxFRPom6mpdkAUjNuTZG',
    '2026-01-14T11:00:00Z',
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"full_name":"Claire Beaumont (Borealis University Endowment)","display_name":"Claire Beaumont (Borealis University Endowment)","is_sandbox_demo":false}'::jsonb,
    '2026-01-14T11:00:00Z',
    '2026-01-14T11:00:00Z',
    '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '11111111-1111-4111-8111-111111111105',
    'authenticated',
    'authenticated',
    'henrik.lindqvist@kestrelheritage.example',
    '$2a$10$Z/EkLU4baP1Vvt8c0FaUzu.PMcNnxJrTnUxFRPom6mpdkAUjNuTZG',
    '2026-01-18T08:30:00Z',
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"full_name":"Henrik Lindqvist","display_name":"Henrik Lindqvist","is_sandbox_demo":false}'::jsonb,
    '2026-01-18T08:30:00Z',
    '2026-01-18T08:30:00Z',
    '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '11111111-1111-4111-8111-111111111106',
    'authenticated',
    'authenticated',
    'nadia.okafor@meridianpension.example',
    '$2a$10$Z/EkLU4baP1Vvt8c0FaUzu.PMcNnxJrTnUxFRPom6mpdkAUjNuTZG',
    '2026-01-22T14:00:00Z',
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"full_name":"Nadia Okafor","display_name":"Nadia Okafor","is_sandbox_demo":false}'::jsonb,
    '2026-01-22T14:00:00Z',
    '2026-01-22T14:00:00Z',
    '', '', '', ''
  )
ON CONFLICT (id) DO NOTHING;

-- Populate `auth.identities` automatically when running inside full Supabase Local CLI
DO $$
BEGIN
  IF to_regclass('auth.identities') IS NOT NULL THEN
    INSERT INTO auth.identities (
      id,
      user_id,
      provider_id,
      identity_data,
      provider,
      last_sign_in_at,
      created_at,
      updated_at
    )
    SELECT
      u.id,
      u.id,
      u.id::text,
      jsonb_build_object(
        'sub', u.id::text,
        'email', u.email,
        'email_verified', true
      ),
      'email',
      u.created_at,
      u.created_at,
      u.updated_at
    FROM auth.users u
    ON CONFLICT DO NOTHING;
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 2. Synthetic Organizations
-- -----------------------------------------------------------------------------
INSERT INTO public.organizations (
  id,
  name,
  slug,
  base_currency,
  is_sandbox,
  created_by,
  created_at,
  updated_at
) VALUES
  (
    '22222222-2222-4222-8222-222222222201',
    'Redwood Crest Capital',
    'redwood-crest-capital',
    'USD',
    true,
    '11111111-1111-4111-8111-111111111101',
    '2026-01-10T09:00:00Z',
    '2026-01-10T09:00:00Z'
  ),
  (
    '22222222-2222-4222-8222-222222222202',
    'Solstice Municipal Partners',
    'solstice-municipal-partners',
    'USD',
    true,
    '11111111-1111-4111-8111-111111111103',
    '2026-01-12T10:00:00Z',
    '2026-01-12T10:00:00Z'
  ),
  (
    '22222222-2222-4222-8222-222222222203',
    'Kestrel Heritage Office',
    'kestrel-heritage-office',
    'EUR',
    false,
    '11111111-1111-4111-8111-111111111105',
    '2026-01-18T08:30:00Z',
    '2026-01-18T08:30:00Z'
  )
ON CONFLICT (id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 3. Synthetic Organization Memberships (`status = 'active'`)
-- -----------------------------------------------------------------------------
INSERT INTO public.organization_members (
  id,
  organization_id,
  user_id,
  email,
  role,
  status,
  display_name,
  invited_by,
  created_at,
  updated_at
) VALUES
  -- Redwood Crest Capital (`is_sandbox = true`)
  (
    '33333333-3333-4333-8333-333333333301',
    '22222222-2222-4222-8222-222222222201',
    '11111111-1111-4111-8111-111111111101',
    'elena.vance@redwoodcrest.example',
    'owner',
    'active',
    'Elena Vance',
    '11111111-1111-4111-8111-111111111101',
    '2026-01-10T09:00:00Z',
    '2026-01-10T09:00:00Z'
  ),
  (
    '33333333-3333-4333-8333-333333333302',
    '22222222-2222-4222-8222-222222222201',
    '11111111-1111-4111-8111-111111111102',
    'marcus.thorne@redwoodcrest.example',
    'admin',
    'active',
    'Marcus Thorne',
    '11111111-1111-4111-8111-111111111101',
    '2026-01-10T09:06:00Z',
    '2026-01-10T09:06:00Z'
  ),
  (
    '33333333-3333-4333-8333-333333333303',
    '22222222-2222-4222-8222-222222222201',
    '11111111-1111-4111-8111-111111111104',
    'claire.beaumont@borealisendowment.example',
    'external_lp',
    'active',
    'Claire Beaumont (Borealis University Endowment)',
    '11111111-1111-4111-8111-111111111102',
    '2026-01-14T11:15:00Z',
    '2026-01-14T11:15:00Z'
  ),

  -- Solstice Municipal Partners (`is_sandbox = true`, 4 active members)
  (
    '33333333-3333-4333-8333-333333333304',
    '22222222-2222-4222-8222-222222222202',
    '11111111-1111-4111-8111-111111111103',
    'priya.nair@solsticemunicipal.example',
    'owner',
    'active',
    'Priya Nair',
    '11111111-1111-4111-8111-111111111103',
    '2026-01-12T10:00:00Z',
    '2026-01-12T10:00:00Z'
  ),
  (
    '33333333-3333-4333-8333-333333333305',
    '22222222-2222-4222-8222-222222222202',
    '11111111-1111-4111-8111-111111111102',
    'marcus.thorne@redwoodcrest.example',
    'admin',
    'active',
    'Marcus Thorne',
    '11111111-1111-4111-8111-111111111103',
    '2026-01-12T10:15:00Z',
    '2026-01-12T10:15:00Z'
  ),
  (
    '33333333-3333-4333-8333-333333333306',
    '22222222-2222-4222-8222-222222222202',
    '11111111-1111-4111-8111-111111111101',
    'elena.vance@redwoodcrest.example',
    'deal_lead',
    'active',
    'Elena Vance',
    '11111111-1111-4111-8111-111111111103',
    '2026-01-13T14:20:00Z',
    '2026-01-13T14:20:00Z'
  ),
  (
    '33333333-3333-4333-8333-333333333307',
    '22222222-2222-4222-8222-222222222202',
    '11111111-1111-4111-8111-111111111104',
    'claire.beaumont@borealisendowment.example',
    'external_lp',
    'active',
    'Claire Beaumont (Borealis University Endowment)',
    '11111111-1111-4111-8111-111111111102',
    '2026-01-14T15:00:00Z',
    '2026-01-14T15:00:00Z'
  ),

  -- Kestrel Heritage Office (`is_sandbox = false`, isolated tenant)
  (
    '33333333-3333-4333-8333-333333333308',
    '22222222-2222-4222-8222-222222222203',
    '11111111-1111-4111-8111-111111111105',
    'henrik.lindqvist@kestrelheritage.example',
    'owner',
    'active',
    'Henrik Lindqvist',
    '11111111-1111-4111-8111-111111111105',
    '2026-01-18T08:30:00Z',
    '2026-01-18T08:30:00Z'
  )
ON CONFLICT (organization_id, user_id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 3b. Synthetic Pending Invitation (no `auth.users` account exists for this address)
-- -----------------------------------------------------------------------------
INSERT INTO public.organization_invitations (
  id,
  organization_id,
  email,
  role,
  invited_by,
  created_at,
  updated_at
) VALUES
  (
    '55555555-5555-4555-8555-555555555501',
    '22222222-2222-4222-8222-222222222203',
    'amara.osei@borealisendowment.example',
    'external_lp',
    '11111111-1111-4111-8111-111111111105',
    '2026-01-20T09:00:00Z',
    '2026-01-20T09:00:00Z'
  )
ON CONFLICT (organization_id, email) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 4. Synthetic Immutable Audit Log Entries
-- -----------------------------------------------------------------------------
INSERT INTO public.audit_logs (
  id,
  organization_id,
  actor_user_id,
  action,
  entity_type,
  entity_id,
  metadata,
  created_at,
  updated_at
) VALUES
  (
    '44444444-4444-4444-8444-444444444401',
    '22222222-2222-4222-8222-222222222201',
    '11111111-1111-4111-8111-111111111101',
    'organization.created',
    'organization',
    '22222222-2222-4222-8222-222222222201',
    '{"name":"Redwood Crest Capital","slug":"redwood-crest-capital","base_currency":"USD"}'::jsonb,
    '2026-01-10T09:00:00Z',
    '2026-01-10T09:00:00Z'
  ),
  (
    '44444444-4444-4444-8444-444444444405',
    '22222222-2222-4222-8222-222222222201',
    '11111111-1111-4111-8111-111111111102',
    'member.invited',
    'organization_invitation',
    '55555555-5555-4555-8555-555555555502',
    '{"email":"claire.beaumont@borealisendowment.example","role":"external_lp"}'::jsonb,
    '2026-01-14T11:00:00Z',
    '2026-01-14T11:00:00Z'
  ),
  (
    '44444444-4444-4444-8444-444444444402',
    '22222222-2222-4222-8222-222222222201',
    '11111111-1111-4111-8111-111111111104',
    'member.accepted',
    'organization_member',
    '33333333-3333-4333-8333-333333333303',
    '{"role":"external_lp","invitation_id":"55555555-5555-4555-8555-555555555502"}'::jsonb,
    '2026-01-14T11:15:00Z',
    '2026-01-14T11:15:00Z'
  ),
  (
    '44444444-4444-4444-8444-444444444403',
    '22222222-2222-4222-8222-222222222202',
    '11111111-1111-4111-8111-111111111103',
    'organization.created',
    'organization',
    '22222222-2222-4222-8222-222222222202',
    '{"name":"Solstice Municipal Partners","slug":"solstice-municipal-partners","base_currency":"USD"}'::jsonb,
    '2026-01-12T10:00:00Z',
    '2026-01-12T10:00:00Z'
  ),
  (
    '44444444-4444-4444-8444-444444444404',
    '22222222-2222-4222-8222-222222222203',
    '11111111-1111-4111-8111-111111111105',
    'organization.created',
    'organization',
    '22222222-2222-4222-8222-222222222203',
    '{"name":"Kestrel Heritage Office","slug":"kestrel-heritage-office","base_currency":"EUR"}'::jsonb,
    '2026-01-18T08:30:00Z',
    '2026-01-18T08:30:00Z'
  ),
  (
    '44444444-4444-4444-8444-444444444406',
    '22222222-2222-4222-8222-222222222203',
    '11111111-1111-4111-8111-111111111105',
    'member.invited',
    'organization_invitation',
    '55555555-5555-4555-8555-555555555501',
    '{"email":"amara.osei@borealisendowment.example","role":"external_lp"}'::jsonb,
    '2026-01-20T09:00:00Z',
    '2026-01-20T09:00:00Z'
  )
ON CONFLICT (id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 5. Synthetic Funds & LP CRM (Cycle 3)
-- -----------------------------------------------------------------------------
-- Sandbox rows can only be written here because this script runs as a direct
-- `postgres` session without a JWT (see `private.is_trusted_seed_session`).
-- Fixed UUIDs + `ON CONFLICT DO NOTHING` keep re-runs idempotent.
INSERT INTO public.funds (
  id, organization_id, name, strategy, vintage_year, currency, target_size_cents, hard_cap_cents, status,
  created_by, updated_by, created_at, updated_at
) VALUES
  ('66666666-6666-4666-8666-000000000101', '22222222-2222-4222-8222-222222222201', 'Redwood Crest Fund IV', 'buyout', 2026, 'USD', 75000000000, 90000000000, 'raising', '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('66666666-6666-4666-8666-000000000102', '22222222-2222-4222-8222-222222222201', 'Redwood Crest Growth Opportunities II', 'growth_equity', 2027, 'USD', 30000000000, NULL, 'planning', '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('66666666-6666-4666-8666-000000000103', '22222222-2222-4222-8222-222222222201', 'Redwood Crest Fund III', 'buyout', 2021, 'USD', 50000000000, 60000000000, 'closed', '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('66666666-6666-4666-8666-000000000201', '22222222-2222-4222-8222-222222222202', 'Solstice Infrastructure Income Fund I', 'infrastructure', 2026, 'USD', 40000000000, 45000000000, 'raising', '11111111-1111-4111-8111-111111111103', '11111111-1111-4111-8111-111111111103', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('66666666-6666-4666-8666-000000000301', '22222222-2222-4222-8222-222222222203', 'Kestrel Private Credit Fund II', 'private_credit', 2026, 'EUR', 25000000000, 30000000000, 'raising', '11111111-1111-4111-8111-111111111105', '11111111-1111-4111-8111-111111111105', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('66666666-6666-4666-8666-000000000302', '22222222-2222-4222-8222-222222222203', 'Kestrel Real Assets Fund I', 'real_estate', NULL, 'EUR', 15000000000, NULL, 'planning', '11111111-1111-4111-8111-111111111105', '11111111-1111-4111-8111-111111111105', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z')
ON CONFLICT DO NOTHING;

INSERT INTO public.lp_institutions (
  id, organization_id, name, institution_type, country_code, mandate_strategies,
  check_size_currency, check_size_min_cents, check_size_max_cents, archived_at, archived_by,
  created_by, updated_by, created_at, updated_at
) VALUES
  ('77777777-7777-4777-8777-000000000101', '22222222-2222-4222-8222-222222222201', 'Borealis University Endowment', 'endowment', 'US', '{buyout,venture_capital}',
   'USD', 1000000000, 4000000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000102', '22222222-2222-4222-8222-222222222201', 'Meridian Teachers Pension Trust', 'public_pension', 'US', '{buyout,private_credit,infrastructure}',
   'USD', 2500000000, 15000000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000103', '22222222-2222-4222-8222-222222222201', 'Ashgrove Family Office', 'family_office', 'CH', '{venture_capital,growth_equity}',
   'USD', 200000000, 1000000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000104', '22222222-2222-4222-8222-222222222201', 'Bluefin Harbour Insurance Group', 'insurance_company', 'GB', '{private_credit,infrastructure}',
   'GBP', 1500000000, 6000000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000105', '22222222-2222-4222-8222-222222222201', 'Cinderpeak Firefighters Retirement System', 'public_pension', 'US', '{buyout,real_estate}',
   'USD', 2000000000, 7500000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000106', '22222222-2222-4222-8222-222222222201', 'Copperline Community Foundation', 'foundation', 'US', '{secondaries,fund_of_funds}',
   'USD', 300000000, 1500000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000107', '22222222-2222-4222-8222-222222222201', 'Dunmore Sovereign Reserve Authority', 'sovereign_wealth_fund', 'SG', '{buyout,infrastructure,real_estate}',
   'USD', 10000000000, 50000000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000108', '22222222-2222-4222-8222-222222222201', 'Eastvale Corporate Retirement Plan', 'corporate_pension', 'CA', '{private_credit}',
   'USD', 1000000000, NULL, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000109', '22222222-2222-4222-8222-222222222201', 'Fernwood College Endowment', 'endowment', 'US', '{venture_capital}',
   'USD', NULL, 800000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000110', '22222222-2222-4222-8222-222222222201', 'Glasswater Outsourced Investment Office', 'outsourced_cio', 'US', '{buyout,growth_equity,secondaries}',
   'USD', 500000000, 3500000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000111', '22222222-2222-4222-8222-222222222201', 'Halcyon Mutual Assurance', 'insurance_company', 'NL', '{private_credit,real_estate}',
   'EUR', 2000000000, 8000000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000112', '22222222-2222-4222-8222-222222222201', 'Ironbark Superannuation Collective', 'public_pension', 'AU', '{infrastructure,natural_resources}',
   'USD', 5000000000, 20000000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000113', '22222222-2222-4222-8222-222222222201', 'Juniper Vale Heritage Trust', 'family_office', 'GB', '{special_situations}',
   'GBP', 500000000, 2000000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000114', '22222222-2222-4222-8222-222222222201', 'Kingsmere Bancorp Principal Investments', 'bank', 'US', '{buyout}',
   'USD', 1500000000, 5000000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000115', '22222222-2222-4222-8222-222222222201', 'Larkspur Medical Foundation', 'foundation', 'US', '{growth_equity,venture_capital}',
   NULL, NULL, NULL, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000116', '22222222-2222-4222-8222-222222222201', 'Marlowe Fund Partners', 'fund_of_funds', 'FR', '{fund_of_funds,secondaries}',
   'EUR', 1000000000, 4500000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000117', '22222222-2222-4222-8222-222222222201', 'Northgate Municipal Employees Fund', 'public_pension', 'US', '{buyout,private_credit}',
   'USD', 3000000000, 10000000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000118', '22222222-2222-4222-8222-222222222201', 'Oakhurst Legacy Office', 'family_office', 'US', '{}',
   NULL, NULL, NULL, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000119', '22222222-2222-4222-8222-222222222201', 'Pinecrest Polytechnic Endowment', 'endowment', 'CA', '{venture_capital,buyout}',
   'USD', 500000000, 2500000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000120', '22222222-2222-4222-8222-222222222201', 'Quillon Reinsurance Holdings', 'insurance_company', 'DE', '{infrastructure}',
   'EUR', 2500000000, NULL, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000121', '22222222-2222-4222-8222-222222222201', 'Rivermark State Investment Council', 'sovereign_wealth_fund', 'AE', '{buyout,growth_equity,infrastructure}',
   'USD', 7500000000, 30000000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000122', '22222222-2222-4222-8222-222222222201', 'Saltmarsh Pension Cooperative', 'corporate_pension', 'DK', '{real_estate,natural_resources}',
   'EUR', NULL, 4000000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000123', '22222222-2222-4222-8222-222222222201', 'Thistlewood Charitable Foundation', 'foundation', 'GB', '{secondaries}',
   'GBP', 200000000, 1200000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000124', '22222222-2222-4222-8222-222222222201', 'Umbra Peak Capital Allocators', 'fund_of_funds', 'US', '{venture_capital,fund_of_funds}',
   'USD', 500000000, 3000000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000125', '22222222-2222-4222-8222-222222222201', 'Valecroft Actuaries Retirement Trust', 'corporate_pension', 'GB', '{private_credit,secondaries}',
   'GBP', 1000000000, 3500000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000126', '22222222-2222-4222-8222-222222222201', 'Westerly Islands Development Fund', 'sovereign_wealth_fund', 'NO', '{natural_resources,infrastructure}',
   'USD', 4000000000, 12000000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000127', '22222222-2222-4222-8222-222222222201', 'Yarrow Institute Endowment', 'endowment', 'US', '{special_situations,private_credit}',
   'USD', 800000000, 2200000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000128', '22222222-2222-4222-8222-222222222201', 'Zephyr Lane Advisory Trust', 'other', 'IE', '{real_estate}',
   'EUR', 300000000, 1800000000, NULL, NULL, '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000190', '22222222-2222-4222-8222-222222222201', 'Hollowbrook Pension Scheme', 'corporate_pension', 'GB', '{buyout}',
   'GBP', 500000000, 2500000000, '2026-03-01T09:00:00Z', '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000201', '22222222-2222-4222-8222-222222222202', 'Prairie Gate Public Employees Fund', 'public_pension', 'US', '{infrastructure,private_credit}',
   'USD', 2500000000, 9000000000, NULL, NULL, '11111111-1111-4111-8111-111111111103', '11111111-1111-4111-8111-111111111103', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000202', '22222222-2222-4222-8222-222222222202', 'Cobblestone Arts Foundation', 'foundation', 'US', '{real_estate}',
   'USD', 200000000, 900000000, NULL, NULL, '11111111-1111-4111-8111-111111111103', '11111111-1111-4111-8111-111111111103', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000203', '22222222-2222-4222-8222-222222222202', 'Sablewood Family Holdings', 'family_office', 'US', '{infrastructure}',
   NULL, NULL, NULL, NULL, NULL, '11111111-1111-4111-8111-111111111103', '11111111-1111-4111-8111-111111111103', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000301', '22222222-2222-4222-8222-222222222203', 'Aurelia Nordic Pension Union', 'public_pension', 'SE', '{private_credit,infrastructure}',
   'EUR', 1000000000, 5000000000, NULL, NULL, '11111111-1111-4111-8111-111111111105', '11111111-1111-4111-8111-111111111105', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000302', '22222222-2222-4222-8222-222222222203', 'Birchfield University Endowment', 'endowment', 'GB', '{private_credit}',
   'GBP', 500000000, 2000000000, NULL, NULL, '11111111-1111-4111-8111-111111111105', '11111111-1111-4111-8111-111111111105', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000303', '22222222-2222-4222-8222-222222222203', 'Castellan Atlantic Insurance', 'insurance_company', 'US', '{private_credit,real_estate}',
   'USD', 2000000000, 6000000000, NULL, NULL, '11111111-1111-4111-8111-111111111105', '11111111-1111-4111-8111-111111111105', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000304', '22222222-2222-4222-8222-222222222203', 'Drystone Family Office', 'family_office', 'AT', '{real_estate}',
   'EUR', 500000000, NULL, NULL, NULL, '11111111-1111-4111-8111-111111111105', '11111111-1111-4111-8111-111111111105', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000305', '22222222-2222-4222-8222-222222222203', 'Elmhaven Foundation', 'foundation', 'BE', '{private_credit}',
   'EUR', NULL, 1500000000, NULL, NULL, '11111111-1111-4111-8111-111111111105', '11111111-1111-4111-8111-111111111105', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000306', '22222222-2222-4222-8222-222222222203', 'Foxglove Retirement Cooperative', 'corporate_pension', 'NL', '{secondaries}',
   NULL, NULL, NULL, NULL, NULL, '11111111-1111-4111-8111-111111111105', '11111111-1111-4111-8111-111111111105', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z'),
  ('77777777-7777-4777-8777-000000000307', '22222222-2222-4222-8222-222222222203', 'Greycliff Savings Bank', 'bank', 'DE', '{private_credit}',
   'EUR', 1500000000, 3000000000, '2026-03-01T09:00:00Z', '11111111-1111-4111-8111-111111111105', '11111111-1111-4111-8111-111111111105', '11111111-1111-4111-8111-111111111105', '2026-02-02T09:00:00Z', '2026-02-02T09:00:00Z')
ON CONFLICT DO NOTHING;

-- `WHERE NOT EXISTS` (not only ON CONFLICT): BEFORE INSERT triggers run before conflict
-- detection, so a re-run must not even attempt an existing primary contact.
INSERT INTO public.lp_contacts (
  id, organization_id, lp_institution_id, full_name, title, email, phone, is_primary,
  archived_at, archived_by, created_by, updated_by, created_at, updated_at
)
SELECT
  v.id::uuid, v.organization_id::uuid, v.lp_institution_id::uuid, v.full_name, v.title, v.email, v.phone,
  v.is_primary, v.archived_at::timestamptz, v.archived_by::uuid, v.actor::uuid, v.actor::uuid,
  '2026-02-02T09:00:00Z'::timestamptz, '2026-02-02T09:00:00Z'::timestamptz
FROM (VALUES
  ('88888888-8888-4888-8888-000000000101', '22222222-2222-4222-8222-222222222201', '77777777-7777-4777-8777-000000000101', 'Maren Holloway', 'Director of Private Investments', 'maren.holloway@borealisendowment.example', '+1 (555) 010-1001', true, NULL, NULL, '11111111-1111-4111-8111-111111111101'),
  ('88888888-8888-4888-8888-000000000102', '22222222-2222-4222-8222-222222222201', '77777777-7777-4777-8777-000000000101', 'Tobias Renner', 'Investment Analyst', 'tobias.renner@borealisendowment.example', NULL, false, NULL, NULL, '11111111-1111-4111-8111-111111111101'),
  ('88888888-8888-4888-8888-000000000103', '22222222-2222-4222-8222-222222222201', '77777777-7777-4777-8777-000000000102', 'Ines Harrow', 'Head of Alternatives', 'ines.harrow@meridianpension.example', '+1 (555) 010-1002', true, NULL, NULL, '11111111-1111-4111-8111-111111111101'),
  ('88888888-8888-4888-8888-000000000104', '22222222-2222-4222-8222-222222222201', '77777777-7777-4777-8777-000000000103', 'Lucien Ashgrove', 'Principal', 'lucien@ashgroveoffice.example', NULL, true, NULL, NULL, '11111111-1111-4111-8111-111111111101'),
  ('88888888-8888-4888-8888-000000000105', '22222222-2222-4222-8222-222222222201', '77777777-7777-4777-8777-000000000107', 'Mei Dunmore-Tan', 'Portfolio Director', 'mei.tan@dunmorereserve.example', '+65 5550 1003', true, NULL, NULL, '11111111-1111-4111-8111-111111111101'),
  ('88888888-8888-4888-8888-000000000106', '22222222-2222-4222-8222-222222222201', '77777777-7777-4777-8777-000000000107', 'Rafael Quint', 'Former Associate', 'rafael.quint@dunmorereserve.example', NULL, false, '2026-03-01T09:00:00Z', '11111111-1111-4111-8111-111111111101', '11111111-1111-4111-8111-111111111101'),
  ('88888888-8888-4888-8888-000000000201', '22222222-2222-4222-8222-222222222202', '77777777-7777-4777-8777-000000000201', 'Dana Whitlock', 'Chief Investment Officer', 'dana.whitlock@prairiegatefund.example', '+1 (555) 010-2001', true, NULL, NULL, '11111111-1111-4111-8111-111111111103'),
  ('88888888-8888-4888-8888-000000000202', '22222222-2222-4222-8222-222222222202', '77777777-7777-4777-8777-000000000202', 'Theo Marsh', 'Program Officer', 'theo.marsh@cobblestonearts.example', NULL, false, NULL, NULL, '11111111-1111-4111-8111-111111111103'),
  ('88888888-8888-4888-8888-000000000301', '22222222-2222-4222-8222-222222222203', '77777777-7777-4777-8777-000000000301', 'Sigrid Aurell', 'Senior Portfolio Manager', 'sigrid.aurell@aurelianordic.example', '+46 8 555 0301', true, NULL, NULL, '11111111-1111-4111-8111-111111111105'),
  ('88888888-8888-4888-8888-000000000302', '22222222-2222-4222-8222-222222222203', '77777777-7777-4777-8777-000000000301', 'Jonas Pihl', 'Analyst', 'jonas.pihl@aurelianordic.example', NULL, false, NULL, NULL, '11111111-1111-4111-8111-111111111105'),
  ('88888888-8888-4888-8888-000000000303', '22222222-2222-4222-8222-222222222203', '77777777-7777-4777-8777-000000000302', 'Imogen Birch', 'Investment Officer', 'imogen.birch@birchfield.example', NULL, true, NULL, NULL, '11111111-1111-4111-8111-111111111105'),
  ('88888888-8888-4888-8888-000000000304', '22222222-2222-4222-8222-222222222203', '77777777-7777-4777-8777-000000000303', 'Marco Castell', 'Managing Director', 'marco.castell@castellanatlantic.example', '+1 (555) 010-3004', true, NULL, NULL, '11111111-1111-4111-8111-111111111105')
) AS v (id, organization_id, lp_institution_id, full_name, title, email, phone, is_primary, archived_at, archived_by, actor)
WHERE NOT EXISTS (SELECT 1 FROM public.lp_contacts c WHERE c.id = v.id::uuid)
  AND EXISTS (
    SELECT 1 FROM public.lp_institutions i
    WHERE i.id = v.lp_institution_id::uuid
      AND i.organization_id = v.organization_id::uuid
      AND i.archived_at IS NULL
  )
ON CONFLICT DO NOTHING;
