// Family Hub · Smart actions (AI). Reads one family message, or the text of a letter, and returns suggested actions.
// The app always shows these for the family to check before anything is added.
// Needs ANTHROPIC_API_KEY set in Netlify (Site configuration → Environment variables). Never put the key in the app.
// Only the text sent here is used. Nothing is stored, and the API doesn't use it for training.

const FB_WEB_KEY = process.env.FIREBASE_WEB_KEY || "AIzaSyDS8DRH3ffKUEQZDtJmCuixv_fG7A8FBuQ"; // the public web key the app already uses
const MODEL = process.env.SMART_MODEL || "claude-haiku-5-5";
const recent = new Map(); // best-effort limit per user: 20 requests a minute

const MSG_TOOL = {
  name: "actions",
  description: "The practical actions in the family message. Empty arrays when there are none.",
  input_schema: {
    type: "object",
    properties: {
      shop: { type: "array", items: { type: "object", properties: { t: { type: "string", description: "Item to buy, short, e.g. Milk" } }, required: ["t"] } },
      events: { type: "array", items: { type: "object", properties: {
        t: { type: "string", description: "Short event title, e.g. Otis's haircut" },
        d: { type: "string", description: "Date YYYY-MM-DD" },
        m: { type: "string", description: "Start time HH:MM (24 hour), or empty if all day / not known" },
        who: { type: "array", items: { type: "string" }, description: "Names from the family list it's for" },
        n: { type: "string", description: "Short note, e.g. where, or what to bring. Empty if none" } }, required: ["t", "d"] } },
      chores: { type: "array", items: { type: "object", properties: {
        t: { type: "string", description: "Short task, e.g. Book the haircut" },
        who: { type: "array", items: { type: "string" } },
        maybe: { type: "boolean", description: "True if it's only implied, so the family should choose" } }, required: ["t"] } }
    },
    required: ["shop", "events", "chores"]
  }
};
const LETTER_TOOL = {
  name: "appointment",
  description: "The main appointment or event in the letter.",
  input_schema: { type: "object", properties: {
    t: { type: "string", description: "Short title, e.g. Cardiology appointment" },
    d: { type: "string", description: "Date YYYY-MM-DD, or empty if none" },
    m: { type: "string", description: "Time HH:MM (24 hour), or empty" },
    who: { type: "array", items: { type: "string" }, description: "Names from the family list it's for, if the letter names them" },
    where: { type: "string", description: "Place, e.g. Clinic 3, Freeman Hospital. Empty if none" },
    bring: { type: "string", description: "Anything to bring or do beforehand, briefly. Empty if none" } }, required: ["t", "d", "m", "where", "bring"] }
};

const aiFail = async (r) => { let t = ""; try { t = await r.text(); } catch {} return /credit balance is too low/i.test(t) ? Response.json({ error: "The AI credit has run out. Top up in the Claude Console", code: "credit" }, { status: 402 }) : Response.json({ error: "The AI service didn't answer" }, { status: 502 }); };
async function userOf(req) {
  const h = req.headers.get("authorization") || ""; const tok = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (!tok) return "";
  const r = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + FB_WEB_KEY, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idToken: tok }) });
  if (!r.ok) return ""; const j = await r.json(); const u = (j.users || [])[0];
  return u && u.localId && (u.email || (u.providerUserInfo || []).length) ? u.localId : "";
}

export default async (req) => {
  if (req.method !== "POST") return Response.json({ error: "POST only" }, { status: 405 });
  if (!process.env.ANTHROPIC_API_KEY) return Response.json({ error: "Smart actions aren't set up yet" }, { status: 501 });
  let uid = ""; try { uid = await userOf(req); } catch {}
  if (!uid) return Response.json({ error: "Sign in to use smart actions" }, { status: 401 });
  const now = Date.now(), L = (recent.get(uid) || []).filter((t) => now - t < 60000); if (L.length >= 20) return Response.json({ error: "Too many at once" }, { status: 429 }); L.push(now); recent.set(uid, L);
  let b; try { b = await req.json(); } catch { return Response.json({ error: "Bad request" }, { status: 400 }); }
  const kind = b.kind === "letter" ? "letter" : "msg", text = String(b.text || "").slice(0, kind === "letter" ? 6000 : 1500).trim();
  if (text.length < 3) return Response.json({ error: "Nothing to read" }, { status: 400 });
  const names = (Array.isArray(b.names) ? b.names : []).map(String).slice(0, 12), list = (Array.isArray(b.list) ? b.list : []).map(String).slice(0, 80);
  const today = /^\d{4}-\d{2}-\d{2}$/.test(b.today || "") ? b.today : new Date().toISOString().slice(0, 10), wd = new Date(today + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
  const sys = kind === "msg"
    ? `You read one message from a UK family's group chat and pull out the practical actions in it, for the family to check. Today is ${wd} ${today} (UK). Family names: ${names.join(", ") || "none given"}. Already on the shopping list: ${list.join(", ") || "nothing"}.
Rules: only include what the message asks for or plans; if the writer says they're getting something themselves, or it's chat, news or a question with no task, return empty arrays. Shopping: one item each, short UK names, skip anything already on the list. Events: things happening at a time or on a day; work out dates from today ("Saturday" is the coming Saturday, "tomorrow" is the next day); if only "morning" use 10:00, "afternoon" 14:00, "evening" 18:00; use empty time if unknown. Chores: tasks to do that aren't shopping or events, e.g. "book the haircut" when an appointment still needs booking (set maybe true if it's only implied). Only use names from the family list in "who". Keep titles short. British spelling.`
    : `You read the text of a letter, email or screenshot (read by a phone camera, so it may have errors) and find the main appointment or event, for a UK family to check. Today is ${wd} ${today}. Family names: ${names.join(", ") || "none given"}. Ignore phone numbers, reference numbers and cancellation instructions. Use empty strings when something isn't in the text. British spelling.`;
  const tool = kind === "msg" ? MSG_TOOL : LETTER_TOOL;
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: MODEL, max_tokens: 800, system: sys, tools: [tool], tool_choice: { type: "tool", name: tool.name }, messages: [{ role: "user", content: text }] }) });
    if (!r.ok) return aiFail(r);
    const j = await r.json(), out = (j.content || []).find((c) => c.type === "tool_use");
    if (!out) return Response.json({ error: "No answer" }, { status: 502 });
    return Response.json(out.input, { headers: { "cache-control": "no-store" } });
  } catch { return Response.json({ error: "The AI service didn't answer" }, { status: 502 }); }
};
export const config = { path: "/api/smart" };
