// Corkboard · AI helpers: plan the week's dinners, read a letter or appointment card, answer a question
// about the family's own Corkboard, see what's in the fridge, and suggest gifts. The family always checks
// and adds things themselves; nothing is changed here. Photos are read once and not kept.
// Needs ANTHROPIC_API_KEY in Netlify (Site configuration → Environment variables), never in the app.

const FB_WEB_KEY = process.env.FIREBASE_WEB_KEY || "AIzaSyDS8DRH3ffKUEQZDtJmCuixv_fG7A8FBuQ";
const BIG = process.env.ASSIST_MODEL || "claude-sonnet-5-5";
const SMALL = process.env.SMART_MODEL || "claude-haiku-5-5";
const day = new Map(); // best-effort limit per user: 80 calls a day

async function userOf(req) {
  const h = req.headers.get("authorization") || "", tok = h.startsWith("Bearer ") ? h.slice(7) : ""; if (!tok) return "";
  const r = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + FB_WEB_KEY, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idToken: tok }) });
  if (!r.ok) return ""; const u = ((await r.json()).users || [])[0];
  return u && u.localId && (u.email || (u.providerUserInfo || []).length) ? u.localId : "";
}
const S = (v, m) => String(v == null ? "" : v).slice(0, m);
const L = (a, n, m) => (Array.isArray(a) ? a : []).slice(0, n).map((x) => S(x, m)).filter(Boolean);
const pics = (a) => (Array.isArray(a) ? a : []).slice(0, 4).map((p) => String(p).match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/)).filter(Boolean);
const img = (m) => ({ type: "image", source: { type: "base64", media_type: m[1], data: m[2] } });
const str = { type: "string" }, strs = { type: "array", items: { type: "string" } };
const meal = { type: "object", properties: { t: { type: "string", description: "Dinner name, short, as a family would say it" }, why: { type: "string", description: "Why this fits, under 8 words, e.g. Quick, 20 mins" }, mins: { type: "number" },
  ing: { type: "array", items: { type: "string" }, description: "Shopping-style ingredient names with amounts, UK, e.g. 1kg chicken thighs" }, steps: { type: "array", items: { type: "string" }, description: "Short method, 3 to 7 steps" } }, required: ["t", "why", "mins", "ing", "steps"] };

const TOOLS = {
  plan: { name: "plan", description: "Dinners for the nights asked.", input_schema: { type: "object", properties: { meals: { type: "array", items: { type: "object", properties: { d: { type: "string", description: "The date asked, YYYY-MM-DD" }, ...meal.properties }, required: ["d", ...meal.required] } } }, required: ["meals"] } },
  letter: { name: "found", description: "What a family needs to do from this letter, invite or card.", input_schema: { type: "object", properties: {
    title: { type: "string", description: "Short name for what it is, e.g. Year 4 trip to Beamish" },
    events: { type: "array", items: { type: "object", properties: { t: str, d: { type: "string", description: "YYYY-MM-DD" }, m: { type: "string", description: "Start time HH:MM, or empty for all day" }, m2: { type: "string", description: "End time HH:MM or empty" }, who: strs, n: { type: "string", description: "Short note, e.g. place or what to bring" } }, required: ["t", "d", "m", "m2", "who", "n"] } },
    chores: { type: "array", items: { type: "object", properties: { t: { type: "string", description: "A job, starting with a verb, e.g. Pay £12 for the trip on ParentPay" }, due: { type: "string", description: "YYYY-MM-DD or empty" }, who: strs }, required: ["t", "due", "who"] } },
    shop: { type: "array", items: { type: "object", properties: { t: str }, required: ["t"] } } }, required: ["title", "events", "chores", "shop"] } },
  ask: { name: "answer", description: "The answer.", input_schema: { type: "object", properties: { found: { type: "boolean", description: "false if the family's notes don't say" }, a: { type: "string", description: "The answer first, in one or two short sentences" }, refs: { type: "array", maxItems: 4, items: { type: "string" }, description: "The [ids] of the lines used" } }, required: ["found", "a", "refs"] } },
  see: { name: "fridge", description: "Food that can be seen.", input_schema: { type: "object", properties: { items: { type: "array", items: { type: "string" }, description: "Food, plain names, e.g. Chicken thighs, Half a lemon" } }, required: ["items"] } },
  cook: { name: "ideas", description: "Dinner ideas from what they have.", input_schema: { type: "object", properties: { ideas: { type: "array", minItems: 1, maxItems: 3, items: { type: "object", properties: { ...meal.properties, uses: { type: "number", description: "How many of their own items it uses" }, buy: { type: "array", items: { type: "string" }, description: "Anything they'd need to buy, usually nothing" } }, required: [...meal.required, "uses", "buy"] } } }, required: ["ideas"] } },
  gift: { name: "gifts", description: "Gift ideas.", input_schema: { type: "object", properties: { ideas: { type: "array", minItems: 3, maxItems: 5, items: { type: "object", properties: { t: { type: "string", description: "The gift, short" }, why: { type: "string", description: "Under 8 words" }, price: { type: "string", description: "Rough UK price, e.g. About £35" } }, required: ["t", "why", "price"] } } }, required: ["ideas"] } },
};
const food = (b) => { const F = b.food || {}, o = [];
  if (L(F.diet, 10, 40).length) o.push("Every dinner must suit: " + L(F.diet, 10, 40).join(", "));
  if (L(F.likes, 15, 40).length) o.push("They like: " + L(F.likes, 15, 40).join(", "));
  if (L(F.avoid, 15, 40).length) o.push("Avoid: " + L(F.avoid, 15, 40).join(", "));
  if (L(F.no, 20, 60).length) o.push("Don't suggest: " + L(F.no, 20, 60).join(", "));
  return o.join("\n"); };

function build(b) {
  const today = S(b.today, 10);
  if (b.mode === "plan") {
    const nights = (Array.isArray(b.nights) ? b.nights : []).slice(0, 7).map((n) => `${S(n.d, 10)}${n.busy ? " (busy night: under 30 minutes)" : ""}`);
    const keep = (Array.isArray(b.keep) ? b.keep : []).slice(0, 7).map((n) => `${S(n.d, 10)}: ${S(n.t, 60)}`);
    return { model: BIG, tool: "plan", content: `Plan family dinners in the UK for ${S(b.people, 2) || 3} people.\nNights to plan: ${nights.join(", ")}\n${keep.length ? "Already planned (don't change, but share ingredients where it helps): " + keep.join("; ") + "\n" : ""}` +
      `${L(b.recent, 20, 60).length ? "Had recently, don't repeat: " + L(b.recent, 20, 60).join(", ") + "\n" : ""}${L(b.recipes, 40, 60).length ? "Their recipe book: " + L(b.recipes, 40, 60).join(", ") + "\n" : ""}` +
      `Where from: ${b.mix === "book" ? "mostly from their recipe book" : b.mix === "new" ? "all new ideas" : "a mix of their recipes and new ideas"}\n${S(b.useUp, 120) ? "Use up: " + S(b.useUp, 120) + "\n" : ""}${food(b)}\n` +
      `Vary the meals across the week. Pick dinners that share fresh ingredients, so less goes to waste. Keep it everyday family cooking.` };
  }
  if (b.mode === "letter") {
    const P = pics(b.pics); if (!P.length) return null;
    return { model: BIG, tool: "found", content: [...P.map(img), { type: "text", text: `Today is ${today}. Family first names: ${L(b.names, 8, 30).join(", ")}.\nRead this letter, invite or appointment card for a UK family. List calendar events (with dates and times as printed; if no year, use the next one), jobs to do (payments, forms to return, things to book or reply to, with deadlines), and anything to buy. Only use names from the list for who. Leave a list empty if nothing fits. Don't invent details.` }] };
  }
  if (b.mode === "ask") {
    return { model: SMALL, tool: "answer", content: `Today is ${today}. Answer the question using only the family's notes below. Each line starts with an [id]. Give the answer first, plainly. If a line says something is saved in Info, say it's in Info rather than guessing what it says. If the notes don't say, set found false and say so briefly.\n\nQuestion: ${S(b.q, 200)}\n\nNotes:\n${S(b.facts, 24000)}` };
  }
  if (b.mode === "see") {
    const P = pics(b.pics); if (!P.length) return null;
    return { model: BIG, tool: "fridge", content: [...P.map(img), { type: "text", text: "List the food you can clearly see in this fridge or cupboard, as plain UK shopping names. Skip drinks, sauces and condiments unless they're useful for a dinner. Don't guess what's in closed packets unless the label shows it." }] };
  }
  if (b.mode === "cook") {
    return { model: BIG, tool: "ideas", content: `Suggest up to 3 family dinners for tonight in the UK, for ${S(b.people, 2) || 3} people, ready in ${S(b.mins, 3) || 40} minutes or less.\nThey have: ${L(b.have, 40, 40).join(", ")}\nThey usually have in the cupboard: ${L(b.usual, 30, 40).join(", ")}\n${food(b)}\nUse what they have. Only list something to buy if it's really needed, and keep it to one or two things.` };
  }
  if (b.mode === "gift") {
    return { model: SMALL, tool: "gifts", content: `Suggest UK birthday gift ideas.\nFor: ${S(b.who, 30)}${b.age ? ", turning " + S(b.age, 3) : ""}\nInto: ${S(b.into, 200) || "not known"}\nBudget: up to £${S(b.budget, 5) || 50}\nFrom: ${S(b.from, 60)}\n${L(b.past, 10, 60).length ? "Given before, don't repeat: " + L(b.past, 10, 60).join(", ") : ""}\nMake them specific and varied, not generic.` };
  }
  return null;
}

export default async (req) => {
  if (req.method !== "POST") return Response.json({ error: "POST only" }, { status: 405 });
  if (!process.env.ANTHROPIC_API_KEY) return Response.json({ error: "This isn't set up on this site yet" }, { status: 503 });
  let uid = ""; try { uid = await userOf(req); } catch {}
  if (!uid) return Response.json({ error: "Sign in to use this" }, { status: 401 });
  const k = uid + ":" + new Date().toISOString().slice(0, 10), n = (day.get(k) || 0) + 1; if (n > 80) return Response.json({ error: "That's a lot for one day. Try again tomorrow" }, { status: 429 }); day.set(k, n);
  let b; try { b = await req.json(); } catch { return Response.json({ error: "Bad request" }, { status: 400 }); }
  const job = build(b || {}); if (!job) return Response.json({ error: "Nothing to read" }, { status: 400 });
  if (Array.isArray(job.content) && job.content.reduce((a, c) => a + (c.source ? c.source.data.length : 0), 0) > 5.5e6) return Response.json({ error: "Those photos are too big. Try fewer" }, { status: 413 });
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: job.model, max_tokens: 3000, tools: [TOOLS[b.mode === "letter" ? "letter" : b.mode]], tool_choice: { type: "tool", name: job.tool }, messages: [{ role: "user", content: job.content }] }) });
    if (!r.ok) { let t = ""; try { t = await r.text(); } catch {} return /credit balance is too low/i.test(t) ? Response.json({ error: "The AI credit has run out. Top up in the Claude Console", code: "credit" }, { status: 402 }) : Response.json({ error: "The AI service didn't answer" }, { status: 502 }); }
    const j = await r.json(), u = ((j.content || []).find((c) => c.type === "tool_use") || {}).input || {};
    return Response.json(u);
  } catch { return Response.json({ error: "That didn't work this time" }, { status: 502 }); }
};
export const config = { path: "/api/assist" };
