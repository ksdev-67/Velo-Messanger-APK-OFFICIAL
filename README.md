# Velo Messenger - Android APK

Package: `ks.dev.velomsg.app` - built into an APK by GitHub Actions (nothing to install on your computer).

## 1. Build the APK
1. Create a **private** GitHub repo (the signing key is inside). Easiest upload: add the project **.zip file itself** (do not unzip it) to the top level of the repo; the workflow unpacks it. Or upload the unzipped folders (`android`, `web`, `shared`, ...) with their folder structure kept.
1b. Add the workflow as `.github/workflows/build-apk.yml` (Add file -> Create new file, then paste the contents of `build-apk.yml`).
2. Actions tab -> **Velo Messenger APK** -> **Run workflow**. (Pushing to `main`/`master` also builds.)
3. After ~8-12 min: download the `.apk` from **Releases** (manual runs) or from the run page -> **Artifacts**. Open it on your phone and allow "Install unknown apps".

## 2. Make the Google sign-in pop-up work (one-time)
The app shows the phone's own Google account sheet. Firebase must know the app:
1. Firebase console -> project **ksstudai-ksdev** -> Project settings -> **Add app -> Android** -> package `ks.dev.velomsg.app`.
2. Add these fingerprints to that Android app:
   - SHA-1: `07:6F:69:F1:2B:8E:6B:7D:30:D3:7A:EF:64:76:EB:BB:9C:7B:94:0E`
   - SHA-256: `92:28:61:A7:91:B0:95:81:1A:AB:7A:5C:A4:6F:A6:E0:E4:01:49:8E:A6:13:95:9E:3C:45:65:41:D8:7F:09:6B`
3. Authentication -> Sign-in method -> enable **Google**.
4. **`google-services.json` is already included** in this repo (next to `package.json`; it holds the fingerprints above). Only replace it if you change the signing key or the Firebase app.
5. Run the workflow.

Without that file the app still builds, but Google sign-in says "not set up".

## 3. Push notifications
Same OneSignal app id as the website. In OneSignal -> Settings -> Platforms -> enable **Google Android (FCM)** and finish the FCM setup, otherwise the APK gets no pushes.

## 4. Permissions
Internet, network state, camera, microphone, audio settings, Bluetooth, notifications, vibrate, wake lock, photos/videos/audio. Camera, mic and notifications are asked once, right after login. No location/contacts (the app has no such feature).

## 5. Layout
```
web/        the website files (edit these)
android/    Android project (Capacitor)
shared/     build helpers (native Google sign-in, push, share, downloads, back button)
keystore/   signing key (same SHA-1 on every build)
.github/workflows/build-apk.yml
```
Each build regenerates the Android web content from `web/`.

## 6. Security
- `api/livekit-token.js` is **not** included (it contained a hard-coded LiveKit secret). Keep it only on Vercel and rotate that key if the original zip was ever public.
- For a Play Store release, make your own keystore and add secrets `VELOMSG_KEYSTORE_BASE64`, `VELOMSG_KEYSTORE_PASSWORD`, `VELOMSG_KEY_ALIAS`, `VELOMSG_KEY_PASSWORD`; then delete `keystore/` and add the new SHA-1 in Firebase.
- The app runs as `http://localhost` inside the phone so your Vercel API CORS rule accepts it. If the Firebase web API key has referrer limits, allow `http://localhost/*`.
