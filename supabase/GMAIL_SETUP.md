# Gmail API setup for JCIN UNIBEN TOYP

The platform sends mail from the official mailbox `jcinuniben@gmail.com`. OAuth credentials and refresh tokens must remain in Supabase Edge Function secrets and must never be placed in frontend code or committed to Git.

## Required Google Cloud configuration

1. Select or create the Google Cloud project owned by the organization.
2. Enable the Gmail API.
3. Configure the OAuth consent screen for the organization and add the authorized administrators as test users while the app is in testing.
4. Create an OAuth 2.0 **Web application** client.
5. Request only `https://www.googleapis.com/auth/gmail.send` for outbound email.
6. Add the eventual Supabase OAuth callback URL as an authorized redirect URI.

## Supabase Edge Function secrets

Set these using the Supabase Dashboard (Project Settings → Edge Functions → Secrets) or the Supabase CLI. Never commit actual values.

- `GMAIL_CLIENT_ID`
- `GMAIL_CLIENT_SECRET`
- `GMAIL_REFRESH_TOKEN` (obtained after the mailbox owner approves OAuth)
- `GMAIL_SENDER_EMAIL=jcinuniben@gmail.com`
- `GMAIL_TEST_RECIPIENTS` (comma-separated approved test recipients)
- Existing Supabase-provided `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY`

## Functions

- `test-email`: sends a fixed test message to an approved test recipient; administrator authentication is required.
- `send-platform-email`: authenticated server-side email service for authorized platform workflows.

Both functions require administrator authorization and keep Gmail tokens server-side. The test function never accepts arbitrary subject/body content, so test messages cannot be confused with nominee campaigns.

## Current implementation status

These source files are committed to the development branch only. They are not deployed to the production Supabase project. The OAuth authorization/callback flow and the replacement of Supabase Auth's built-in invitation email delivery must be completed before the platform's nominee email workflows are switched over.
