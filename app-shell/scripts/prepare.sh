#!/usr/bin/env bash
# Makes the native Android or iPhone project from scratch on the build machine, then copies in the
# Firebase settings, icons and native setup. Run by codemagic.yaml; nothing here needs running on your phone.
set -euo pipefail
PLATFORM="$1"; cd "$(dirname "$0")/.."
npm install --no-audit --no-fund
if [ "$PLATFORM" = "android" ]; then
  [ -d android ] || npx cap add android
  if [ -n "${GOOGLE_SERVICES_JSON:-}" ]; then printf '%s' "$GOOGLE_SERVICES_JSON" > android/app/google-services.json; else echo "GOOGLE_SERVICES_JSON is missing" >&2; exit 1; fi
  # Play needs Android 16 (API 36) for new apps
  sed -i.bak -E 's/targetSdkVersion = [0-9]+/targetSdkVersion = 36/; s/compileSdkVersion = [0-9]+/compileSdkVersion = 36/' android/variables.gradle && rm -f android/variables.gradle.bak
  # include Google sign-in in the native sign-in plugin
  grep -q rgcfaIncludeGoogle android/variables.gradle || sed -i.bak '/^ext {/a\
    rgcfaIncludeGoogle = true
' android/variables.gradle && rm -f android/variables.gradle.bak
  # version number from the build number
  sed -i.bak -E "s/versionCode [0-9]+/versionCode ${BUILD_NUMBER:-1}/; s/versionName \"[^\"]+\"/versionName \"1.0.${BUILD_NUMBER:-1}\"/" android/app/build.gradle && rm -f android/app/build.gradle.bak
  npx capacitor-assets generate --android --iconBackgroundColor '#14152b' --iconBackgroundColorDark '#14152b' --splashBackgroundColor '#14152b' --splashBackgroundColorDark '#14152b'
  npx cap sync android
else
  [ -d ios ] || npx cap add ios
  if [ -n "${GOOGLE_SERVICE_INFO_PLIST:-}" ]; then printf '%s' "$GOOGLE_SERVICE_INFO_PLIST" > ios/App/App/GoogleService-Info.plist; else echo "GOOGLE_SERVICE_INFO_PLIST is missing" >&2; exit 1; fi
  npx capacitor-assets generate --ios --iconBackgroundColor '#14152b' --splashBackgroundColor '#14152b' --splashBackgroundColorDark '#14152b'
  npx cap sync ios
  gem list -i xcodeproj >/dev/null || gem install xcodeproj --no-document
  ruby scripts/ios-setup.rb
fi
echo "Prepared $PLATFORM"
