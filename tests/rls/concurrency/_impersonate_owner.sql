-- Included by the session scripts (\ir). Impersonates the fixture owner exactly like the PGlite
-- harness does: SET LOCAL ROLE authenticated + transaction-local JWT settings.
-- Must be executed INSIDE an open transaction (BEGIN already issued).
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.role', 'authenticated', true),
       set_config('request.jwt.claim.sub', '99999999-9999-4999-8999-9999999999c1', true),
       set_config('request.jwt.claims',
                  '{"sub":"99999999-9999-4999-8999-9999999999c1","role":"authenticated","aud":"authenticated"}',
                  true);
