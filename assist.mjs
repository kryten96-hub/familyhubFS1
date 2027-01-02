// Corkboard · AI helpers: plan the week's dinners, read a letter or appointment card, answer a question
// about the family's own Corkboard, see what's in the fridge, and suggest gifts. The family always checks
// and adds things themselves; nothing is changed here. Photos are read once and not kept.
// Needs ANTHROPIC_API_KEY in Netlify (Site configuration → Environment variables), never in the app.

import { guard } from "../lib/guard.mjs";
import { aiTool } from "../lib/ai.mjs";
const FB_WEB_KEY = process.env.FIREBASE_WEB_KEY || "AIzaSyDS8DRH3ffKUEQZDtJmCuixv_fG7A8FBuQ";
const BIG = process.env.ASSIST_MODEL || "claude-sonnet-5-5";
const SMALL = process.env.SMART_MODEL || "claude-haiku-5-5";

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
    shop: { type: "array", items: { type: "object", properties: { t: str }, required: ["t"] } },
    already: { type: "array", description: "Jobs from the letter you left out because they are already on the family's chore list: give the chore list's own wording", items: str } }, required: ["title", "events", "chores", "shop", "already"] } },
  ask: { name: "answer", description: "The answer.", input_schema: { type: "object", properties: { found: { type: "boolean", description: "false if the family's notes don't say" }, a: { type: "string", description: "The answer first, in one or two short sentences" }, refs: { type: "array", maxItems: 4, items: { type: "string" }, description: "The [ids] of the lines used" } }, required: ["found", "a", "refs"] } },
  see: { name: "fridge", description: "Food that can be seen.", input_schema: { type: "object", properties: { items: { type: "array", items: { type: "string" }, description: "Food, plain names, e.g. Chicken thighs, Half a lemon" } }, required: ["items"] } },
  cook: { name: "ideas", description: "Dinner ideas from what they have.", input_schema: { type: "object", properties: { ideas: { type: "array", minItems: 1, maxItems: 3, items: { type: "object", properties: { ...meal.properties, uses: { type: "number", description: "How many of their own items it uses" }, buy: { type: "array", items: { type: "string" }, description: "Anything they'd need to buy, usually nothing" } }, required: [...meal.required, "uses", "buy"] } } }, required: ["ideas"] } },
  gift: { name: "gifts", description: "Gift ideas.", input_schema: { type: "object", properties: { ideas: { type: "array", minItems: 3, maxItems: 5, items: { type: "object", properties: { t: { type: "string", description: "The gift, short" }, why: { type: "string", description: "Under 8 words" }, price: { type: "string", description: "Rough UK price, e.g. About £35" } }, required: ["t", "why", "price"] } } }, required: ["ideas"] } },
};
TOOLS.idea = { name: "ideas", description: "Dinner ideas for one night.", input_schema: { type: "object", properties: { ideas: { type: "array", minItems: 3, maxItems: 4, items: meal } }, required: ["ideas"] } };
TOOLS.bespoke = { name: "invite", description: "A bespoke invitation design.", input_schema: { type: "object", properties: {
  h: { type: "string", description: "Headline, under 7 words, e.g. Leo is levelling up to 9! or Ten years of Kate and Sam" },
  p: { type: "string", description: "Two short sentences inviting guests, mentioning the place and what's happening, in a voice that fits the occasion" },
  foot: { type: "string", description: "A short fun line for the bottom, under 8 words, e.g. Black and white kit welcome" },
  c1: { type: "string", description: "Main background colour, hex like #2e6b1a, matching the interests" }, c2: { type: "string", description: "Second colour for a gradient, hex" },
  em: { type: "string", description: "2 or 3 emoji that fit the interests, nothing else" } }, required: ["h", "p", "foot", "c1", "c2", "em"] } };
TOOLS.sortit = { name: "plan", description: "A plan for meeting up.", input_schema: { type: "object", properties: {
  best: { type: "number", description: "Index of the best free slot in the list given" },
  why: { type: "string", description: "Why that slot, under 10 words" },
  msg: { type: "string", description: "A friendly WhatsApp message to the group, first person, under 50 words, offering the best slot and one other, and asking them to reply" },
  kit: { type: "array", items: { type: "string" }, description: "Up to 5 things to bring, short" },
  book: { type: "string", description: "What to search for to book it, e.g. Gosforth Park golf tee times, or empty if no booking is needed" } }, required: ["best", "why", "msg", "kit", "book"] } };
TOOLS.bill = { name: "bill", description: "The bill's details.", input_schema: { type: "object", properties: {
  t: { type: "string", description: "Short name, e.g. Energy, Rent, WiFi, Water, TV licence" }, amt: { type: "number", description: "Amount to pay this time, in pounds, e.g. 48.20. 0 if not shown" },
  due: { type: "string", description: "Next due or payment date YYYY-MM-DD, or empty" }, rep: { type: "string", enum: ["m", "q", "y", "n"], description: "m monthly, q every 3 months, y yearly, n one-off" } }, required: ["t", "amt", "due", "rep"] } };
TOOLS.handbook = { name: "dates", description: "Assessment dates from a module handbook or assignment brief.", input_schema: { type: "object", properties: {
  module: { type: "string", description: "Module name, short, e.g. Cognitive Psychology" },
  items: { type: "array", items: { type: "object", properties: { t: { type: "string", description: "Short title, e.g. Essay: memory and sleep" }, k: { type: "string", enum: ["due", "exam"] }, d: { type: "string", description: "YYYY-MM-DD, or empty if not given" }, m: { type: "string", description: "Time HH:MM for exams, or empty" }, n: { type: "string", description: "Short note, e.g. 2,000 words, upload to Moodle, Sports hall" } }, required: ["t", "k", "d", "m", "n"] } } }, required: ["module", "items"] } };
TOOLS.steps = { name: "steps", description: "Steps for a piece of work.", input_schema: { type: "object", properties: { steps: { type: "array", minItems: 3, maxItems: 6, items: { type: "object", properties: { t: { type: "string", description: "The step, starting with a verb, under 6 words" }, d: { type: "string", description: "YYYY-MM-DD, before the deadline" }, n: { type: "string", description: "A short hint, under 6 words" } }, required: ["t", "d", "n"] } } }, required: ["steps"] } };
const food = (b) => { const F = b.food || {}, o = [];
  if (L(F.diet, 10, 40).length) o.push("Every dinner must suit: " + L(F.diet, 10, 40).join(", "));
  if (L(F.likes, 15, 40).length) o.push("They like: " + L(F.likes, 15, 40).join(", "));
  if (L(F.avoid, 15, 40).length) o.push("Avoid: " + L(F.avoid, 15, 40).join(", "));
  if (L(F.no, 20, 60).length) o.push("Don't suggest: " + L(F.no, 20, 60).join(", "));
  if (L(F.goals, 7, 30).length) o.push("This week the family would like: " + L(F.goals, 7, 30).join(", ") + ". Lean towards these, gently. Never mention calories, weight or dieting.");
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
  if (b.mode === "idea") {
    const q = S(b.q, 60);
    return { model: BIG, tool: "ideas", content: `Suggest 4 different family dinners in the UK for ${S(b.people, 2) || 3} people${q ? `, matching what they typed: "${q}"` : ", for a night when they're not sure what to have"}.\n` +
      `${L(b.recipes, 40, 60).length ? "Already in their recipe book, so don't suggest these: " + L(b.recipes, 40, 60).join(", ") + "\n" : ""}${L(b.recent, 30, 60).length ? "Had recently or already shown, don't repeat: " + L(b.recent, 30, 60).join(", ") + "\n" : ""}${food(b)}\n` +
      `Make them varied (different styles and cooking times), everyday home cooking with ingredients from a UK supermarket. UK names and measurements.` };
  }
  if (b.mode === "bespoke") {
    const kids = b.kids !== 0, kind = S(b.kind, 40) || "party";
    const pv = b.prev && typeof b.prev === "object" ? b.prev : null;
    const ask = (S(b.ask, 300) ? "\nWhat they'd like (follow it where you can, as long as it fits the rules below): " + S(b.ask, 300) : "") +
      (pv ? `\nThis is the current design. Change only what they ask for and keep the rest: headline "${S(pv.h, 60)}", words "${S(pv.p, 280)}", footer "${S(pv.foot, 60)}", colours ${S(pv.c1, 7)} and ${S(pv.c2, 7)}, emoji ${S(pv.em, 12)}.` : "");
    if (!kids) return { model: BIG, tool: "invite", content: `Design an invitation for a UK ${kind.toLowerCase()} for adults.\n${S(b.kid, 30) ? "For: " + S(b.kid, 30) + "\n" : ""}${S(b.likes, 160) ? "They're into: " + S(b.likes, 160) + "\n" : ""}Event: ${S(b.t, 80)}\nWhen: ${S(b.when, 60)}\nWhere: ${S(b.place, 80)}${ask}\n` +
      `Write warm, friendly wording in British English that fits the occasion (for an anniversary, gently celebratory; for a BBQ or party, relaxed). Keep the headline about the event itself. Never describe or recreate logos, mascots or characters, and never suggest the event is official or endorsed by any brand or company. Pick tasteful colours with white text readable on them.` };
    return { model: BIG, tool: "invite", content: `Design a children's ${kind.toLowerCase() === "birthday" ? "party" : kind.toLowerCase()} invitation.\nChild: ${S(b.kid, 30) || "the birthday child"}${S(b.age, 3) ? ", turning " + S(b.age, 3) : ""}\n${S(b.likes, 160) ? "They're into: " + S(b.likes, 160) + "\n" : ""}Event: ${S(b.t, 80)}\nWhen: ${S(b.when, 60)}\nWhere: ${S(b.place, 80)}${ask}\n` +
      `Write warm, fun wording in British English that a parent would happily send. You can mention the child's interests by name in the words, but never describe or recreate logos, mascots or characters, and never suggest the event is official or endorsed by any brand, club or company. Keep it kind and suitable for young children. Pick bright colours with white text readable on them.` };
  }
  if (b.mode === "sortit") {
    const slots = (Array.isArray(b.slots) ? b.slots : []).slice(0, 12).map((x, i) => `${i}: ${S(x, 60)}`);
    return { model: SMALL, tool: "plan", content: `Help arrange: ${S(b.act, 60)}${S(b.place, 60) ? " at " + S(b.place, 60) : ""}\nWith: ${S(b.with, 120) || "friends"}\nFree slots in my calendar:\n${slots.join("\n") || "none listed"}\n${S(b.note, 120) ? "Also: " + S(b.note, 120) + "\n" : ""}` +
      `Pick the best slot for this activity (for example daylight for golf or tennis, evenings for a class). Write the message in British English, casual and friendly, no emoji overload.` };
  }
  if (b.mode === "letter") {
    const P = pics(b.pics); if (!P.length) return null;
    return { model: BIG, tool: "found", content: [...P.map(img), { type: "text", text: `Today is ${today}. Family first names: ${L(b.names, 8, 30).join(", ")}.\n${P.length > 1 ? "These photos are pages of one letter. They may not be in order. Read them together as one, for a UK family." : "Read this letter, invite or appointment card for a UK family."} List calendar events (with dates and times as printed; if no year, use the next one), jobs to do (payments, forms to return, things to book or reply to, with deadlines), and anything to buy. Give each real task once: if the letter describes one task in several steps (get a form, fill it in, have it signed, send it), make it one job, with the steps in its note if needed. Keep every job and event title short, under 50 characters. ${L(b.have, 40, 90).length ? `These jobs are already on the family's chore list, so leave out any job that is the same task, even if worded differently, and list those under already: ${L(b.have, 40, 90).join("; ")}. ` : ""}Only use names from the list for who. Leave a list empty if nothing fits. Don't invent details.` }] };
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
  if (b.mode === "bill") {
    const P = pics(b.pics); if (!P.length) return null;
    return { model: BIG, tool: "bill", content: [...P.map(img), { type: "text", text: `Today is ${today}. Read this UK household bill or tenancy agreement. Give a short name for the bill, the amount to pay this time in pounds, the next date it's due or will be taken, and how often it repeats. Never include account numbers, sort codes, card numbers, names or addresses.` }] };
  }
  if (b.mode === "handbook") {
    const P = pics(b.pics); const txt = S(b.text, 12000); if (!P.length && !txt) return null;
    return { model: BIG, tool: "dates", content: [...P.map(img), { type: "text", text: `Today is ${today}. This is from a UK university module handbook or assignment brief.${txt ? "\n\n" + txt : ""}\n\nList every assessment with a deadline (essays, reports, presentations, coursework) as due, and every exam as exam. Use the dates exactly as given; if no year, use the next one. If a date isn't given, leave it empty. Don't invent anything.` }] };
  }
  if (b.mode === "steps") {
    return { model: SMALL, tool: "steps", content: `Today is ${today}. A university student has this piece of work: ${S(b.t, 80)}${S(b.n, 120) ? " (" + S(b.n, 120) + ")" : ""}, due ${S(b.d, 10)}.\nSplit it into 3 to 6 sensible steps with dates, worked back from the deadline, all after today and before the deadline. Leave a day or two spare before it's due.` };
  }
  if (b.mode === "gift") {
    return { model: SMALL, tool: "gifts", content: `Suggest UK birthday gift ideas.\nFor: ${S(b.who, 30)}${b.age ? ", turning " + S(b.age, 3) : ""}\nInto: ${S(b.into, 200) || "not known"}\nBudget: up to £${S(b.budget, 5) || 50}\nFrom: ${S(b.from, 60)}\n${L(b.past, 10, 60).length ? "Given before, don't repeat: " + L(b.past, 10, 60).join(", ") : ""}\nMake them specific and varied, not generic.` };
  }
  return null;
}

export default async (req) => {
  if (req.method !== "POST") return Response.json({ error: "POST only" }, { status: 405 });
  if (!process.env.ANTHROPIC_API_KEY) return Response.json({ error: "This isn't set up on this site yet" }, { status: 503 });
  const G = await guard(req); if (G.res) return G.res; const uid = G.u.uid;
  let b; try { b = await req.json(); } catch { return Response.json({ error: "Bad request" }, { status: 400 }); }
  const job = build(b || {}); if (!job) return Response.json({ error: "Nothing to read" }, { status: 400 });
  if (Array.isArray(job.content) && job.content.reduce((a, c) => a + (c.source ? c.source.data.length : 0), 0) > 5.5e6) return Response.json({ error: "Those photos are too big. Try fewer" }, { status: 413 });
  try {
    const A = await aiTool({ model: job.model, max_tokens: 3000, tools: [TOOLS[b.mode === "letter" ? "letter" : b.mode]], messages: [{ role: "user", content: job.content }] }, job.tool);
    if (A.res) return A.res;
    return Response.json(A.input);
  } catch { return Response.json({ error: "That didn't work this time" }, { status: 502 }); }
};
export const config = { path: "/api/assist" };
