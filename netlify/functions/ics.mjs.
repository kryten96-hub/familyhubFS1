// Family Hub: reads a council's bin calendar (.ics) for the app.
// Councils' servers often stop other websites reading their calendars directly, so the app asks this
// small Netlify function instead. It only fetches https calendar files, only returns real calendars,
// and keeps nothing.
export default async (req) => {
  const url = new URL(req.url).searchParams.get("url") || "";
  let target;
  try { target = new URL(url); } catch { return new Response("Bad link", { status: 400 }); }
  if (target.protocol !== "https:") return new Response("Only https links", { status: 400 });
  try {
    const r = await fetch(target, { redirect: "follow", headers: { accept: "text/calendar, */*" } });
    if (!r.ok) return new Response("Calendar unavailable", { status: 502 });
    const text = await r.text();
    if (!/^\s*BEGIN:VCALENDAR/i.test(text) || text.length > 2_000_000) return new Response("Not a calendar", { status: 422 });
    return new Response(text, { headers: { "content-type": "text/calendar; charset=utf-8", "cache-control": "public, max-age=3600" } });
  } catch {
    return new Response("Calendar unavailable", { status: 502 });
  }
};
export const config = { path: "/api/ics" };
