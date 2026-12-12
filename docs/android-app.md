# Android app

The Android project is a Capacitor WebView for the deployed iConi site. The
Astro Cloudflare adapter produces a server-rendered deployment, not a static
site bundle, so `npm run build` creates a minimal Capacitor web asset entry
point while Android loads `https://iconi.in`.

The app requires an internet connection and displays the currently deployed
site. Publish web changes before expecting them to appear in the app. Routes on
`iconi.in` and `www.iconi.in` are allowed to remain in the WebView; other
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

In Android Studio, use **Build > Generate Signed Bundle / APK** to create a
release artifact with the project's signing key.

For a bundled, offline-capable native app, the web frontend would need a
static-compatible build and the server-rendered features would need an API
backend reachable by that bundle.
