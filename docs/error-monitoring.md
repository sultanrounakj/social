# Error monitoring

iConi uses the Sentry browser SDK for static Astro pages and the Sentry Deno SDK for the
`social-write` and `ai-mates-chat` Edge Functions. Monitoring is disabled until the relevant
DSNs are configured.

## Configure the frontend

Set these variables in the frontend build environment:

- `PUBLIC_SENTRY_DSN`: the Sentry project DSN for the browser.
- `PUBLIC_SENTRY_DASHBOARD_URL`: optional HTTPS link to the Sentry project, shown on
  `/admin/health` to authorized administrators.

The browser reporter removes request details, user identity, breadcrumbs, and exception text
before sending events. No Sentry auth token or source-map upload is configured.

## Configure Edge Functions

Set `SENTRY_DSN` as a Supabase Edge Function secret using the Supabase Dashboard or CLI.
The function reporter sends sanitized exceptions tagged with the function, action, and HTTP
status. User IDs are written only to Supabase Function logs and are not attached to Sentry
events.

## Verify monitoring

After deploying the frontend and Edge Functions with their DSNs configured, sign in as an
administrator and open `/admin/health`. Use **Send test error**, then confirm the test event
appears in the linked Sentry project. The page also checks Supabase database access and the
Realtime channel connection.
