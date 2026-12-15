// Reads a Google Calendar "secret address in iCal format" for a signed-in A* Planner user.
// Browsers cannot fetch calendar.google.com directly (no CORS), so this relays the .ics text.
// Only Google Calendar iCal addresses are accepted, so it cannot be used to fetch anything else.
// Deployed with verify_jwt = true: only signed-in users can call it.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  let url: URL;
  try {
    const body = await req.json();
    url = new URL(String(body?.url ?? "").trim().replace(/^webcal:\/\//i, "https://"));
  } catch {
    return json({ error: "bad-url" }, 400);
  }
  if (url.protocol !== "https:" || url.hostname !== "calendar.google.com" || !url.pathname.startsWith("/calendar/ical/") || !url.pathname.endsWith(".ics")) {
    return json({ error: "not-google-ical" }, 400);
  }
  try {
    const r = await fetch(url.toString(), { redirect: "manual", headers: { Accept: "text/calendar" } });
    if (r.status !== 200) return json({ error: "fetch", status: r.status }, 502);
    const text = await r.text();
    if (text.length > 8_000_000) return json({ error: "too-large" }, 413);
    if (!text.includes("BEGIN:VCALENDAR")) return json({ error: "not-calendar" }, 502);
    return new Response(text, { headers: { ...cors, "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "no-store" } });
  } catch {
    return json({ error: "fetch" }, 502);
  }
});
