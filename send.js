// Family Hub: sends reminders to family phones when the app is closed:
// event reminders, bin night (7pm), morning summary (7am) and new message alerts.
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
      queue(key, () => true, String(e.t || "Family Hub"), bodyText(e), "cal");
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
    queue("msg-batch|" + nowMs, ph => wants(ph, "msgs"), "Family Hub", `${fresh.length} new messages`, "notes");
    fresh.forEach(m => { sent[m.key] = nowMs; });
  } else {
    for (const m of show) {
      const who = nameOf(m.p);
      const text = String(m.t || "").slice(0, 140);
      queue(m.key, ph => wants(ph, "msgs") && (!ph.p || ph.p !== m.p), m.reply ? `${who} replied` : who, text, "notes");
    }
  }
  msgSince = nowMs;

  // Send everything queued
  for (const o of outbox) {
    sent[o.key] = nowMs;
    if (!o.to.length) continue;
    const res = await admin.messaging().sendEachForMulticast({
      tokens: o.to,
      data: { title: o.title, body: o.body, tag: o.tag, tab: o.tab || "" },
      webpush: { headers: { Urgency: "high", TTL: "3600" } }
    });
    res.responses.forEach((x, i) => {
      const code = x.error && x.error.code;
      if (code === "messaging/registration-token-not-registered" || code === "messaging/invalid-registration-token" || code === "messaging/invalid-argument") {
        db.doc(`families/${fid}/tokens/${o.to[i]}`).delete().catch(() => {});
      }
    });
    console.log(`Family ${fid}: "${o.title}" sent to ${res.successCount} of ${o.to.length} phone(s)`);
  }

  const cutoff = nowMs - KEEP_SENT_FOR;
  for (const k of Object.keys(sent)) if (sent[k] < cutoff) delete sent[k];
  await metaRef.set({ sent, msgSince }, { merge: false });
}

(async () => {
  const fams = await db.collection("families").get();
  for (const f of fams.docs) {
    try { await runFamily(f); } catch (x) { console.error(`Family ${f.id}:`, x.message); }
  }
  console.log("Done", new Date().toString());
})().catch(x => { console.error(x); process.exit(1); });
