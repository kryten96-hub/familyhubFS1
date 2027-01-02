// Corkboard · Scan a cookbook page. Reads photos of one recipe (it can run across pages), or the text of a recipe web page, with Claude
// and sends back the name, ingredients and method for the family to check. Photos are not kept.
// Needs ANTHROPIC_API_KEY in Netlify (Site configuration → Environment variables), never in the app.

import { guard } from "../lib/guard.mjs";
import { aiTool } from "../lib/ai.mjs";
const FB_WEB_KEY = process.env.FIREBASE_WEB_KEY || "AIzaSyDS8DRH3ffKUEQZDtJmCuixv_fG7A8FBuQ";
const MODEL = process.env.SCAN_MODEL || "claude-sonnet-5-5";

const TOOL = { name: "recipe", description: "The recipe read from the photos.", input_schema: { type: "object", properties: {
  found: { type: "boolean", description: "false if the photos don't show a recipe" },
  name: { type: "string", description: "Recipe name, as printed, in sentence case" },
  serves: { type: "string", description: "Number of servings, digits only, or empty" },
  time: { type: "string", description: "Total time, short, e.g. 1 hr or 40 mins, or empty" },
  ing: { type: "array", items: { type: "string" }, description: "One ingredient per entry, amount first, UK units, e.g. 600g chicken thighs, diced" },
  steps: { type: "array", items: { type: "string" }, description: "Method steps in order, one per entry, without step numbers" },
  unsure: { type: "array", maxItems: 5, items: { type: "string" }, description: "Words or amounts that were hard to read" } }, required: ["found", "name", "serves", "time", "ing", "steps", "unsure"] } };


export default async (req) => {
  if (req.method !== "POST") return Response.json({ error: "POST only" }, { status: 405 });
  if (!process.env.ANTHROPIC_API_KEY) return Response.json({ error: "Scanning isn't set up on this site yet" }, { status: 503 });
  const G = await guard(req); if (G.res) return G.res; const uid = G.u.uid;
  let b; try { b = await req.json(); } catch { return Response.json({ error: "Bad request" }, { status: 400 }); }
  const pics = (Array.isArray(b.pics) ? b.pics : []).slice(0, 4).map((p) => String(p).match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/)).filter(Boolean);
  const page = typeof b.text === "string" ? b.text.slice(0, 15000) : "";
  if (!pics.length && page.length < 200) return Response.json({ error: "No photos came through" }, { status: 400 });
  if (pics.reduce((a, m) => a + m[2].length, 0) > 5.5e6) return Response.json({ error: "Those photos are too big. Try fewer pages" }, { status: 413 });
  const content = !pics.length ? `This is the text of a recipe web page (a blog or recipe site), with menus and adverts mostly removed. Find the recipe in it and read it exactly as written, for a UK family. Keep amounts as written. Ignore comments, stories and other recipes linked from the page. Don't invent anything that isn't there; if there's no recipe, set found to false.\n\n${page}` : [...pics.map((m) => ({ type: "image", source: { type: "base64", media_type: m[1], data: m[2] } })),
    { type: "text", text: `${pics.length > 1 ? "These photos are pages of one recipe. They may not be in order: put the ingredients and the method together correctly, and list every method step." : "This photo is a page of a recipe."} Read the recipe exactly as printed, for a UK family, including the full method. Keep amounts as written. If a page shows more than one recipe, take the main or first full one. Don't invent anything you can't read; list it in unsure instead.` }];
  try {
    const A = await aiTool({ model: MODEL, max_tokens: 2500, tools: [TOOL], messages: [{ role: "user", content }] }, "recipe");
    if (A.res) return A.res;
    const u = A.input;
    const L = (a, m) => (Array.isArray(a) ? a : []).map((x) => String(x).trim().slice(0, m)).filter(Boolean);
    const out = { found: !!u.found, name: String(u.name || "").slice(0, 80), serves: String(u.serves || "").replace(/\D/g, "").slice(0, 3), time: String(u.time || "").slice(0, 20), ing: L(u.ing, 160).slice(0, 60), steps: L(u.steps, 900).slice(0, 40), unsure: L(u.unsure, 60).slice(0, 5) };
    if (!out.found || !out.ing.length) return Response.json({ error: pics.length ? "Couldn't find a recipe in that photo. Try again with the whole page in view" : "Couldn't find a recipe on that page" }, { status: 422 });
    return Response.json(out);
  } catch { return Response.json({ error: "Scanning didn't work this time" }, { status: 502 }); }
};
export const config = { path: "/api/recipe-scan" };
