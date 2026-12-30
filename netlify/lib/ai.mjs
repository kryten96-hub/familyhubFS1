// Corkboard · shared AI helpers: one retry when the AI service is busy, and a plain reason when it says no.
// Anthropic's error messages never contain the API key, so a short version is safe to pass back to the app.
const URL_ = "https://api.anthropic.com/v1/messages";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export async function aiPost(body, extraHeaders = {}) {
  const go = () => fetch(URL_, { method: "POST", headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", ...extraHeaders }, body: JSON.stringify(body) });
  let r = await go();
  if ([429, 500, 503, 529].includes(r.status)) { await wait(1500); r = await go(); }
  return r;
}
export async function aiFail(r) {
  let t = "", j = null; try { t = await r.text(); j = JSON.parse(t); } catch {}
  const m = String((j && j.error && j.error.message) || t || "").replace(/sk-ant-[\w-]+/g, "[key]").slice(0, 160), type = (j && j.error && j.error.type) || "";
  console.error("AI error", r.status, type, m);
  if (/credit balance is too low/i.test(m)) return Response.json({ error: "The AI credit has run out. Top up in the Claude Console", code: "credit" }, { status: 402 });
  if (/usage limit|spend limit|specified API usage/i.test(m)) return Response.json({ error: "Corkboard's monthly AI limit has been reached. Raise it in the Claude Console under Spend limits", code: "limit" }, { status: 429 });
  if (r.status === 401 || type === "authentication_error") return Response.json({ error: "The AI key in Netlify isn't working. Check ANTHROPIC_API_KEY", code: "key" }, { status: 502 });
  if (r.status === 429 || r.status === 529 || type === "overloaded_error" || type === "rate_limit_error") return Response.json({ error: "The AI is busy right now. Try again in a minute", code: "busy" }, { status: 503 });
  if (r.status === 404 || type === "not_found_error") return Response.json({ error: "The AI model isn't available: " + m, code: "model" }, { status: 502 });
  if (r.status === 400 || r.status === 413) return Response.json({ error: "The AI couldn't take that: " + m, code: "bad" }, { status: 502 });
  return Response.json({ error: "The AI service didn't answer (" + r.status + ")", code: "down" }, { status: 502 });
}
