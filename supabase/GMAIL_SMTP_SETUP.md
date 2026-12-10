# Gmail SMTP setup for JCIN UNIBEN TOYP

The platform sends email through the organization's Gmail account using SMTP from Supabase Edge Functions. Credentials must remain in Supabase Edge Function secrets and must never be placed in frontend code or committed to Git.

## Supabase Edge Function secrets

Required:
- \`SMTP_HOST=smtp.gmail.com\`
- \`SMTP_PORT=465\`
- \`SMTP_USER\` — the organization's full Gmail address
- \`SMTP_PASSWORD\` — the Google App Password (not the normal Gmail password)
- \`SMTP_FROM_EMAIL\` — must match \`SMTP_USER\`

Supabase-provided \`SUPABASE_URL\`, \`SUPABASE_ANON_KEY\`, and \`SUPABASE_SERVICE_ROLE_KEY\` are also used for administrator authorization.

## SMTP transport

- Host: \`smtp.gmail.com\`
- Port: \`465\`
- Encryption: implicit SSL/TLS
- Authentication: Gmail address + Google App Password

Supabase Edge Functions block outbound connections on ports 25 and 587. Port 465 is not listed among those blocked ports. Verify connectivity with a test send before relying on it.

## Functions

- \`test-email\`: requires administrator authentication and always sends a fixed test message to \`SMTP_USER\`. The request cannot change the recipient, so it cannot be used to send a test message to a nominee.
- \`send-platform-email\`: requires administrator authentication, validates the recipient and message size, and sends through the configured Gmail account.

Both functions use the shared server-side SMTP helper. The App Password is never exposed to the browser.

## Safety and rollout

- These changes are for the development branches only.
- Do not deploy functions to the connected Supabase project until the implementation has been reviewed and the user explicitly approves deployment.
- Do not run nominee campaigns as part of connection testing.
- Gmail has account-specific sending limits and anti-abuse protections. For large campaigns, use a dedicated organizational account and send in controlled batches.
- Keep the old Resend secret temporarily until Gmail SMTP has been tested successfully. The updated functions no longer read it.
