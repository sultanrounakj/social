# Google Play readiness audit

Audit date: 20 December 2026  
Application: Tejoc (`com.tejoc.app`)  
Operator: Rdelab Technologies Private Limited

## Route audit

| Route | Before implementation | Final local check | Action / result |
|---|---|---|---|
| `/privacy` | Present, but said the full policy was coming soon | HTTP 200 in local Playwright smoke test and production audit | Replaced with current data, processor, retention, AI, referral, and deletion disclosures |
| `/terms` | Present, but said the full terms were coming soon | HTTP 200 in local Playwright smoke test and production audit | Added eligibility, conduct, moderation, AI, referral, and account closure terms |
| `/support` | Present, no FAQ | HTTP 200 in local Playwright smoke test and production audit | Added FAQ and links to policies, guidelines, and deletion instructions |
| `/delete-account` | Missing | Local HTTP 200; production HTTP 404 | Added public deletion steps and retention summary; production deployment is still required |
| `/account/delete` | Missing | Local HTTP 301 to `/delete-account` | Added permanent alias; production deployment is still required |
| `/community-guidelines` | Missing | Local HTTP 200; production HTTP 404 | Added safety, reporting, blocking, and moderation guidance; production deployment is still required |
| `www.tejoc.com` | Not verified | DNS resolution failed in production audit | Configure the `www` DNS record and verify HTTPS/canonical redirects |

The pre-change HTTP probe returned `000` for each route because no local dev server was running; it was not treated as an application response. Final status codes are asserted by `tests/e2e/footer-pages.spec.ts`.

## Platform audit

| Area | Finding | Status |
|---|---|---|
| Age gate | No age confirmation existed in the signup UI or Edge Function | Fixed in local source: required 18+ attestation in the client and server-side signup validation; deploy the updated `signup` function before relying on server enforcement. No date of birth collected |
| Support and deletion | In-app deletion existed; no public deletion instructions | Fixed: public instructions and `/account/delete` alias |
| Moderation | Post/comment reporting and block/mute controls existed | Existing controls retained; community guidelines now explain them |
| Notifications | Browser Web Push/VAPID existed; no native FCM plugin or delivery | Native plugin, token registration and FCM delivery path added; requires Firebase/Supabase owner setup and real-device validation |
| Sharing | Web Share API existed | Capacitor Share added for Android; web share and fallbacks retained |
| Media | HTML file pickers and WebView voice recording existed | `RECORD_AUDIO` declared; no camera/storage/location permissions added. Android picker/microphone behavior still needs device testing |
| Offline | Offline page and service worker existed | Retained; Tejoc cache version bumped and old cache namespace is removed on activation |
| Back navigation | No explicit Android back-button handling | Capacitor Android back listener added; device validation remains |
| Billing | No consumer checkout, billing SDK, or purchase flow found. Admin AI provider cost reporting is admin-only | No Android-only pricing/purchase surface found; stale roadmap banner hidden in Android |
| Deep links | No verified Android App Link or `assetlinks.json` | Optional; do not advertise verified links until release signing fingerprints and domain association are configured |
| Android identity | Namespace/application ID already `com.tejoc.app`; app label already Tejoc; min SDK 26 | Preserved; version name set to `1.0.0`, compile/target API set to 36 |
| SDK / Java availability | Android SDK Platform 36 and build-tools 36.0.0 are installed; system `java` cannot start | Validated the local JDK archive; `bundleRelease` and `assembleRelease` both pass against API 36 |
| Production database access | RLS enabled on all 73 public tables; no anonymous write policies found. 46 Storage object policies; avatars are the only public bucket | Read-only CLI audit; no schema or data changes made |
| Referral schema | Referral tables, constraints, policy, triggers, and helper functions exist in production, but migration history does not record the migration | Native-push migration moved to `20261220020000` to remove the local duplicate version. Reconcile remote referral migration history before any future `db push`; do not reapply referral DDL blindly |
| Native push in production | FCM secret names configured; local Firebase config matches project `tejoc-app` and package `com.tejoc.app`. Production token table and registration function are absent | Local `send-push` and `save-native-push-token` changes are not deployed. Apply and verify the migration before deploying either function; delivery is not yet verified |
| Supabase Auth URLs | Could not be verified using CLI read-only checks | Owner must verify Site URL and redirect allowlist in Supabase Dashboard |
| Firebase configuration | Ignored local `google-services.json` exists and matches Firebase project `tejoc-app` and package `com.tejoc.app` | `processReleaseGoogleServices` passes. File and service-account credentials remain untracked and were not printed |
| Release signing | Local unsigned AAB/APK builds pass; APK package ID is verified as `com.tejoc.app` | AAB signature check confirms it is unsigned. Generate the signed release with the existing keystore and owner-held credentials |
| Store listing materials | No Play listing pack or store screenshot set existed | Listing, data-safety, launch docs, icon, feature graphic, and six mockup screenshots added; replace screenshot mockups with device captures before submission |
| Reviewer account | No reviewer account or credentials were supplied | Not created. Local-only access template provided; owner must create a dedicated account and store credentials outside Git |

## Important verification boundary

The current Astro check has 0 errors and 0 warnings (6 hints); the production build and Capacitor sync pass. The 24 targeted landing, onboarding, PWA, blog, signup, and legal-route Playwright tests pass. The full 91-test suite finished 89/91 with two shared-shell layout tests timing out under suite load; both passed when rerun in isolation. Keep the full-suite result as a release caveat rather than claiming it is green. During an earlier admin E2E run, the health-page test submitted a sanitized Sentry test event (likely twice); the test now avoids the sending control. These checks do not prove that production Supabase migrations are applied, FCM delivery works, Play Console forms are accurate, or Google Play accepts the listing. The `www` DNS and two missing production routes require owner-side DNS/deployment fixes. See [`play-store-launch.md`](./play-store-launch.md) for owner actions.
