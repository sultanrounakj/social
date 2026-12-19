# Error monitoring

Tejoc uses Sentry for browser and Cloudflare SSR errors, plus Supabase Edge Function errors.
Monitoring is disabled at runtime until the relevant DSNs are configured.

## Configure the frontend

Set these in Cloudflare Workers Builds:

- `PUBLIC_SENTRY_DSN`: the public Sentry DSN embedded for browser and SSR runtime reporting.
- `SENTRY_AUTH_TOKEN`: a secret build variable used only to create releases and upload source
  maps. Never expose it with a `PUBLIC_` prefix.
- `SENTRY_ORG` and `SENTRY_PROJECT`: the Sentry organization and project slugs used for uploads.
- `PUBLIC_SENTRY_DASHBOARD_URL`: optional HTTPS link to the Sentry project, shown on
  `/admin/health` to authorized administrators.

The client and server initializers skip `Sentry.init` when `PUBLIC_SENTRY_DSN` is unset. Events
are sanitized before sending; user identity, request details, breadcrumbs, and exception text
are removed.

## Configure Edge Functions

Set `SENTRY_DSN` as a Supabase Edge Function secret using the Supabase Dashboard or CLI.
Missing or invalid Sentry configuration does not prevent functions from running. The function
reporter sends sanitized exceptions tagged with the function, action, and HTTP status. User IDs
are written only to Supabase Function logs and are not attached to Sentry events.

## Verify monitoring

After deploying the frontend and Edge Functions with their DSNs configured, sign in as an
administrator and open `/admin/health`. Use **Send test error**, then confirm the test event
appears in the linked Sentry project. The page also checks Supabase database access and the
Realtime channel connection.
