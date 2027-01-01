// Corkboard · Research this. Asks a few questions about what the family wants, researches it on the web,
// and checks eBay for real listings. The family always decides and buys; nothing is bought here.
// Needs in Netlify (Site configuration → Environment variables), never in the app:
//   ANTHROPIC_API_KEY                         the AI (and its web search)
//   EBAY_CLIENT_ID, EBAY_CLIENT_SECRET        optional: eBay listings and photos (free eBay developer account)
// Each call is kept short (under Netlify's time limit); the app calls again to carry on when needed.

import { guard } from "../lib/guard.mjs";
import { aiPost, aiTool, aiFail as aiFail2 } from "../lib/ai.mjs";
const FB_WEB_KEY = process.env.FIREBASE_WEB_KEY || "AIzaSyDS8DRH3ffKUEQZDtJmCuixv_fG7A8FBuQ";
const ASK_MODEL = process.env.SMART_MODEL || "claude-haiku-5-5";
const RUN_MODEL = process.env.RESEARCH_MODEL || "claude-sonnet-5-5";

const ASK_TOOL = { name: "questions", description: "Extra questions that matter for this kind of item, plus likely must-haves.", input_schema: { type: "object", properties: {
  about: { type: "string", description: "What kind of thing this is, plural and lower case, e.g. bikes, sofas, cars" },
  qs: { type: "array", maxItems: 3, items: { type: "object", properties: {
    id: { type: "string" }, q: { type: "string", description: "Short question, e.g. Where will he ride it?" },
    opts: { type: "array", minItems: 2, maxItems: 4, items: { type: "string" }, description: "Short answers, 1-3 words each" },
    def: { type: "string", description: "The most likely answer, one of opts" } }, required: ["id", "q", "opts", "def"] } },
  must: { type: "array", maxItems: 6, items: { type: "string" }, description: "Common must-have features, 1-3 words each" } }, required: ["about", "qs", "must"] } };
const PICKS_TOOL = { name: "picks", description: "The researched shortlist for the family.", input_schema: { type: "object", properties: {
  summary: { type: "string", description: "One short sentence, e.g. 3 picks under £250" },
  picks: { type: "array", minItems: 1, maxItems: 3, items: { type: "object", properties: {
    name: { type: "string", description: "Model name, as sold" },
    label: { type: "string", description: "Best overall, Cheapest good, Stretch pick, or similar (2-3 words)" },
    price: { type: "string", description: "Typical UK price, short, e.g. From £229 new, £140 used" },
    why: { type: "string", description: "One line on why it suits them" },
    note: { type: "string", description: "One line trade-off or tip" },
    shop: { type: "string", description: "A good UK place to buy it new" },
    url: { type: "string", description: "Link to that product page, or empty" },
    img: { type: "string", description: "Direct image URL (jpg, png or webp) of this product from a page you read, or empty" },
    ebay: { type: "string", description: "A short eBay search for this model, e.g. Trail 24 kids bike" } }, required: ["name", "label", "price", "why", "note", "shop", "url", "img", "ebay"] } },
  avoid: { type: "array", maxItems: 2, items: { type: "object", properties: { t: { type: "string" }, why: { type: "string" } }, required: ["t", "why"] } },
  ebay: { type: "string", description: "A short general eBay search for this need, e.g. kids mountain bike 24 inch" },
  ebayNot: { type: "array", maxItems: 6, items: { type: "string" }, description: "Single words that mark eBay listings to leave out, from what's worth avoiding or doesn't fit their answers, e.g. suspension, toy, spares. Empty if none" } }, required: ["summary", "picks", "avoid", "ebay", "ebayNot"] } };

const aiFail = aiFail2;
const ai = (body) => fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" }, body: JSON.stringify(body) });
const briefText = (b) => {
  const B = b.brief || {}, L = [`Item: ${B.item || "something"}`];
  if (B.who) L.push(`For: ${B.who}${B.age ? ", age " + B.age : ""}`); if (B.budget) L.push(`Budget: up to £${B.budget}`); if (B.by) L.push(`Needed: ${B.by}`);
  L.push(`New or used: ${B.used === "new" ? "new only" : B.used === "used" ? "used is fine" : "either"}`); if (B.used !== "new" && B.grade) L.push(`Lowest used condition accepted: ${B.grade}`);
  Object.entries(B.answers || {}).forEach(([q, a]) => L.push(`${q} ${a}`)); if ((B.must || []).length) L.push(`Must-haves: ${B.must.join(", ")}`); if (B.notes) L.push(`Also: ${B.notes}`); const W = {}; (Array.isArray(B.prefs) ? B.prefs : []).slice(0, 12).forEach((w) => { const k = String((w && w.k) || "Other").slice(0, 10), v = String((w && w.v) || "").slice(0, 40); if (v) (W[k] = W[k] || []).push(v); });
  if (W.Brand) L.push(`Brands they'd like (look at these first, but include a better option if there is one): ${W.Brand.join(", ")}`); if (W.Colour) L.push(`Colours they'd like: ${W.Colour.join(", ")}`);
  if (W.Size) L.push(`Size: ${W.Size.join(", ")}`); if (W.Avoid) L.push(`Avoid, and leave out of the picks and eBay: ${W.Avoid.join(", ")}`); if (W.Other) L.push(`Other wishes: ${W.Other.join("; ")}`); if (B.room) L.push(`Room: ${B.room}`);
  return L.map(String).map((s) => s.slice(0, 200)).join("\n");
};

/* eBay (official Browse API) */
let ebTok = { t: "", exp: 0 };
async function ebayToken() {
  if (ebTok.t && Date.now() < ebTok.exp) return ebTok.t;
  const r = await fetch("https://api.ebay.com/identity/v1/oauth2/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", authorization: "Basic " + Buffer.from(process.env.EBAY_CLIENT_ID + ":" + process.env.EBAY_CLIENT_SECRET).toString("base64") }, body: "grant_type=client_credentials&scope=" + encodeURIComponent("https://api.ebay.com/oauth/api_scope") });
  if (!r.ok) throw new Error("eBay sign-in failed"); const j = await r.json(); ebTok = { t: j.access_token, exp: Date.now() + (j.expires_in - 120) * 1000 }; return ebTok.t;
}
// eBay condition ids: 1000 new, 1500 new other, 2750 like new, 2010/2020/2030 refurbished grades, 3000 used, 4000 very good, 5000 good
const COND = { new: "1000|1500", "Like new": "1000|1500|2750|2010", "Very good": "1000|1500|2750|2010|2020|4000", Good: "1000|1500|2750|2010|2020|2030|3000|4000|5000" };
async function ebaySearch(q, { max, used, grade, limit = 12 } = {}) {
  const tok = await ebayToken(), f = ["deliveryCountry:GB", "itemLocationCountry:GB", "priceCurrency:GBP"];
  if (max) f.push(`price:[..${Math.round(max)}]`); f.push(`conditionIds:{${used === "new" ? COND.new : COND[grade] || COND["Very good"]}}`);
  const u = "https://api.ebay.com/buy/browse/v1/item_summary/search?" + new URLSearchParams({ q: String(q).slice(0, 100), limit: String(limit), filter: f.join(",") });
  const r = await fetch(u, { headers: { authorization: "Bearer " + tok, "X-EBAY-C-MARKETPLACE-ID": "EBAY_GB", "X-EBAY-C-ENDUSERCTX": "contextualLocation=country=GB" } });
  if (!r.ok) throw new Error("eBay search failed"); const j = await r.json();
  return { total: j.total || 0, items: (j.itemSummaries || []).map((x) => ({ t: x.title, p: x.price ? "£" + Number(x.price.value).toFixed(0) : "", pv: x.price ? Number(x.price.value) : 0, post: x.shippingOptions && x.shippingOptions[0] && x.shippingOptions[0].shippingCost ? Number(x.shippingOptions[0].shippingCost.value) : null, cond: x.condition || "", img: (x.image && x.image.imageUrl) || (x.thumbnailImages && x.thumbnailImages[0] && x.thumbnailImages[0].imageUrl) || "", imgs: [x.image && x.image.imageUrl, ...(x.additionalImages || []).map((a) => a.imageUrl)].filter(Boolean).slice(0, 4), url: x.itemWebUrl || "", loc: (x.itemLocation && (x.itemLocation.city || x.itemLocation.postalCode)) || "", auction: (x.buyingOptions || []).includes("AUCTION") && !(x.buyingOptions || []).includes("FIXED_PRICE"), seller: x.seller ? x.seller.feedbackPercentage : "" })) };
}

const FIND_TOOL = { name: "found", description: "Real local options found on the web for the family.", input_schema: { type: "object", properties: {
  summary: { type: "string", description: "One short sentence, e.g. 3 football clubs near Gosforth on Saturday mornings" },
  items: { type: "array", minItems: 0, maxItems: 8, items: { type: "object", properties: {
    name: { type: "string", description: "The club, class or venue's own name" },
    what: { type: "string", description: "What it is, under 10 words, e.g. Under 9s football, all abilities" },
    when: { type: "string", description: "Day and time if known, e.g. Sat 9:30am, or empty" },
    price: { type: "string", description: "Price as published, e.g. £4 a session, or empty if not shown" },
    where: { type: "string", description: "Area or address, short" },
    url: { type: "string", description: "Its own website or booking page, https" },
    note: { type: "string", description: "One useful detail, under 12 words, e.g. Free first session. No phone numbers" },
    type: { type: "string", description: "Short label, 1-2 words, e.g. Soft play, Trampolines, Pottery, Swimming, Hall hire" },
    ages: { type: "string", description: "Ages it suits if published, e.g. 5-12, or empty" },
    cap: { type: "string", description: "How many it holds if published, e.g. Up to 30 children, or empty" },
    food: { type: "string", description: "yes if food is included in the package, no if not, or empty if unknown" },
    why: { type: "string", description: "Why it fits what the family asked for, under 12 words" } }, required: ["name", "what", "when", "price", "where", "url", "note", "type", "ages", "cap", "food", "why"] } } }, required: ["summary", "items"] } };
const STERMS_TOOL = { name: "sterms", description: "Term dates for a UK college or university, from its own website.", input_schema: { type: "object", properties: {
  found: { type: "boolean", description: "false if its own website doesn't give the dates" },
  name: { type: "string", description: "The college or university's name, as on its website" },
  url: { type: "string", description: "The page the dates came from" },
  year: { type: "string", description: "Academic year, e.g. 2026-27" },
  parts: { type: "array", items: { type: "object", properties: {
    t: { type: "string", description: "e.g. Autumn term, Christmas break, Spring term, Reading week, Easter break, Summer term, Exam period, Half term" },
    k: { type: "string", enum: ["term", "break", "exam", "reading"] },
    d: { type: "string", description: "First day YYYY-MM-DD" }, e: { type: "string", description: "Last day YYYY-MM-DD" } }, required: ["t", "k", "d", "e"] } },
  note: { type: "string", description: "One short line if courses differ, e.g. Medicine starts earlier" } }, required: ["found", "name", "url", "year", "parts"] } };
const TERMS_TOOL = { name: "terms", description: "School holidays for the council's schools, from the council's own website.", input_schema: { type: "object", properties: {
  found: { type: "boolean", description: "false if the council's own site doesn't give the dates" },
  council: { type: "string", description: "The council's name, as on its website" },
  url: { type: "string", description: "The council web page the dates came from" },
  hols: { type: "array", items: { type: "object", properties: {
    t: { type: "string", description: "e.g. February half term, Easter holidays, Christmas holidays, Summer holidays" },
    d: { type: "string", description: "First weekday children are off school, YYYY-MM-DD" },
    e: { type: "string", description: "Last weekday off before school starts again, YYYY-MM-DD" },
    back: { type: "string", description: "The day school starts again, YYYY-MM-DD, or empty" } }, required: ["t", "d", "e"] } },
  note: { type: "string", description: "One short line, e.g. These are for council-run schools. Academies and church schools may differ." } }, required: ["found", "council", "url", "hols", "note"] } };

export default async (req) => {
  if (req.method !== "POST") return Response.json({ error: "POST only" }, { status: 405 });
  const G = await guard(req); if (G.res) return G.res; const uid = G.u.uid;
  let b; try { b = await req.json(); } catch { return Response.json({ error: "Bad request" }, { status: 400 }); }
  const t0 = Date.now();
  try {
    if (b.mode === "ebay") {
      if (!process.env.EBAY_CLIENT_ID || !process.env.EBAY_CLIENT_SECRET) return Response.json({ on: false });
      const o = { max: Number(b.max) || 0, used: b.used, grade: b.grade };
      // the AI's picks come first, searched by name; anything matching the words to avoid is left out
      const not = (Array.isArray(b.not) ? b.not : []).slice(0, 8).map((w) => String(w).toLowerCase().trim()).filter((w) => w.length > 2);
      const ok = (x) => { const t = (x.t || "").toLowerCase(); return !not.some((w) => t.includes(w)); };
      const names = (Array.isArray(b.names) ? b.names : []).slice(0, 3).map((n) => String(n || "").slice(0, 40));
      const [main, ...per] = await Promise.all([b.q ? ebaySearch(b.q, Object.assign({}, o, { limit: 30 })).catch(() => ({ total: 0, items: [] })) : { total: 0, items: [] },
        ...(b.picks || []).slice(0, 3).map((q) => q ? ebaySearch(q, Object.assign({}, o, { limit: 8 })).catch(() => ({ total: 0, items: [] })) : { total: 0, items: [] })]);
      const seen = new Set(), items = [], add = (x, m) => { if (!x.url || seen.has(x.url) || !ok(x)) return; seen.add(x.url); items.push(m ? Object.assign({}, x, { m }) : x); };
      const PART = /\b(mudguards?|fenders?|tyres?|tires?|tubes?|saddles?|seats?|pedals?|grips?|stickers?|decals?|cover|case|charger|cable|spares?|parts?|replacement|brackets?|kickstand|stabilisers?|bell|lights?|lock|bag|manual)\b/i;
      const isModel = (x, name) => { const t = (x.t || "").toLowerCase(); if (PART.test(t) && !PART.test(name)) return false;
        const w = name.toLowerCase().replace(/\(.*?\)/g, " ").split(/[^a-z0-9]+/).filter((y) => y.length > 2 && !/^(19|20)\d\d$/.test(y)), key = w.filter((y) => !/^\d+$/.test(y)), K = key.length ? key : w;
        return !K.length || K.filter((y) => t.includes(y)).length >= Math.min(2, K.length); };
      per.forEach((r, i) => { if (names[i]) r.items = r.items.filter((x) => isModel(x, names[i])); });
      const lists = per.map((r, i) => r.items.filter(ok).slice(0, 4).map((x) => [x, names[i] || ""]));
      for (let k = 0; k < 4; k++) lists.forEach((L) => L[k] && add(...L[k]));
      main.items.forEach((x) => add(x, ""));
      const left = main.items.length - main.items.filter(ok).length, mt = per.reduce((a, r) => a + r.items.filter(ok).length, 0);
      return Response.json({ on: true, total: Math.max(items.length, main.total - left + mt), matched: items.filter((x) => x.m).length, items: items.slice(0, 16), picks: per.map((r) => r.items.filter(ok).slice(0, 3)) }, { headers: { "cache-control": "no-store" } });
    }
    if (!process.env.ANTHROPIC_API_KEY) return Response.json({ error: "Research isn't set up yet" }, { status: 501 });
    if (b.mode === "ask") {
      const B = b.brief || {}, A = await aiTool({ model: ASK_MODEL, max_tokens: 700, tools: [ASK_TOOL],
        system: "A UK family wants to buy something and has asked for research. Suggest up to 3 short multiple-choice questions that most change which product is right (for a bike: where it will be ridden, height, experience; for a sofa: seats, fabric; for a car: mileage, fuel, seats). Don't ask about budget, age, new or used, or when it's needed: those are already asked. British spelling.",
        messages: [{ role: "user", content: `Item: ${String(B.item || "").slice(0, 80)}\nFor: ${String(B.who || "the home").slice(0, 40)}${B.age ? ", age " + B.age : ""}` }] }, "questions");
      return A.res ? A.res : Response.json(A.input || { about: "", qs: [], must: [] });
    }
    if (b.mode === "find") {
      const st = b.state && Array.isArray(b.state.messages) ? b.state : null, venue = b.kind === "venue";
      const q = String(b.q || "").slice(0, 80), area = String(b.area || "").slice(0, 60), who = String(b.who || "").slice(0, 60), when = String(b.when || "").slice(0, 60), extra = String(b.extra || "").slice(0, 300);
      const vb = [b.kinds ? "Kinds of place they'd like: " + String(b.kinds).slice(0, 120) : "", b.count ? (b.kids === 0 ? "Number of guests: " : "Number of children: ") + String(b.count).slice(0, 4) : "", b.age && b.kids !== 0 ? "Age of the birthday child: " + String(b.age).slice(0, 3) : "",
        b.budget ? "Budget for the whole event: " + String(b.budget).slice(0, 30) : "", b.food ? "Food: " + String(b.food).slice(0, 40) : "", b.travel ? "How far they'll travel: " + String(b.travel).slice(0, 30) : "", when ? "Date: " + when : ""].filter(Boolean).join("\n");
      if (!st && (!q || !area)) return Response.json({ error: "Say what you're looking for and roughly where" }, { status: 400 });
      const msgs = st ? st.messages : [{ role: "user", content: venue
        ? `Find places in or near ${area}, UK to hold: ${q}${who ? " for " + who : ""}.\n${vb}${extra ? "\nAlso: " + extra : ""}\n${b.kids === 0 ? "The guests are adults. Only suggest places that fit the number of guests and the budget." : "Only suggest places that fit the number of children, the age and the budget."} If the date is given, prefer places that are open for events on that day.`
        : (b.kinds && String(b.kinds).includes(",")
          ? `Find clubs or classes near ${area}, UK${who ? " for " + who : ""} for each of these: ${String(b.kinds).slice(0, 120)}.${q.replace(String(b.kinds), "").replace(/^[.\s]+/, "") ? " Also: " + q.replace(String(b.kinds), "").replace(/^[.\s]+/, "") : ""}${when ? " Ideally " + when + "." : ""}${extra ? " " + extra + "." : ""} Give 2 options for each kind, and set type to the kind it is for.`
          : `Find ${q} near ${area}, UK${who ? " for " + who : ""}${when ? ", ideally " + when : ""}${extra ? ". " + extra : ""}.`) }];
      let forced = !!(st && st.forced);
      const sys = `You help a UK family find real, current local ${venue ? "party and event venues" : "clubs, classes and activities"}. Search the web. Only list places that really exist, using their own website or booking page, a council or national body listing (for example the FA, Swim England, British Gymnastics or a council leisure centre), never made-up details. Prefer places close to the area given. Give up to 6. If a price or time isn't published, leave it empty rather than guessing. Never include phone numbers. Write the summary as a short plain phrase, for example 5 venues near Gosforth. Use British English.`;
      for (let i = 0; i < 6; i++) {
        if (Date.now() - t0 > 14000) return Response.json({ done: false, state: { messages: msgs, forced } });
        const r = await ai({ model: RUN_MODEL, max_tokens: 2500, system: sys, messages: msgs,
          tools: forced ? [FIND_TOOL] : [{ type: "web_search_20250305", name: "web_search", max_uses: 4, user_location: { type: "approximate", country: "GB", timezone: "Europe/London" } }, FIND_TOOL],
          tool_choice: { type: "auto" } });
        if (!r.ok) return aiFail(r);
        const j = await r.json(), content = j.content || [], out = content.find((c) => c.type === "tool_use" && c.name === "found");
        if (out) { const it = (out.input.items || []).filter((x) => x && x.name && /^https:\/\//.test(String(x.url || ""))); return Response.json({ done: true, result: { summary: out.input.summary || "", items: it } }, { headers: { "cache-control": "no-store" } }); }
        msgs.push({ role: "assistant", content });
        if (j.stop_reason === "pause_turn") continue;
        msgs.push({ role: "user", content: "Now give what you found with the found tool." }); forced = true;
      }
      return Response.json({ done: false, state: { messages: msgs, forced: true } });
    }
    if (b.mode === "sterms") {
      const st = b.state && Array.isArray(b.state.messages) ? b.state : null, inst = String(b.inst || "").slice(0, 80), kind = b.kind === "college" ? "college" : "university", today = new Date().toISOString().slice(0, 10);
      if (!inst && !st) return Response.json({ error: "Which college or university?" }, { status: 400 });
      const msgs = st ? st.messages : [{ role: "user", content: `${kind === "college" ? "College" : "University"}: ${inst}\nToday: ${today}\nFind its term dates for this academic year and the next if published.` }];
      let forced = !!(st && st.forced);
      const sys = `You find UK ${kind} term dates for a student. Search the ${kind}'s own official website${kind === "university" ? " (usually ending .ac.uk)" : " (often ending .ac.uk; sixth-form and FE colleges may use their own domain)"}. Never use third-party sites. List the terms (or semesters), breaks between them, reading weeks and exam periods from today for the next 12 months, with first and last days. ${kind === "college" ? "Colleges often follow half terms: include them as breaks." : ""} Never guess dates the page doesn't give. If dates differ by course, use the general ones and say so in the note.`;
      for (let i = 0; i < 6; i++) {
        if (Date.now() - t0 > 14000) return Response.json({ done: false, state: { messages: msgs, forced } });
        const r = await ai({ model: RUN_MODEL, max_tokens: 2500, system: sys, messages: msgs,
          tools: forced ? [STERMS_TOOL] : [{ type: "web_search_20250305", name: "web_search", max_uses: 4, user_location: { type: "approximate", country: "GB", timezone: "Europe/London" } }, STERMS_TOOL],
          tool_choice: { type: "auto" } });
        if (!r.ok) return aiFail(r);
        const j = await r.json(), content = j.content || [], out = content.find((c) => c.type === "tool_use" && c.name === "sterms");
        if (out) return Response.json({ done: true, result: out.input }, { headers: { "cache-control": "no-store" } });
        msgs.push({ role: "assistant", content });
        if (j.stop_reason === "pause_turn") continue;
        msgs.push({ role: "user", content: "Now give the dates with the sterms tool." }); forced = true;
      }
      return Response.json({ done: false, state: { messages: msgs, forced: true } });
    }
    if (b.mode === "terms") {
      const st = b.state && Array.isArray(b.state.messages) ? b.state : null, council = String(b.council || "").slice(0, 80), today = new Date().toISOString().slice(0, 10);
      if (!council && !st) return Response.json({ error: "Which council?" }, { status: 400 });
      const msgs = st ? st.messages : [{ role: "user", content: `Council: ${council}\nToday: ${today}\nFind this council's school term and holiday dates.` }];
      let forced = !!(st && st.forced);
      const sys = `You find UK school holiday dates. Search only the council's own website (it ends .gov.uk; GOV.UK's "School term and holiday dates" page links to it). Use the dates the council sets for its own (community) schools. List every school holiday from today for the next 12 months: half terms, Christmas, Easter and summer. Give the first and last weekday children are off, and the day they go back. Never guess or fill in dates the council's page doesn't give; if a holiday's end isn't given, leave it out. If the council's site doesn't publish dates, set found to false.`;
      for (let i = 0; i < 6; i++) {
        if (Date.now() - t0 > 14000) return Response.json({ done: false, state: { messages: msgs, forced } });
        const r = await ai({ model: RUN_MODEL, max_tokens: 2500, system: sys, messages: msgs,
          tools: forced ? [TERMS_TOOL] : [{ type: "web_search_20250305", name: "web_search", max_uses: 3, allowed_domains: ["gov.uk"], user_location: { type: "approximate", country: "GB", timezone: "Europe/London" } }, TERMS_TOOL],
          tool_choice: { type: "auto" } });
        if (!r.ok) return aiFail(r);
        const j = await r.json(), content = j.content || [], out = content.find((c) => c.type === "tool_use" && c.name === "terms");
        if (out) return Response.json({ done: true, result: out.input }, { headers: { "cache-control": "no-store" } });
        msgs.push({ role: "assistant", content });
        if (j.stop_reason === "pause_turn") continue;
        msgs.push({ role: "user", content: "Now give the dates with the terms tool." }); forced = true;
      }
      return Response.json({ done: false, state: { messages: msgs, forced: true } });
    }
    if (b.mode === "run") {
      const st = b.state && Array.isArray(b.state.messages) ? b.state : null;
      const msgs = st ? st.messages : [{ role: "user", content: briefText(b) + (b.follow ? `\n\nEarlier shortlist: ${String(b.prev || "").slice(0, 600)}\nFollow-up from the family: ${String(b.follow).slice(0, 300)}` : "") }];
      let forced = !!(st && st.forced), sources = (st && st.sources) || 0;
      const sys = `You research things a UK family wants to buy and give them a short, honest shortlist. Today is ${new Date().toISOString().slice(0, 10)}. Use web search to read recent reviews (parents' and owners' views count) and check UK prices. Respect the budget; a "stretch pick" may go up to 15% over. If used is allowed, say roughly what used ones cost. Prefer reliable, well-reviewed products; name real models. Say what to avoid. Give a direct product image URL only if you saw one. Then call the picks tool once. Keep every line short. British spelling.`;
      for (let i = 0; i < 6; i++) {
        if (Date.now() - t0 > 14000) return Response.json({ done: false, state: { messages: msgs, forced, sources } });
        const r = await ai({ model: RUN_MODEL, max_tokens: 2500, system: sys, messages: msgs,
          tools: forced ? [PICKS_TOOL] : [{ type: "web_search_20250305", name: "web_search", max_uses: 4, user_location: { type: "approximate", country: "GB", timezone: "Europe/London" } }, PICKS_TOOL],
          tool_choice: { type: "auto" } });
        if (!r.ok) return aiFail(r);
        const j = await r.json(), content = j.content || [];
        sources += content.filter((c) => c.type === "web_search_tool_result").reduce((s, c) => s + (Array.isArray(c.content) ? c.content.length : 0), 0);
        const out = content.find((c) => c.type === "tool_use" && c.name === "picks");
        if (out) return Response.json({ done: true, result: out.input, sources }, { headers: { "cache-control": "no-store" } });
        msgs.push({ role: "assistant", content });
        if (j.stop_reason === "pause_turn") continue;
        msgs.push({ role: "user", content: "Now give the shortlist with the picks tool." }); forced = true;
      }
      return Response.json({ done: false, state: { messages: msgs, forced: true, sources } });
    }
    return Response.json({ error: "Unknown request" }, { status: 400 });
  } catch (e) { return Response.json({ error: "Research didn't work this time" }, { status: 502 }); }
};
export const config = { path: "/api/research" };
