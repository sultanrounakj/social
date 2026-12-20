# Google Play launch checklist

Application ID: `com.tejoc.app`  
Version name: `1.0.0`  
Current version code: `1`  
Operator: Rdelab Technologies Private Limited  
Support: `hello@tejoc.com`

## Readiness status

| Requirement | Status | Notes |
|---|---|---|
| Public Privacy Policy and Terms | Source ready; production partially verified | `/privacy`, `/terms`, `/support`, `/robots.txt`, `/sitemap-index.xml`, and `/manifest.webmanifest` returned 200 in the production audit |
| Public deletion instructions | Production blocker | `/delete-account` returned 404; deploy the current source route and verify it publicly |
| Community Guidelines | Production blocker | `/community-guidelines` returned 404; deploy the current source route and verify it publicly |
| 18+ eligibility | Implemented in local source | Signup checkbox and Edge Function check; deploy the updated `signup` function before relying on the server-side gate. No DOB is collected |
| App identity | Ready in source | `com.tejoc.app`, label Tejoc, version name `1.0.0` |
| Android compile/target SDK | Configured to API 36 | Release AAB and APK builds passed with the validated local JDK; resolved package ID is `com.tejoc.app`. A local Android device/emulator was not connected |
| Browser push | Existing | VAPID/Web Push remains supported |
| Native FCM | Local code/config present; production path incomplete | Local Firebase config matches project `tejoc-app` and package `com.tejoc.app`; production `native_push_tokens` table and `save-native-push-token` function are absent. FCM secret names exist, but delivery is unverified |
| Android sharing and back button | Implemented in source | Verify on Android device after `npx cap sync android` |
| Media and microphone permissions | Manifest updated | File picker and microphone behavior still require device verification; no camera, storage, or location permission added |
| Offline and safe areas | Implemented in source | Service-worker caches bumped; verify with Android device/network-off testing |
| App Links | Optional / not configured | Add `assetlinks.json` and verified host filters only after confirming the final signing certificate fingerprint |
| Store screenshots | Draft placeholders | Six mockups are included; replace with real device captures before submission |
| Signed AAB | Founder action | Unsigned AAB/APK builds exist under ignored `android/app/build/outputs/`; the AAB signature check confirms it is unsigned. Sign with the existing keystore in Android Studio or with owner-provided local Gradle credentials |
| Play Console / reviewer account | Founder action | Requires account owner access; no external account or credentials were created |
| Closed testing | Founder action | For accounts subject to the current requirement, recruit at least 12 testers who remain opted in for 14 consecutive days before applying for production access; confirm the exact requirement in this Play Console |
| Canonical domain | Production blocker | `www.tejoc.com` failed DNS resolution in the production audit; configure DNS and verify HTTPS/canonical redirects |

## Supabase production status and deployment boundary

- Production audit found RLS enabled on all 73 public tables and no anonymous write policies. Storage has 46 object policies; only avatars are public.
- The production referral tables, constraints, policy, triggers, and helper functions exist, but the corresponding migration is not recorded as applied. The native-push migration was moved to version `20261220020000` to remove a local duplicate version; reconcile the remote referral migration history before any `db push`. Do not reapply referral DDL blindly.
- The native-push migration is not applied in production, and the token table and `save-native-push-token` function are absent. Do not deploy push functions until the migration is applied and verified.
- The local `signup` and `send-push` Edge Function changes have not been deployed. Review and deploy them through the owner-controlled release process; deploy `save-native-push-token` only after its table exists.
- Supabase Auth Site URL and redirect allowlist could not be verified using CLI read-only checks; verify them in the Dashboard.
- No production migration or Edge Function deployment was performed during this audit. Preserve the existing VAPID settings for browser push.
- The local ignored `android/app/google-services.json` matches Firebase project `tejoc-app` and package `com.tejoc.app`. Secret names are configured, but never print or expose secret values. Test token registration, delivery, preferences, block/mute filtering, notification taps, and token removal after owner-controlled deployment.

## Build and signing

Current verification: `npx astro check` reports 0 errors and 0 warnings (6 hints); `npm run build`, `npx cap sync android`, release `bundleRelease`, and `assembleRelease` pass. The unsigned APK reports `com.tejoc.app`, version code `1`, version name `1.0.0`, and API 36. The 24 targeted landing/onboarding/PWA/blog/signup/legal-route Playwright tests pass. The full 91-test suite finished 89/91 with two shared-shell layout tests timing out under suite load; both passed when rerun in isolation. Do not call the full suite green until those load-sensitive timeouts are resolved. An earlier admin E2E run submitted a sanitized Sentry test event (likely twice); the health-page test now avoids the sending control. No emulator/device was available for hands-on validation.

1. Re-run `npm run build`, then `npx cap sync android` after any web/native changes.
2. Confirm Gradle resolves `namespace` and `applicationId` as `com.tejoc.app`, `versionCode` as `1` for the first release, and `versionName` as `1.0.0`.
3. To let Gradle sign locally, provide these values using the user's environment or `~/.gradle/gradle.properties` only:
   - `tejocReleaseKeystoreFile` / `TEJOC_RELEASE_KEYSTORE_FILE`
   - `tejocReleaseKeyAlias` / `TEJOC_RELEASE_KEY_ALIAS` (alias is `tejoc`)
   - `tejocReleaseStorePassword` / `TEJOC_RELEASE_STORE_PASSWORD`
   - `tejocReleaseKeyPassword` / `TEJOC_RELEASE_KEY_PASSWORD`
4. Generate a signed Android App Bundle (`.aab`) in Android Studio with the existing keystore or run `./gradlew :app:bundleRelease` after providing local signing values. Do not add signing passwords to the repository.
5. Verify the signed artifact's application ID with Android Studio or `apkanalyzer manifest application-id <artifact>`. It must be `com.tejoc.app`.
6. Test install/update, login and confirmation redirects, native share, Android back navigation, notifications, photo/video picker, microphone recording, and offline behavior on supported devices.
7. Testers using the old `in.iconi.app` APK must uninstall it before installing `com.tejoc.app`; the changed package ID does not support an in-place upgrade.

## Listing, policy, and account setup

- Review [`play-store-listing.md`](./play-store-listing.md) and [`play-store-data-safety.md`](./play-store-data-safety.md); confirm every claim and answer in Play Console.
- Upload `store-assets/icon-512.png` and `store-assets/feature-graphic-1024x500.png`; replace all six screenshot mockups with genuine screenshots from the production-candidate build.
- Create a dedicated verified reviewer account with safe demo content. Store its email/password only in the ignored local file `docs/play-store-review-access.local.md` or a password manager. The local template is intentionally blank because credentials were not provided and no account was created.
- Set Play listing support email to `hello@tejoc.com` and the privacy URL to `https://tejoc.com/privacy`.
- Complete the content rating, target-audience, Data safety, user-generated content, AI-generated content, and account-deletion declarations.
- Confirm any current closed-testing requirements in the Play Console for this developer account.

## Owner-only external configuration

- **Supabase Auth:** Site URL `https://tejoc.com`; allow `https://tejoc.com/**` and `https://www.tejoc.com/**` redirect URLs. Keep old-domain redirects temporarily if the 301 transition is still active.
- **Cloudflare:** Attach `tejoc.com` and `www.tejoc.com`, verify HTTPS, and keep `iconi.in` redirects/DNS until the old-domain 301 has been confirmed.
- **Resend:** Verify the `tejoc.com` sender domain and check the production sender address.
- **Firebase:** Configure the Android package, download the private local `google-services.json`, enable FCM, configure the Supabase secret, and test delivery.
- **Search Console:** Verify the Tejoc domain property and submit the current sitemap after production release.
- **Social accounts:** Reserve/use `@tejocapp` (fallback `@tejoc_official`) and update store/support links.
- **Play Console:** Create the listing, add the reviewer account, upload the signed AAB, complete policy forms, and submit for review.

## Useful local checks

```sh
npx astro check
npm run build
npx playwright test
cd android && ./gradlew :app:properties
```

Do not treat a successful web build as proof of FCM configuration, signed AAB generation, store-policy acceptance, or production database migration status.
