// Corkboard · Scan a cookbook page. Reads photos of one recipe (it can run across pages) with Claude
// and sends back the name, ingredients and method for the family to check. Photos are not kept.
// Needs ANTHROPIC_API_KEY in Netlify (Site configuration → Environment variables), never in the app.

const FB_WEB_KEY = process.env.FIREBASE_WEB_KEY || "AIzaSyDS8DRH3ffKUEQZDtJmCuixv_fG7A8FBuQ";
const MODEL = process.env.SCAN_MODEL || "claude-sonnet-5-5";
const day = new Map(); // best-effort limit per user: 30 scans a day

const TOOL = { name: "recipe", description: "The recipe read from the photos.", input_schema: { type: "object", properties: {
  found: { type: "boolean", description: "false if the photos don't show a recipe" },
  name: { type: "string", description: "Recipe name, as printed, in sentence case" },
  serves: { type: "string", description: "Number of servings, digits only, or empty" },
  time: { type: "string", description: "Total time, short, e.g. 1 hr or 40 mins, or empty" },
  ing: { type: "array", items: { type: "string" }, description: "One ingredient per entry, amount first, UK units, e.g. 600g chicken thighs, diced" },
  steps: { type: "array", items: { type: "string" }, description: "Method steps in order, one per entry, without step numbers" },
  unsure: { type: "array", maxItems: 5, items: { type: "string" }, description: "Words or amounts that were hard to read" } }, required: ["found", "name", "serves", "time", "ing", "steps", "unsure"] } };

async function userOf(req) {
  const h = req.headers.get("authorization") || "", tok = h.startsWith("Bearer ") ? h.slice(7) : ""; if (!tok) return "";
  const r = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + FB_WEB_KEY, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idToken: tok }) });
  if (!r.ok) return ""; const u = ((await r.json()).users || [])[0];
  return u && u.localId && (u.email || (u.providerUserInfo || []).length) ? u.localId : "";
}

export default async (req) => {
  if (req.method !== "POST") return Response.json({ error: "POST only" }, { status: 405 });
  if (!process.env.ANTHROPIC_API_KEY) return Response.json({ error: "Scanning isn't set up on this site yet" }, { status: 503 });
  let uid = ""; try { uid = await userOf(req); } catch {}
  if (!uid) return Response.json({ error: "Sign in to scan recipes" }, { status: 401 });
  const k = uid + ":" + new Date().toISOString().slice(0, 10), n = (day.get(k) || 0) + 1; if (n > 30) return Response.json({ error: "That's a lot of scans today. Try again tomorrow" }, { status: 429 }); day.set(k, n);
  let b; try { b = await req.json(); } catch { return Response.json({ error: "Bad request" }, { status: 400 }); }
  const pics = (Array.isArray(b.pics) ? b.pics : []).slice(0, 4).map((p) => String(p).match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/)).filter(Boolean);
  if (!pics.length) return Response.json({ error: "No photos came through" }, { status: 400 });
  if (pics.reduce((a, m) => a + m[2].length, 0) > 5.5e6) return Response.json({ error: "Those photos are too big. Try fewer pages" }, { status: 413 });
  const content = [...pics.map((m) => ({ type: "image", source: { type: "base64", media_type: m[1], data: m[2] } })),
    { type: "text", text: `${pics.length > 1 ? "These photos are pages of one recipe, in order." : "This photo is a page of a recipe."} Read the recipe exactly as printed, for a UK family. Keep amounts as written. If a page shows more than one recipe, take the main or first full one. Don't invent anything you can't read; list it in unsure instead.` }];
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: MODEL, max_tokens: 2500, tools: [TOOL], tool_choice: { type: "tool", name: "recipe" }, messages: [{ role: "user", content }] }) });
    if (!r.ok) { let t = ""; try { t = await r.text(); } catch {} return /credit balance is too low/i.test(t) ? Response.json({ error: "The AI credit has run out. Top up in the Claude Console", code: "credit" }, { status: 402 }) : Response.json({ error: "The AI service didn't answer" }, { status: 502 }); }
    const j = await r.json(), u = ((j.content || []).find((c) => c.type === "tool_use") || {}).input || {};
    const L = (a, m) => (Array.isArray(a) ? a : []).map((x) => String(x).trim().slice(0, m)).filter(Boolean);
    const out = { found: !!u.found, name: String(u.name || "").slice(0, 80), serves: String(u.serves || "").replace(/\D/g, "").slice(0, 3), time: String(u.time || "").slice(0, 20), ing: L(u.ing, 160).slice(0, 60), steps: L(u.steps, 900).slice(0, 40), unsure: L(u.unsure, 60).slice(0, 5) };
    if (!out.found || !out.ing.length) return Response.json({ error: "Couldn't find a recipe in that photo. Try again with the whole page in view" }, { status: 422 });
    return Response.json(out);
  } catch { return Response.json({ error: "Scanning didn't work this time" }, { status: 502 }); }
};
export const config = { path: "/api/recipe-scan" };
