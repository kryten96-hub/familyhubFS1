// Family Hub: reads the ingredients list from a recipe page.
// Most recipe sites publish a tidy list for search engines (schema.org "Recipe" data). Browsers
// stop the app reading other websites directly, so it asks this small Netlify function instead.
// It only fetches public http(s) web pages, returns just the recipe (or, if the page has no recipe data, its plain text), and keeps nothing.
import { appOk, notApp } from "../lib/guard.mjs";
const PRIVATE = /^(?:localhost|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[?::1\]?$|\[?f[cd][0-9a-f]{2}:|metadata\.)/i;

const safe = (u) => {
  let t;
  try { t = new URL(u); } catch { return null; }
  if (!/^https?:$/.test(t.protocol) || PRIVATE.test(t.hostname) || !t.hostname.includes(".")) return null;
  return t;
};

async function getPage(start) {
  let url = safe(start);
  for (let hop = 0; url && hop < 4; hop++) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 8000);
    const r = await fetch(url, {
      redirect: "manual", signal: ctl.signal,
      headers: { accept: "text/html,application/xhtml+xml", "user-agent": "Mozilla/5.0 (compatible; FamilyHubRecipe/1.0)" },
    }).finally(() => clearTimeout(timer));
    if (r.status >= 300 && r.status < 400 && r.headers.get("location")) { url = safe(new URL(r.headers.get("location"), url).href); continue; }
    if (!r.ok) return "";
    const text = await r.text();
    return text.slice(0, 3_000_000);
  }
  return "";
}

const strip = (s) => String(s).replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&frac12;/g, "½").replace(/&frac14;/g, "¼").replace(/&frac34;/g, "¾").replace(/\s+/g, " ").trim();

/* the method: plain strings, HowToStep {text}, or HowToSection {itemListElement} */
function stepsOf(x, out = []) {
  if (!x) return out;
  if (typeof x === "string") { strip(x).split(/(?<=[.!?])\s+(?=[A-Z])|\n+/).length > 12 ? out.push(strip(x)) : out.push(...strip(x).split(/\n+/).filter(Boolean)); return out; }
  if (Array.isArray(x)) { x.forEach((y) => stepsOf(y, out)); return out; }
  if (typeof x === "object") { if (x.itemListElement) return stepsOf(x.itemListElement, out); if (x.text) out.push(strip(x.text)); else if (x.name) out.push(strip(x.name)); }
  return out;
}
function findRecipe(node) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) { for (const n of node) { const f = findRecipe(n); if (f) return f; } return null; }
  const t = node["@type"];
  if ((Array.isArray(t) ? t : [t]).some((x) => String(x).toLowerCase() === "recipe") && (node.recipeIngredient || node.ingredients)) return node;
  for (const k of ["@graph", "mainEntity", "mainEntityOfPage", "itemListElement", "item"]) { const f = findRecipe(node[k]); if (f) return f; }
  return null;
}

export default async (req) => {
  if (!(await appOk(req))) return notApp();
  const u = new URL(req.url).searchParams.get("u") || "";
  if (!safe(u)) return Response.json({ error: "Bad link" }, { status: 400 });
  try {
    const html = await getPage(u);
    let name = "", ing = [], steps = [], serves = "";
    for (const m of html.matchAll(/<script[^>]*type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
      let j; try { j = JSON.parse(m[1].trim()); } catch { continue; }
      const r = findRecipe(j);
      if (r) { name = strip(r.name || ""); ing = [].concat(r.recipeIngredient || r.ingredients || []).map(strip).filter(Boolean); steps = stepsOf(r.recipeInstructions).filter((x) => x.length > 2).slice(0, 40); serves = strip([].concat(r.recipeYield || [])[0] || ""); break; }
    }
    if (!ing.length) ing = [...html.matchAll(/itemprop=["'](?:recipeIngredient|ingredients)["'][^>]*>([\s\S]*?)<\/(?:li|span|p|div)>/gi)].map((m) => strip(m[1])).filter(Boolean);
    if (!html) return Response.json({ error: "blocked" }, { status: 422 });
    /* no tidy recipe data: send back the page's readable text, so the app can ask the AI to find the recipe in it */
    const pageText = () => { const body = (html.match(/<body[\s\S]*$/i) || [html])[0].replace(/<(script|style|noscript|svg|nav|header|footer|form|aside)[\s\S]*?<\/\1>/gi, " ").replace(/<\/(p|li|h\d|div|br|tr)>/gi, "\n").replace(/<br\s*\/?>/gi, "\n");
      const t = body.split("\n").map(strip).filter((x) => x.length > 1).join("\n").slice(0, 15000); return t.length > 200 ? t : ""; };
    if (!ing.length) return Response.json({ error: "No recipe found", text: pageText() }, { status: 422 });
    /* the ingredients came through but not the method (some sites leave it out, or keep it on another tab): send the page text too */
    return Response.json({ name, ing: ing.slice(0, 60), steps, serves, text: steps.length ? "" : pageText() }, { headers: { "cache-control": "public, max-age=86400" } });
  } catch {
    return Response.json({ error: "Page unavailable" }, { status: 502 });
  }
};
export const config = { path: "/api/recipe" };
