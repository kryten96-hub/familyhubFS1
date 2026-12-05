// Event reminders (every minute) and a daily evening reminder: bins and events happening tomorrow. Needs the Blaze (pay-as-you-go) plan.
const {onSchedule} = require('firebase-functions/v2/scheduler');
const admin = require('firebase-admin');
admin.initializeApp();
const TZ = 'Europe/London';   // change to your time zone
const HOUR = 18;              // reminder time (24h)

const pd = s => new Date(s + 'T12:00:00Z');
const iso = d => d.toISOString().slice(0, 10);
const addD = (s, n) => { const d = pd(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const dd = (a, b) => Math.round((pd(b) - pd(a)) / 864e5);
function isStart(e, o) {
  if (o < e.d || (e.u && o > e.u) || (e.x && e.x.includes(o))) return false;
  if (!e.r || e.r === 'n') return o === e.d;
  const a = pd(e.d), b = pd(o), n = dd(e.d, o);
  if (e.r === 'd') return true;
  if (e.r === 'w') return n % 7 === 0;
  if (e.r === 'f') return n % 14 === 0;
  if (e.r === 'm') return a.getUTCDate() === b.getUTCDate();
  if (e.r === 'y') return a.getUTCDate() === b.getUTCDate() && a.getUTCMonth() === b.getUTCMonth();
  return false;
}
function occ(e, s) {
  const len = Math.min(dd(e.d, e.e || e.d), 60);
  for (let k = 0; k <= len; k++) if (isStart(e, addD(s, -k))) return true;
  return false;
}
const binOn = (b, t) => t >= b.a && dd(b.a, t) % (b.r * 7) === 0;

exports.reminders = onSchedule({schedule: `0 ${HOUR} * * *`, timeZone: TZ}, async () => {
  const db = admin.firestore();
  const today = new Date().toLocaleDateString('en-CA', {timeZone: TZ});
  const tomorrow = addD(today, 1);
  for (const f of (await db.collection('families').get()).docs) {
    const st = (await f.ref.collection('data').doc('state').get()).data();
    const tk = await f.ref.collection('tokens').get();
    if (!st || tk.empty) continue;
    const lines = [];
    for (const b of st.bins || []) if (binOn(b, tomorrow)) lines.push('Bin day tomorrow: ' + b.n);
    for (const e of st.events || []) if (occ(e, tomorrow)) lines.push('Tomorrow: ' + e.t);
    if (!lines.length) continue;
    const tokens = tk.docs.map(d => d.id);
    const res = await admin.messaging().sendEachForMulticast({tokens, notification: {title: 'Family Hub', body: lines.join('\n')}});
    res.responses.forEach((r, i) => {
      const c = (r.error && r.error.code) || '';
      if (!r.success && /not-registered|invalid-registration/.test(c)) f.ref.collection('tokens').doc(tokens[i]).delete();
    });
  }
});

// ---- Per-event reminders (every minute). Times are interpreted in TZ.
function tzOffset(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'}).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms;
}
function zonedMs(ds, hh, mm) {
  const g = Date.parse(`${ds}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00Z`);
  return g - tzOffset(g);
}
function reminderFire(e, d) {
  const mins = +e.rm;
  if (mins >= 1440) return zonedMs(addD(d, -1), 9, 0);
  const allDay = e.a !== undefined ? e.a : !e.m;
  const [hh, mm] = allDay ? [9, 0] : e.m.split(':').map(Number);
  return zonedMs(d, hh, mm) - mins * 60000;
}
function reminderBody(e, allDay) {
  const mins = +e.rm, when = allDay ? 'All day' : e.m;
  if (mins >= 1440) return 'Tomorrow' + (allDay ? '' : ' at ' + when);
  if (mins === 0) return allDay ? 'Today, all day' : 'Starts at ' + when;
  const lead = mins >= 60 ? 'Starts in ' + (mins / 60) + ' hour' + (mins > 60 ? 's' : '') : 'Starts in ' + mins + ' minutes';
  return lead + (allDay ? '' : ' · ' + when);
}
exports.eventReminders = onSchedule({schedule: 'every 1 minutes', timeZone: TZ}, async () => {
  const db = admin.firestore();
  const now = Date.now();
  const today = new Date().toLocaleDateString('en-CA', {timeZone: TZ});
  for (const f of (await db.collection('families').get()).docs) {
    const st = (await f.ref.collection('data').doc('state').get()).data();
    if (!st || !(st.events || []).some(e => e.rm)) continue;
    const sentRef = f.ref.collection('data').doc('remsent');
    const sent = (await sentRef.get()).data() || {};
    const due = [];
    for (const e of st.events) {
      if (!e.rm) continue;
      for (const d of [today, addD(today, 1)]) {
        if (!isStart(e, d)) continue;
        const key = `${e.id}|${d}|${e.rm}`;
        const diff = now - reminderFire(e, d);
        if (diff >= 0 && diff <= 30 * 60000 && !sent[key]) due.push({e, key, body: reminderBody(e, e.a !== undefined ? e.a : !e.m)});
      }
    }
    if (!due.length) continue;
    const tokens = (await f.ref.collection('tokens').get()).docs.map(d => d.id);
    for (const r of due) {
      sent[r.key] = now;
      if (!tokens.length) continue;
      const res = await admin.messaging().sendEachForMulticast({tokens, notification: {title: r.e.t, body: r.body}, data: {tag: 'ev-' + r.key}});
      res.responses.forEach((x, i) => {
        if (!x.success && /not-registered|invalid-registration/.test((x.error && x.error.code) || '')) f.ref.collection('tokens').doc(tokens[i]).delete();
      });
    }
    for (const k of Object.keys(sent)) if (typeof sent[k] === 'number' && now - sent[k] > 2 * 86400000) delete sent[k];
    await sentRef.set(sent);
  }
});
