// Corkboard · checks shared by the server functions.
//  1. Who is asking: a real signed-in account (not a guest or anonymous one), from their Firebase ID token.
//  2. App Check: that the request came from the real Corkboard app. Set APPCHECK_PROJECT_NUMBER in Netlify to
//     check it; add APPCHECK_ENFORCE=1 once you've seen it working, and requests without it are refused.
//  3. A daily allowance per account, counted in Firestore (usage/{uid}_{day}). The count is written with the
//     account's own sign-in, and the Firestore rules only let it go up by one, so it can't be reset.
const FB_WEB_KEY = process.env.FIREBASE_WEB_KEY || "AIzaSyDS8DRH3ffKUEQZDtJmCuixv_fG7A8FBuQ";
const PROJECT = process.env.FIREBASE_PROJECT_ID || "family-hub74299";
const DAILY = Number(process.env.AI_DAILY_LIMIT || 150);

export async function who(req) {
  const h = req.headers.get("authorization") || "", tok = h.startsWith("Bearer ") ? h.slice(7) : ""; if (!tok) return null;
  const r = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + FB_WEB_KEY, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idToken: tok }) });
  if (!r.ok) return null; const u = ((await r.json()).users || [])[0];
  return u && u.localId && (u.email || (u.providerUserInfo || []).length) ? { uid: u.localId, tok } : null;
}

/* App Check: the token is a JWT signed by Google; check it with Google's public keys */
let jwks = null, jwksAt = 0;
const b64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
async function appCheckValid(t, num) {
  const [h, p, sig] = String(t || "").split("."); if (!sig) return false;
  const head = JSON.parse(new TextDecoder().decode(b64u(h))), body = JSON.parse(new TextDecoder().decode(b64u(p)));
  if (head.alg !== "RS256") return false;
  if (!jwks || Date.now() - jwksAt > 6 * 3600e3) { const r = await fetch("https://firebaseappcheck.googleapis.com/v1/jwks"); jwks = (await r.json()).keys || []; jwksAt = Date.now(); }
  const jwk = jwks.find((k) => k.kid === head.kid); if (!jwk) return false;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64u(sig), new TextEncoder().encode(h + "." + p)); if (!ok) return false;
  const aud = [].concat(body.aud || []);
  return body.iss === "https://firebaseappcheck.googleapis.com/" + num && aud.includes("projects/" + num) && body.exp * 1000 > Date.now();
}
export async function appOk(req) {
  const num = process.env.APPCHECK_PROJECT_NUMBER; if (!num) return true;
  let ok = false; try { ok = await appCheckValid(req.headers.get("x-firebase-appcheck"), num); } catch {}
  if (!ok) console.warn("App Check token missing or not valid" + (process.env.APPCHECK_ENFORCE === "1" ? ": refused" : ": allowed while not enforced"));
  return ok || process.env.APPCHECK_ENFORCE !== "1";
}

/* the daily allowance, shared by all the AI features */
const mem = new Map();
export async function allowance(u, cost = 1) {
  const day = new Date().toISOString().slice(0, 10), id = `${u.uid}_${day}`;
  const doc = `projects/${PROJECT}/databases/(default)/documents/usage/${id}`;
  try {
    let n = 0;
    for (let i = 0; i < cost; i++) {
      const r = await fetch(`https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents:commit`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + u.tok },
        body: JSON.stringify({ writes: [{ transform: { document: doc, fieldTransforms: [{ fieldPath: "n", increment: { integerValue: "1" } }] } }] }) });
      if (!r.ok) throw new Error("usage " + r.status);
      const j = await r.json(); n = Number(((((j.writeResults || [])[0] || {}).transformResults || [])[0] || {}).integerValue || 0);
    }
    return n <= DAILY;
  } catch (e) { // Firestore unreachable or rules not published yet: fall back to counting in memory
    const k = id, n = (mem.get(k) || 0) + cost; mem.set(k, n); return n <= DAILY;
  }
}
export const tooMuch = () => Response.json({ error: "That's a lot for one day. Try again tomorrow" }, { status: 429 });
export const notApp = () => Response.json({ error: "Please use the Corkboard app" }, { status: 403 });

/* one call does all three; returns { u } or { res } to send back */
export async function guard(req, { cost = 1, needUser = true } = {}) {
  if (!(await appOk(req))) return { res: notApp() };
  if (!needUser) return { u: null };
  let u = null; try { u = await who(req); } catch {}
  if (!u) return { res: Response.json({ error: "Sign in with your family account to use this" }, { status: 401 }) };
  if (!(await allowance(u, cost))) return { res: tooMuch() };
  return { u };
}
