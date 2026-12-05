# Family Hub

Shopping, bins, important info and calendar for Stephen, Amy and Otis. Each phone signs in automatically and syncs through Firebase.

## Files in this repository

- `public/index.html` – the whole app (Firebase settings are inside this file).
- `public/sw.js` – offline cache and notification handling. Bump `V` when `index.html` changes so phones update.
- `public/manifest.webmanifest` and `public/icons/` – home-screen install details.
- `firebase.json`, `firestore.rules` – Firebase hosting and database security rules.
- `functions/` – optional evening reminders (needs the Blaze plan; see below).

## One-off Firebase set-up (already done if the app is syncing)

1. Authentication > Sign-in method: enable **Anonymous** (automatic sign-in) and **Email/Password**.
2. Firestore Database: create a database in production mode.
3. Deploy the rules: `firebase deploy --only firestore:rules,hosting`.

## Deploying changes

Upload the files to GitHub (the `public` folder contents replace the old ones), commit, and Netlify redeploys automatically.
If you use Firebase Hosting instead, run `firebase deploy --only hosting`.

## Notes

- Reminders in `functions/` read the same data but phones only register for them once notifications are switched on, and the in-app notification switch is not part of this version yet.
- Anyone who signs in to the family can see and change everything in it.
