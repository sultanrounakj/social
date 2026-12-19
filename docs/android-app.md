# Android app

The Android project is a Capacitor WebView for the deployed Tejoc site. The
Astro Cloudflare adapter produces a server-rendered deployment, not a static
site bundle, so `npm run build` creates a minimal Capacitor web asset entry
point while Android loads `https://tejoc.com`.

The app requires an internet connection and displays the currently deployed
site. Publish web changes before expecting them to appear in the app. Routes on
`tejoc.com` and `www.tejoc.com` are allowed to remain in the WebView; other
domains open outside the app.

## Open in Android Studio

```sh
npm run build
npx cap sync android
npx cap open android
```

## App icon and splash screen

The source PNGs are kept in `assets/`: `icon-only.png`, `icon-foreground.png`,
`icon-background.png`, and `splash.png`. The foreground and background inputs
also replace the default Android adaptive-icon layers.

After changing a source image, regenerate and sync the Android resources:

```sh
npx capacitor-assets generate --android
npx cap sync android
```

The Android application ID is now `com.tejoc.app`. After pulling the rebrand,
run `npx cap sync android`, rebuild the release APK, and distribute the new APK.
Replace any old APK that still opens `iconi.in`.

In Android Studio, use **Build > Generate Signed Bundle / APK** to create a
release artifact with the project's signing key.

For a bundled, offline-capable native app, the web frontend would need a
static-compatible build and the server-rendered features would need an API
backend reachable by that bundle.

## Domain and authentication cutover

The web app redirects `iconi.in` and `www.iconi.in` to the HTTPS apex at
`tejoc.com`, preserving the path and query string. Keep the old domains and
redirects active during the transition.

In Supabase Authentication URL Configuration, set the Site URL to
`https://tejoc.com` and allow `https://tejoc.com/**` and
`https://www.tejoc.com/**`. Keep the old `iconi.in` callback URLs temporarily
if email links or existing sessions may still use them.

The site build can override `PUBLIC_SITE_URL`, `PUBLIC_SITE_NAME`, and
`PUBLIC_CONTACT_EMAIL`; set the corresponding public values in the site build
environment. Supabase Edge Functions independently read `PUBLIC_SITE_URL` and
`PUBLIC_SITE_NAME` when those overrides are needed.
