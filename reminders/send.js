// Family Hub: sends event reminders to family phones when the app is closed.
// GitHub runs this on a timer (see .github/workflows/reminders.yml).
// It reads each family's events from Firebase, works out which reminders are due,
// and sends them through Firebase Cloud Messaging (free).
// The Firebase key is read from a GitHub secret, never from this file.

const admin = require("firebase-admin");

const LATE_LIMIT = 50 * 60000;            // still send a reminder up to 50 minutes late (GitHub timers can lag)
const KEEP_SENT_FOR = 3 * 24 * 3600000;   // forget sent reminders after 3 days

const key = process.env.FIREBASE_SERVICE_ACCOUNT;
if (!key) { console.error("Missing FIREBASE_SERVICE_ACCOUNT secret"); process.exit(1); }
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(key)) });
const db = admin.firestore();

// ---- date helpers (match the app; TZ=Europe/London is set by the workflow) ----
const iso = d => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
const pd = s => new Date(s + "T12:00:00");
const addD = (s, n) => { const d = pd(s); d.setDate(d.getDate() + n); return iso(d); };
const dd = (a, b) => Math.round((pd(b) - pd(a)) / 86400000);
const isAll = e => e.a !== undefined ? e.a : !e.m;
const fmt12 = t => {
  if (!t) return "";
  let [h, m] = t.split(":").map(Number);
  const ap = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return h + ":" + String(m).padStart(2, "0") + " " + ap;
};

// Does event e start on date o? (same rules as the app)
function isStart(e, o) {
  if (o < e.d || (e.u && o > e.u) || (e.x && e.x.includes(o))) return false;
  if (!e.r || e.r === "n") return o === e.d;
  const a = pd(e.d), b = pd(o), n = dd(e.d, o);
  if (e.r === "d") return true;
  if (e.r === "w") return n % 7 === 0;
  if (e.r === "f") return n % 14 === 0;
  if (e.r === "m") return a.getDate() === b.getDate();
  if (e.r === "y") return a.getDate() === b.getDate() && a.getMonth() === b.getMonth();
  return false;
}

function fireTime(e, d) {
  const mins = +e.rm;
  if (mins >= 1440) { const f = pd(addD(d, -1)); f.setHours(9, 0, 0, 0); return f; }
  const [hh, mm] = isAll(e) ? [9, 0] : (e.m || "09:00").split(":").map(Number);
  const f = pd(d); f.setHours(hh, mm, 0, 0);
  return new Date(f.getTime() - mins * 60000);
}

function bodyText(e) {
  const mins = +e.rm, allDay = isAll(e), when = allDay ? "All day" : fmt12(e.m || "");
  if (mins >= 1440) return "Tomorrow" + (allDay ? "" : " at " + when);
  if (mins === 0) return allDay ? "Today, all day" : "Starts at " + when;
  const lead = mins >= 60 ? "Starts in " + (mins / 60) + " hour" + (mins > 60 ? "s" : "") : "Starts in " + mins + " minutes";
  return lead + (allDay ? "" : " · " + when);
}

async function runFamily(fam) {
  const fid = fam.id;
  const stateSnap = await db.doc(`families/${fid}/data/state`).get();
  const events = (stateSnap.exists && stateSnap.data().events) || [];
  const now = new Date(), today = iso(now);

  const due = [];
  for (const d of [today, addD(today, 1)]) {
    for (const e of events) {
      if (e.rm === undefined || e.rm === null || e.rm === "") continue;
      if (!isStart(e, d)) continue;
      const late = now - fireTime(e, d);
      if (late < 0 || late > LATE_LIMIT) continue;
      due.push({ e, d, key: e.id + "|" + d + "|" + e.rm });
    }
  }
  if (!due.length) return;

  const metaRef = db.doc(`families/${fid}/meta/reminders`);
  const meta = (await metaRef.get()).data() || {};
  const sent = meta.sent || {};
  const fresh = due.filter(r => !sent[r.key]);
  if (!fresh.length) return;

  const tokSnap = await db.collection(`families/${fid}/tokens`).get();
  const tokens = tokSnap.docs.map(t => t.id);
  if (!tokens.length) { console.log(`Family ${fid}: reminders due but no phones signed up`); return; }

  for (const r of fresh) {
    // Same tag as the in-app reminder, so a phone with the app open shows it once, not twice.
    const res = await admin.messaging().sendEachForMulticast({
      tokens,
      data: { title: String(r.e.t || "Family Hub"), body: bodyText(r.e), tag: "ev-" + r.key },
      webpush: { headers: { Urgency: "high", TTL: "3600" } }
    });
    // Tidy away phones that have uninstalled or turned notifications off.
    res.responses.forEach((x, i) => {
      const code = x.error && x.error.code;
      if (code === "messaging/registration-token-not-registered" || code === "messaging/invalid-registration-token" || code === "messaging/invalid-argument") {
        db.doc(`families/${fid}/tokens/${tokens[i]}`).delete().catch(() => {});
      }
    });
    console.log(`Family ${fid}: "${r.e.t}" sent to ${res.successCount} of ${tokens.length} phone(s)`);
    sent[r.key] = Date.now();
  }

  const cutoff = Date.now() - KEEP_SENT_FOR;
  for (const k of Object.keys(sent)) if (sent[k] < cutoff) delete sent[k];
  await metaRef.set({ sent }, { merge: false });
}

(async () => {
  const fams = await db.collection("families").get();
  for (const f of fams.docs) {
    try { await runFamily(f); } catch (x) { console.error(`Family ${f.id}:`, x.message); }
  }
  console.log("Done", new Date().toString());
})().catch(x => { console.error(x); process.exit(1); });
