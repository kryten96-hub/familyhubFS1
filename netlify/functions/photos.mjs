// Corkboard · photo search for activity cards, from Pexels (free to use, no attribution required, but we show it anyway).
// Needs PEXELS_API_KEY set in Netlify (Site configuration → Environment variables). Get a free key at pexels.com/api.
// Never put the key in the app or GitHub. Only the search words are sent to Pexels, nothing about the family.
import { who, appOk } from "../lib/guard.mjs";
const recent = new Map(); // best-effort limit per account: 30 searches a minute

export default async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const u = await who(req); if (!u) return Response.json({ error: "Sign in with your family account to use this" }, { status: 401 });
  if (!(await appOk(req))) return Response.json({ error: "Please update Corkboard and try again" }, { status: 403 });
  const key = process.env.PEXELS_API_KEY; if (!key) return Response.json({ error: "Photos aren't set up on this site yet" }, { status: 404 });
  const now = Date.now(), L = (recent.get(u.uid) || []).filter((t) => now - t < 60000); if (L.length >= 30) return Response.json({ error: "Too many searches. Try again in a minute" }, { status: 429 });
  L.push(now); recent.set(u.uid, L);
  let b = {}; try { b = await req.json(); } catch {}
  const q = String(b.q || "").replace(/[^\p{L}\p{N} '\-]/gu, " ").trim().slice(0, 60);
  if (!q) return Response.json({ error: "Say what to search for" }, { status: 400 });
  const r = await fetch("https://api.pexels.com/v1/search?per_page=12&orientation=landscape&size=medium&query=" + encodeURIComponent(q), { headers: { Authorization: key } });
  if (!r.ok) return Response.json({ error: "Photos didn't load this time" }, { status: 502 });
  const j = await r.json();
  const photos = (j.photos || []).map((p) => ({ id: p.id, alt: String(p.alt || "").slice(0, 120), by: String(p.photographer || "").slice(0, 60), c: /^#[0-9a-f]{6}$/i.test(p.avg_color || "") ? p.avg_color : "" })).filter((p) => Number.isInteger(p.id));
  return Response.json({ photos }, { headers: { "cache-control": "no-store" } });
};
export const config = { path: "/api/photos" };
