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

  // 2b. Activities: what to bring, the evening before (7pm, like bin night)
  if (now >= at(today, BIN_TIME) && now <= at(today, BIN_UNTIL)) {
    const wd = d => (pd(d).getDay() + 6) % 7;
    const hol = d => (S.events || []).some(e => e.src === "terms" && d >= e.d && d <= (e.e || e.d));
    const on = (a, d) => { if (!a.d || d < a.d) return false; if (a.r === "n") return d === a.d; if (wd(d) !== wd(a.d)) return false;
      if (a.r === "f" && dd(a.d, d) % 14 !== 0) return false; if (a.term && hol(d)) return false; return !(a.skip || []).includes(d); };
    const kids = new Set((S.people || []).filter(p => p.kid).map(p => p.id));
    for (const a of S.acts || []) {
      if (!a.rk || !(a.kit || []).length || !on(a, tomorrow)) continue;
      const ps = a.ps || [], forKid = ps.some(id => kids.has(id)) || !ps.length;
      const who = ps.map(id => ((S.people || []).find(p => p.id === id) || {}).n).filter(Boolean).join(" and ");
      const when = a.m ? " at " + fmt12(a.m) : "";
      queue("act|" + a.id + "|" + tomorrow, ph => wants(ph, "acts") && (forKid || ps.includes(ph.p)),
        `${a.t || "Activity"} tomorrow${when}`, `${forKid && who ? who + " needs" : "Bring"}: ${a.kit.join(", ")}.`, "acts");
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
      const shop = left === 30 && /insur|cover|broadband|contract|membership/i.test(h.t || "") && S.billsOn;
      queue("hd|" + h.id + "|" + h.d + "|" + left, ph => wants(ph, "hdates") && (!h.who || !S.billsOn || ph.p === h.who), String(h.t || "Home date"), (left === 7 ? `Due in a week, on ${day}` : `Due in a month, on ${day}`) + (shop ? ". Time to shop around for a better deal." : ""), "info");
    }
  }

  // 3d. Activity and party payments: two days before one is due, in the morning
  if (now >= at(today, MORNING_TIME) && now <= at(today, MORNING_UNTIL)) {
    const dayOf = d => pd(d).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
    const kids = new Set((S.people || []).filter(p => p.kid).map(p => p.id));
    const items = [];
    for (const a of S.acts || []) for (const x of a.due || []) items.push({ k: "a" + a.id, t: a.t || "Activity", x, ps: a.ps || [] });
    for (const p of S.parties || []) for (const x of p.due || []) items.push({ k: "p" + p.id, t: p.t || "Event", x, ps: [] });
    for (const it of items) {
      if (!it.x || !it.x.d || it.x.paid || dd(today, it.x.d) !== 2) continue;
      const all = !it.ps.length || it.ps.some(id => kids.has(id));
      queue("pay|" + it.k + "|" + it.x.d + "|" + String(it.x.t || "").slice(0, 30), ph => wants(ph, "acts") && (all || it.ps.includes(ph.p)),
        `${it.x.t || "Payment"} due ${dayOf(it.x.d)}`, `For ${it.t}. Pay the club or venue directly.`, "acts");
    }
  }

  // 3c. Bills: two days before one is due, in the morning, to whoever still owes on it
  if (now >= at(today, MORNING_TIME) && now <= at(today, MORNING_UNTIL)) {
    const money = p => "£" + (p / 100).toFixed(2);
    const dayOf = d => pd(d).toLocaleDateString("en-GB", { weekday: "long" });
    // family bills (no split): a reminder to whoever looks after it, or everyone, at the time they picked.
    // They roll on in the app once the date passes, so work out the next date here too
    const addM = (d, m) => { const x = pd(d); x.setMonth(x.getMonth() + m); return x.toISOString().slice(0, 10); };
    const REPM = { m: 1, q: 3, y: 12, n: 0 }, REMD = { d2: 2, w: 7, m: 30 };
    for (const b of S.bills || []) {
      if (!b || !b.due || (b.split && Object.keys(b.split).length) || b.rem === "off") continue;
      let due = b.due; const m = REPM[b.rep || "m"] || 0;
      for (let i = 0; m && due < today && i < 60; i++) due = addM(due, m);
      const left = dd(today, due), want = REMD[b.rem || (b.rep === "y" ? "m" : "d2")] || 2;
      if (left !== want) continue;
      const shop = want === 30, day = pd(due).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
      queue("fbill|" + b.id + "|" + due, ph => wants(ph, "bills") && (!b.who || ph.p === b.who), String(b.t || "Bill"),
        (b.amt ? money(b.amt) + " is due " : "Due ") + (want === 2 ? dayOf(due) : "on " + day) + "." + (shop ? " Time to shop around for a better deal." : ""), "bills");
    }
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
  const CI_DAY = { good: "Good day", busy: "Busy day", tough: "Not a great day" };
  if ((fdata.kind || "family") === "family") {
    try {
      const aw = await db.collection(`families/${fid}/away`).get();
      for (const d of aw.docs) {
        const a = d.data() || {}, ci = a.ci;
        if (ci && CI[ci.m] && ci.at && now - ci.at <= 6 * 3600000)   // only fresh check-ins
          queue("awci|" + d.id + "|" + ci.at, ph => wants(ph, "checkin") && ph.uid !== d.id,
            `${a.n || "Someone"} checked in`, (ci.f === "d" ? CI_DAY[ci.m] : CI[ci.m]) + (ci.t ? `: ${String(ci.t).slice(0, 120)}` : ""), "home");
        // only if they turned it on themselves: a gentle note when no check-in has come
        try {
          const q = (await db.doc(`users/${d.id}/private/study`).get()).data() || {}, sh = q.share || {};
          if (!sh.nu || !sh.ci || sh.fid !== fid) continue;
          const last = (q.ci && q.ci.at) || 0, who = a.n || "Someone";
          if (sh.cf === "d") {
            if (now < at(today, [14, 0]) || now > at(today, [17, 0]) || last >= at(today, [0, 0]).getTime()) continue;
            queue("cinudge|" + d.id + "|" + today, ph => wants(ph, "checkin") && ph.uid !== d.id, `${who} hasn't checked in today`, "Just a gentle nudge. Maybe give them a call.", "home");
          } else {
            if (now.getDay() !== 1 || now < at(today, [18, 0]) || now > at(today, [21, 0]) || now - last < 8 * 864e5) continue;
            queue("cinudge|" + d.id + "|" + today, ph => wants(ph, "checkin") && ph.uid !== d.id, `${who} hasn't checked in this week`, "Just a gentle nudge. Maybe give them a call.", "home");
          }
        } catch (x) { continue; }
      }
    } catch (x) { console.error(`Family ${fid}: check-ins`, x.message); }
  }
  const eve = now >= at(today, [18, 0]) && now <= at(today, [21, 0]), noon = now >= at(today, [11, 0]) && now <= at(today, [13, 0]);
  if (eve || noon) {
    const seen = new Set();
    for (const ph of phones) {
      if (!ph.uid || seen.has(ph.uid) || !wants(ph, "checkin")) continue; seen.add(ph.uid);
      try {
        const u = (await db.doc(`users/${ph.uid}`).get()).data() || {};
        if (u.fid !== fid) continue;                                   // remind from the space they're using, once
        const q = (await db.doc(`users/${ph.uid}/private/study`).get()).data() || {};
        const sh = q.share; if (!sh || !sh.fid || !sh.ci) continue;
        const daily = sh.cf === "d", stu = q.student !== false;
        if (daily ? !noon : (!eve || now.getDay() !== 0)) continue;    // daily: late morning, before any nudge at 2pm; weekly: Sunday evening
        if (q.ci && q.ci.at && (daily ? q.ci.at >= at(today, [0, 0]).getTime() : now - q.ci.at < 5 * 864e5)) continue;   // already checked in
        const uid = ph.uid;
        queue("cirem|" + uid + "|" + today, p => p.uid === uid && wants(p, "checkin"), daily ? "How's your day?" : "How's your week?",
          `Send ${sh.name || "your family"} a quick check-in${stu ? " from Study" : ""}.`, stu ? "study" : "home");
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
