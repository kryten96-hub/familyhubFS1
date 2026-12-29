# Corkboard phone apps: setup

The phone apps are a thin native shell around the website (familyhubfs.netlify.app). Updates to the website
reach the apps straight away; you only build a new app when the shell itself changes.

The shell adds:
- native Google sign-in and Sign in with Apple. Google blocks its sign-in page inside apps, so this is needed.
- the phone's secure storage (Android Keystore, iPhone Keychain) for the family's password key
- proper push notifications

Builds run on **Codemagic** (free tier), so you don't need a Mac or Android Studio. Everything below can be done in a
web browser.

## 1. Firebase (console.firebase.google.com, project family-hub74299)
1. **Project settings → Your apps → Add app → Android.** Package name: `app.corkboard.family`. Download
   `google-services.json`.
2. **Add app → iOS.** Bundle ID: `app.corkboard.family`. Download `GoogleService-Info.plist`.
3. **Authentication → Sign-in method → Add new provider → Apple → Enable.**
4. **Project settings → Cloud Messaging → Apple app configuration.** Upload an APNs key from your Apple account
   (Certificates, IDs & Profiles → Keys → +, tick Apple Push Notifications service).

## 2. Codemagic (codemagic.io): sign in with GitHub and add the familyhubFS1 repository
1. **Team settings → codemagic.yaml settings → Environment variables.**
   - Group `corkboard_firebase`: `GOOGLE_SERVICES_JSON` = paste the whole of google-services.json, and
     `GOOGLE_SERVICE_INFO_PLIST` = paste the whole of GoogleService-Info.plist. Tick **Secure** on both.
   - Group `corkboard_keymaker`: `KEY_PASSWORD` = a strong password you choose. Write it down: you need it for
     every Android update.
2. **Run workflow "1. Make the Android signing key".** When it finishes:
   - Download `corkboard-upload.keystore` from the build's artifacts.
   - Copy the **SHA1** and **SHA256** lines from the build log.
3. **Team settings → Code signing identities → Android keystores → upload the keystore.**
   - Reference name: `corkboard_upload`
   - Alias: `corkboard`
   - Both passwords: your KEY_PASSWORD
4. In Firebase, **Project settings → Android app → Add fingerprint**: paste the SHA1 and SHA256. Google sign-in
   in the app won't work without them.

## 3. Google Play (play.google.com/console, one-off $25)
1. Create the app: "Corkboard: Family Organiser", free, app.
2. Run Codemagic workflow **"2. Android app for Google Play"** and download the `.aab` file.
3. Upload it under **Testing → Closed testing** and add your testers. New personal accounts need 12 testers for
   14 days before going public.
4. Play re-signs the app with its own key. Copy that key's SHA1 and SHA256 from **Setup → App signing** into
   Firebase too, as in step 2.4.
5. Fill in **Data safety** (see the privacy policy) and add the privacy policy and account deletion links.

## 4. Apple (developer.apple.com, £79 a year)
1. **Certificates, IDs & Profiles → Identifiers → +**: App ID `app.corkboard.family`. Tick **Push Notifications**
   and **Sign in with Apple**.
2. **App Store Connect → Apps → +**: new app with that bundle ID.
3. **App Store Connect → Users and Access → Integrations → App Store Connect API → +**: App Manager access.
   Download the key file.
4. **Codemagic → Team settings → Integrations → Developer Portal → Connect**:
   - Name it exactly `Corkboard ASC key`.
   - Enter the issuer ID and key ID, and upload the key file.
5. **Codemagic → Code signing identities → iOS certificates → Generate certificate** (Apple Distribution).
6. Run Codemagic workflow **"3. iPhone app for the App Store"**. It uploads to **TestFlight** by itself.

## Good to know
- **First builds:** the first build on each platform may need a fix or two. Send the build log and it can be sorted.
- **App Check:** the apps use the website's App Check (reCAPTCHA) automatically, because they load the website.
- **What the shell does by itself:** it sets the Android target to API 36, as Google Play requires for new apps.
  It also adds the iPhone camera and photo permission messages.
- **App ID:** `app.corkboard.family` is a suggestion. If you change it, change it everywhere: here, in
  `capacitor.config.json` and in `codemagic.yaml`.
