// Corkboard · photo search for activity cards, from Unsplash (free to use; we credit the photographer and Unsplash).
// Needs UNSPLASH_ACCESS_KEY set in Netlify (Site configuration → Environment variables). Make a free app at
// unsplash.com/oauth/applications and copy its Access Key. Never put the key in the app or GitHub.
// Only the search words are sent to Unsplash, nothing about the family.
import { who, appOk } from "../lib/guard.mjs";
const recent = new Map(); // best-effort limit per account: 20 requests a minute
const API = "https://api.unsplash.com";

export default async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const u = await who(req); if (!u) return Response.json({ error: "Sign in with your family account to use this" }, { status: 401 });
  if (!(await appOk(req))) return Response.json({ error: "Please update Corkboard and try again" }, { status: 403 });
  const key = process.env.UNSPLASH_ACCESS_KEY; if (!key) return Response.json({ error: "Photos aren't set up on this site yet" }, { status: 404 });
  const now = Date.now(), L = (recent.get(u.uid) || []).filter((t) => now - t < 60000); if (L.length >= 20) return Response.json({ error: "Too many searches. Try again in a minute" }, { status: 429 });
  L.push(now); recent.set(u.uid, L);
  let b = {}; try { b = await req.json(); } catch {}
  const H = { Authorization: "Client-ID " + key, "Accept-Version": "v1" };
  // Unsplash asks apps to tell it when someone chooses a photo
  if (b.pick) {
    const id = String(b.pick).replace(/[^\w-]/g, "").slice(0, 40); if (!id) return Response.json({ ok: false }, { status: 400 });
    const r = await fetch(`${API}/photos/${id}/download`, { headers: H }); return Response.json({ ok: r.ok });
  }
  const q = String(b.q || "").replace(/[^\p{L}\p{N} '\-]/gu, " ").trim().slice(0, 60);
  if (!q) return Response.json({ error: "Say what to search for" }, { status: 400 });
  const r = await fetch(`${API}/search/photos?per_page=12&orientation=landscape&content_filter=high&query=${encodeURIComponent(q)}`, { headers: H });
  if (r.status === 403) return Response.json({ error: "Too many photo searches this hour. Try again later" }, { status: 429 });
  if (!r.ok) return Response.json({ error: "Photos didn't load this time" }, { status: 502 });
  const j = await r.json();
  const ok = (s) => /^https:\/\/images\.unsplash\.com\//.test(String(s || ""));
  const photos = (j.results || []).filter((p) => p && p.id && p.urls && ok(p.urls.small) && p.user).map((p) => ({
    id: String(p.id).slice(0, 40), u: p.urls.small, t: ok(p.urls.thumb) ? p.urls.thumb : p.urls.small, alt: String(p.alt_description || "").slice(0, 120),
    by: String(p.user.name || "").slice(0, 60), un: String(p.user.username || "").replace(/[^\w-]/g, "").slice(0, 40), c: /^#[0-9a-f]{6}$/i.test(p.color || "") ? p.color : "" }));
  return Response.json({ photos }, { headers: { "cache-control": "no-store" } });
};
export const config = { path: "/api/photos" };
