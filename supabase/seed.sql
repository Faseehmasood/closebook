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
