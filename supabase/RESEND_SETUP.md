# Resend email setup for JCIN UNIBEN TOYP

The platform sends email through Resend from Supabase Edge Functions. The Resend API key must remain in Supabase Edge Function secrets and must never be placed in frontend code or committed to Git.

## Supabase Edge Function secrets

Required:
- `RESEND_API_KEY`
- `RESEND_TEST_RECIPIENTS` — comma-separated allowlist of approved test inboxes

Optional:
- `RESEND_FROM_EMAIL` — defaults to `JCIN UNIBEN TOYP <onboarding@resend.dev>` for initial testing. Replace this with a sender on a verified organization-owned domain before production email campaigns.

Existing Supabase-provided `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` are also required for administrator authorization.

## Functions

- `test-email`: sends a fixed test message only to addresses explicitly listed in `RESEND_TEST_RECIPIENTS`. It fails closed when the allowlist is missing. Administrator authentication is required.
- `send-platform-email`: authenticated server-side email service for authorized platform workflows.

Both functions use Resend's Email API and keep the API key server-side. The test function never accepts a custom subject or body, so test messages cannot be confused with nominee campaigns.

## Testing and production

Resend's `onboarding@resend.dev` sender is for testing and is restricted to the Resend account's own email address. Sending to nominees or other recipients requires a domain verified in Resend and a sender address on that domain.

The current changes are for development branches only. Do not deploy or use real nominee campaigns until the sender domain is verified and the invitation workflow migration has been reviewed and tested.
