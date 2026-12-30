// Corkboard: sends reminders to family phones when the app is closed:
// event reminders, bin night (7pm), morning summary (7am), bills due in two days and new message alerts.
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

const BIN_COLOUR = { "#2f7de1": "blue", "#3a9a4a": "green", "#777777": "grey", "#8a5a2b": "brown", "#d9a300": "yellow", "#8e44ad": "purple" };
const BIN_TIME = [19, 0], BIN_UNTIL = [22, 30];       // bin night reminder: 7pm, still sent up to 10:30pm
const MORNING_TIME = [7, 0], MORNING_UNTIL = [10, 0]; // morning summary: 7am, still sent up to 10am
const MAX_MSGS_PER_RUN = 5;

const at = (d, [h, m]) => { const x = pd(d); x.setHours(h, m, 0, 0); return x; };
const nextBin = (b, today) => {
  const a = b.a, p = (+b.r || 1) * 7;
  if (a >= today) return a;
  const n = dd(a, today);
  return addD(a, Math.ceil(n / p) * p);
};
function onDay(e, s) {  // does event e happen on day s (including multi-day events)?
  const len = Math.min(dd(e.d, e.e || e.d), 60);
  for (let k = 0; k <= len; k++) if (isStart(e, addD(s, -k))) return true;
  return false;
}

async function runFamily(fam) {
  const fid = fam.id;
  const stateSnap = await db.doc(`families/${fid}/data/state`).get();
  const S = (stateSnap.exists && stateSnap.data()) || {};
  const events = S.events || [], people = S.people || [];
  const nameOf = id => (people.find(p => p.id === id) || {}).n || "Someone";
  const now = new Date(), today = iso(now), tomorrow = addD(today, 1);

  const metaRef = db.doc(`families/${fid}/meta/reminders`);
  const meta = (await metaRef.get()).data() || {};
  const sent = meta.sent || {};
  let msgSince = meta.msgSince;

  const tokSnap = await db.collection(`families/${fid}/tokens`).get();
  const phones = tokSnap.docs.map(t => ({ id: t.id, ...(t.data() || {}) }));
  const wants = (ph, key) => !ph.prefs || ph.prefs[key] !== false;

  const outbox = []; // { key, to: [tokens], title, body, tag, tab }
  const queue = (key, filter, title, body, tab) => {
    if (sent[key]) return;
    const to = phones.filter(filter).map(p => p.id);
    outbox.push({ key, to, title, body, tag: key, tab });
  };

  // 1. Event reminders (as chosen with "Remind me" on each event)
  for (const d of [today, tomorrow]) {
    for (const e of events) {
      if (e.rm === undefined || e.rm === null || e.rm === "") continue;
      if (!isStart(e, d)) continue;
      const late = now - fireTime(e, d);
      if (late < 0 || late > LATE_LIMIT) continue;
      const key = "ev-" + e.id + "|" + d + "|" + e.rm;
      queue(key, () => true, String(e.t || "Corkboard"), bodyText(e), "cal");
    }
  }

  // 2. Bin night: the evening before collection
  if (now >= at(today, BIN_TIME) && now <= at(today, BIN_UNTIL)) {
    const due = (S.bins || []).filter(b => b.a && nextBin(b, today) === tomorrow);
    if (due.length) {
      const names = due.map(b => { const c = BIN_COLOUR[String(b.c).toLowerCase()]; return c ? `${c} bin (${b.n})` : b.n; });
      const body = names.length === 1
        ? `Put the ${names[0]} out tonight for tomorrow's collection.`
        : `Put out tonight: ${names.join(", ")}.`;
      queue("bins|" + tomorrow, ph => wants(ph, "bins"), "Bins out tonight", body, "bins");
    }
  }

  // 3. Morning summary of today's events
  if (now >= at(today, MORNING_TIME) && now <= at(today, MORNING_UNTIL)) {
    const todays = events.filter(e => onDay(e, today))
      .sort((a, b) => (isAll(a) ? "00:00" : a.m || "") < (isAll(b) ? "00:00" : b.m || "") ? -1 : 1);
    if (todays.length) {
      const lines = todays.slice(0, 6).map(e => (isAll(e) ? e.t + " (all day)" : fmt12(e.m) + " " + e.t));
      if (todays.length > 6) lines.push(`and ${todays.length - 6} more`);
      const title = todays.length === 1 ? "Today: 1 event" : `Today: ${todays.length} events`;
      queue("morning|" + today, ph => wants(ph, "morning"), title, lines.join(" · "), "cal");
    }
  }

  // 3b. Home dates (MOT, insurance, passports): a month and a week before, or just a week, in the morning
  if (now >= at(today, MORNING_TIME) && now <= at(today, MORNING_UNTIL)) {
    for (const h of S.hdates || []) {
      if (!h || !h.d || h.rem === "off") continue;
      const left = dd(today, h.d), when = h.rem === "w" ? [7] : [30, 7];
      if (!when.includes(left)) continue;
      const day = pd(h.d).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
      queue("hd|" + h.id + "|" + h.d + "|" + left, ph => wants(ph, "hdates"), String(h.t || "Home date"), left === 7 ? `Due in a week, on ${day}` : `Due in a month, on ${day}`, "info");
    }
  }

  // 3c. Bills: two days before one is due, in the morning, to whoever still owes on it
  if (now >= at(today, MORNING_TIME) && now <= at(today, MORNING_UNTIL)) {
    const money = p => "£" + (p / 100).toFixed(2);
    const dayOf = d => pd(d).toLocaleDateString("en-GB", { weekday: "long" });
    // shared bills in a flat: each person who hasn't ticked their share, plus the person who pays the company
    for (const b of S.bills || []) {
      if (!b || !b.due || dd(today, b.due) !== 2) continue;
      const split = b.split || {}, paid = b.paid || {};
      const owe = Object.keys(split).filter(id => split[id] > 0 && !paid[id] && id !== b.payer);
      for (const id of owe) queue("bill|" + b.id + "|" + b.due + "|" + id, ph => wants(ph, "bills") && ph.p === id,
        String(b.t || "Bill"), `Your share is ${money(split[id])}, due ${dayOf(b.due)}. Pay ${nameOf(b.payer)} and tick it in Corkboard.`, "bills");
      if (b.payer && b.amt) queue("bill|" + b.id + "|" + b.due + "|payer", ph => wants(ph, "bills") && ph.p === b.payer,
        String(b.t || "Bill"), `${money(b.amt)} is due ${dayOf(b.due)}. You pay the company.`, "bills");
    }
    // My bills (Just me): kept privately for each account; only from the Just me space, so nobody gets it twice
        const uids = (((typeof fam.data === "function" ? fam.data() : fam) || {}).kind) !== "solo" ? [] : [...new Set(phones.filter(ph => ph.uid && wants(ph, "bills")).map(ph => ph.uid))];
    for (const uid of uids) {
      let q = {};
      try { const snap = await db.doc(`users/${uid}/private/study`).get(); q = (snap.exists && snap.data()) || {}; } catch (x) { continue; }
      for (const b of q.bills || []) {
        if (!b || !b.due || (b.paid && b.paid.me) || dd(today, b.due) !== 2) continue;
        queue("mybill|" + uid + "|" + b.id + "|" + b.due, ph => wants(ph, "bills") && ph.uid === uid,
          String(b.t || "Bill"), `${b.amt ? money(b.amt) + " is due" : "Due"} ${dayOf(b.due)}.`, "bills");
      }
    }
  }

  // 3d. Away at uni: tell the family when someone checks in, and remind the student on Sunday evening
  const fdata = (typeof fam.data === "function" ? fam.data() : fam) || {};
  const CI = { good: "Good week", busy: "Busy week", tough: "Tough week" };
  if ((fdata.kind || "family") === "family") {
    try {
      const aw = await db.collection(`families/${fid}/away`).get();
      for (const d of aw.docs) {
        const a = d.data() || {}, ci = a.ci;
        if (!ci || !CI[ci.m] || !ci.at || now - ci.at > 6 * 3600000) continue;   // only fresh check-ins
        queue("awci|" + d.id + "|" + ci.at, ph => wants(ph, "checkin") && ph.uid !== d.id,
          `${a.n || "Uni"} checked in`, CI[ci.m] + (ci.t ? `: ${String(ci.t).slice(0, 120)}` : ""), "home");
      }
    } catch (x) { console.error(`Family ${fid}: check-ins`, x.message); }
  }
  if (now.getDay() === 0 && now >= at(today, [18, 0]) && now <= at(today, [21, 0])) {
    const seen = new Set();
    for (const ph of phones) {
      if (!ph.uid || seen.has(ph.uid) || !wants(ph, "checkin")) continue; seen.add(ph.uid);
      try {
        const u = (await db.doc(`users/${ph.uid}`).get()).data() || {};
        if (u.fid !== fid) continue;                                   // remind from the space they're using, once
        const q = (await db.doc(`users/${ph.uid}/private/study`).get()).data() || {};
        const sh = q.share; if (!sh || !sh.fid || !sh.ci) continue;
        if (q.ci && q.ci.at && now - q.ci.at < 5 * 864e5) continue;    // already checked in this week
        const uid = ph.uid;
        queue("cirem|" + uid + "|" + today, p => p.uid === uid && wants(p, "checkin"), "How's your week?",
          `Send ${sh.name || "your family"} a quick check-in from Study.`, "study");
      } catch (x) { continue; }
    }
  }

  // 4. New messages and replies (not sent to the person who wrote them)
  const nowMs = now.getTime();
  if (!msgSince) msgSince = nowMs; // first run: don't send old messages
  const fresh = [];
  for (const n of S.notes || []) {
    const t = Date.parse(n.ts);
    if (t > msgSince && t <= nowMs) fresh.push({ key: "msg|" + n.id, p: n.p, t: n.t, ts: t, reply: false });
    for (const r of n.replies || []) {
      const rt = Date.parse(r.ts);
      if (rt > msgSince && rt <= nowMs) fresh.push({ key: "msg|" + n.id + "|" + (r.id || rt), p: r.p, t: r.t, ts: rt, reply: true });
    }
  }
  fresh.sort((a, b) => a.ts - b.ts);
  const show = fresh.slice(-MAX_MSGS_PER_RUN);
  if (fresh.length > show.length) {
    queue("msg-batch|" + nowMs, ph => wants(ph, "msgs"), "Corkboard", `${fresh.length} new messages`, "notes");
    fresh.forEach(m => { sent[m.key] = nowMs; });
  } else {
    for (const m of show) {
      const who = nameOf(m.p);
      const text = String(m.t || "").slice(0, 140);
      queue(m.key, ph => wants(ph, "msgs") && (!ph.p || ph.p !== m.p), m.reply ? `${who} replied` : who, text, "notes");
    }
  }
  msgSince = nowMs;

  // Someone used an invite code and is waiting to be let in
  try {
    const ms = await db.collection(`families/${fid}/members`).where("pending", "==", true).get();
    for (const d of ms.docs) {
      const m = d.data() || {};
      if (m.at && nowMs - m.at > 7 * 24 * 3600 * 1000) { await d.ref.delete().catch(() => {}); continue; } // a week unanswered: drop it
      queue("join|" + d.id, () => true, "Corkboard", `${m.name || m.email || "Someone"} wants to join ${(((typeof fam.data === "function" ? fam.data() : fam) || {}).kind === "flat") ? "the flat" : "your family"}. Open Corkboard to let them in`, "settings");
    }
  } catch (x) { console.error(`Family ${fid}: joins`, x.message); }

  // A new phone asking to see the family's passwords (password protection)
  try {
    const vs = await db.collection(`families/${fid}/vault`).get();
    vs.docs.filter(d => d.id.startsWith("req_")).forEach(d => {
      const r = d.data() || {};
      if (r.ct || !r.at || nowMs - r.at > 24 * 3600 * 1000) return;
      queue("vault|" + d.id + "|" + r.at, ph => !r.p || ph.p !== r.p, "Corkboard", `${r.name || "Someone"}'s new phone wants to see the family's passwords. Open Corkboard to approve it`, "info");
    });
  } catch (x) { console.error(`Family ${fid}: vault`, x.message); }

  // Send everything queued
  for (const o of outbox) {
    sent[o.key] = nowMs;
    if (!o.to.length) continue;
    // phones using the website get a data message (the app's service worker shows it); phones using the
    // Corkboard app from the store get a normal notification
    const isNative = t => !!(phones.find(p => p.id === t) || {}).native;
    const web = o.to.filter(t => !isNative(t)), nat = o.to.filter(isNative), data = { title: o.title, body: o.body, tag: o.tag, tab: o.tab || "" };
    let okN = 0;
    for (const [list, msg] of [[web, { data, webpush: { headers: { Urgency: "high", TTL: "3600" } } }],
      [nat, { data, notification: { title: o.title, body: o.body }, android: { priority: "high", notification: { tag: o.tag } }, apns: { payload: { aps: { sound: "default", "thread-id": o.tab || "corkboard" } } } }]]) {
      if (!list.length) continue;
      const res = await admin.messaging().sendEachForMulticast(Object.assign({ tokens: list }, msg)); okN += res.successCount;
      res.responses.forEach((x, i) => {
        const code = x.error && x.error.code;
        if (code === "messaging/registration-token-not-registered" || code === "messaging/invalid-registration-token" || code === "messaging/invalid-argument") {
          db.doc(`families/${fid}/tokens/${list[i]}`).delete().catch(() => {});
        }
      });
    }
    console.log(`Family ${fid}: "${o.title}" sent to ${okN} of ${o.to.length} phone(s)`);
  }

  const cutoff = nowMs - KEEP_SENT_FOR;
  for (const k of Object.keys(sent)) if (sent[k] < cutoff) delete sent[k];
  await metaRef.set({ sent, msgSince }, { merge: false });
}

/* Once a day: delete empty guest accounts. The app signs people in anonymously until they choose an account;
   ones unused for 30 days, with no family, are removed so they don't pile up. */
async function cleanAnon() {
  const h = new Date().getHours(); if (h !== 3) return;
  const meta = db.doc("meta/cleanup"), last = ((await meta.get()).data() || {}).day, today = iso(new Date()); if (last === today) return;
  let page, gone = 0; const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
  do {
    const r = await admin.auth().listUsers(1000, page); page = r.pageToken;
    const old = r.users.filter(u => !u.providerData.length && !u.email && new Date(u.metadata.lastSignInTime || u.metadata.creationTime).getTime() < cutoff);
    const del = [];
    for (const u of old) { const d = await db.doc(`users/${u.uid}`).get(); if (!d.exists || !(d.data() || {}).fid) del.push(u.uid); }
    for (let i = 0; i < del.length; i += 1000) { const x = await admin.auth().deleteUsers(del.slice(i, i + 1000)); gone += x.successCount; }
  } while (page);
  await meta.set({ day: today, gone });
  console.log(`Removed ${gone} unused guest account(s)`);
}

/* Once a day: delete babysitter links that have run out (they can't be opened anyway) */
async function cleanSitters() {
  const h = new Date().getHours(); if (h !== 3) return;
  const old = await db.collection("sitters").where("exp", "<", admin.firestore.Timestamp.now()).limit(500).get();
  for (const d of old.docs) await d.ref.delete().catch(() => {});
  if (old.size) console.log(`Removed ${old.size} old babysitter link(s)`);
}

(async () => {
  try { await cleanSitters(); } catch (x) { console.error("Sitter clean-up:", x.message); }
  try { await cleanAnon(); } catch (x) { console.error("Clean-up:", x.message); }
  const fams = await db.collection("families").get();
  for (const f of fams.docs) {
    try { await runFamily(f); } catch (x) { console.error(`Family ${f.id}:`, x.message); }
  }
  console.log("Done", new Date().toString());
})().catch(x => { console.error(x); process.exit(1); });
