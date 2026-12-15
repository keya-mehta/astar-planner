// A* Planner: AI feedback on scanned test and exam papers.
// mode "paper":   reads the user's own uploaded files (images/PDF) from the private "papers" bucket
//                 and asks the AI for topics to focus on and topics done well.
// mode "summary": combines the per-paper analyses of one subject into one list (text only).
// Files are downloaded with the caller's own sign-in, so storage rules stop anyone reading another person's papers.
// Uses Google Gemini when the GEMINI_API_KEY secret is set (free tier), otherwise Claude with ANTHROPIC_API_KEY.
// Deployed with verify_jwt = true.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { encodeBase64 } from "jsr:@std/encoding@1/base64";

const MODEL = "claude-sonnet-5-5";
const GEMINI_MODELS = ["gemini-3.5-flash", "gemini-2.5-flash"]; // first one that exists is used
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const clip = (v: unknown, n: number) => String(v ?? "").slice(0, n);

const PAPER_PROMPT = `You are an experienced IGCSE teacher helping a Grade 9 student learn from a marked test or exam paper.
The images/PDF are the student's scanned paper, including the teacher's marking (ticks, crosses, marks awarded) and any written feedback.

Read everything carefully, especially teacher comments and where marks were lost. Then reply with ONLY a JSON object, no other text:
{
  "marks": "total marks if visible, e.g. \\"34/40\\", else null",
  "summary": "2-3 plain sentences on how the paper went overall",
  "focus": [ { "topic": "short syllabus topic or skill", "detail": "one sentence: what went wrong and what to practise" } ],
  "strengths": [ { "topic": "short syllabus topic or skill", "detail": "one sentence: what was done well" } ]
}
Rules: 2-8 items per list, most important first. Use the subject's real topic names (e.g. "Rates of reaction", "Quadratic equations", "Poetry: language analysis"). Base everything on what is on the paper; do not invent questions. If a page is unreadable, say so in the summary. Write directly to the student ("you"), in simple words.`;

const SUMMARY_PROMPT = `You are an experienced IGCSE teacher. Below are AI analyses of several marked papers for ONE subject of a Grade 9 student.
Combine them into one overview. Merge topics that mean the same thing, and put topics that come up on several papers first. Reply with ONLY a JSON object:
{
  "summary": "2-3 plain sentences on the overall pattern",
  "focus": [ { "topic": "...", "detail": "one sentence", "count": number of papers it came up in } ],
  "strengths": [ { "topic": "...", "detail": "one sentence", "count": number } ]
}
At most 10 items per list. Write directly to the student ("you"), in simple words.`;

function parseJSON(text: string) {
  const s = text.indexOf("{"), e = text.lastIndexOf("}");
  if (s < 0 || e < s) throw new Error("no-json");
  const o = JSON.parse(text.slice(s, e + 1));
  const list = (a: unknown) => (Array.isArray(a) ? a : []).slice(0, 12).map((x: any) => ({
    topic: clip(x?.topic, 120), detail: clip(x?.detail, 400), ...(x?.count != null ? { count: Number(x.count) || 1 } : {}),
  })).filter((x) => x.topic);
  return { marks: o.marks ? clip(o.marks, 40) : null, summary: clip(o.summary, 800), focus: list(o.focus), strengths: list(o.strengths) };
}

async function askClaude(key: string, system: string, content: unknown[]) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: 2000, system, messages: [{ role: "user", content }] }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error?.type === "authentication_error" ? "bad-key" : data?.error?.type === "rate_limit_error" || data?.error?.type === "overloaded_error" ? "busy" : "ai-failed");
  const text = (data.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  return parseJSON(text);
}

// Gemini takes the same content, converted to its own format.
async function askGemini(key: string, system: string, content: any[]) {
  const parts = content.map((c) => c.type === "text" ? { text: c.text } : { inline_data: { mime_type: c.source.media_type, data: c.source.data } });
  let lastErr = "ai-failed";
  for (const model of GEMINI_MODELS) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts }], generationConfig: { responseMimeType: "application/json", maxOutputTokens: 8192 } }),
    });
    const data = await r.json().catch(() => ({}));
    if (r.status === 404) { lastErr = "ai-failed"; continue; }
    if (!r.ok) {
      const msg = JSON.stringify(data?.error || "");
      throw new Error(/API_KEY_INVALID|API key not valid|PERMISSION_DENIED/i.test(msg) ? "bad-key" : r.status === 429 || r.status === 503 ? "busy" : "ai-failed");
    }
    const text = (data?.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || "").join("");
    return parseJSON(text);
  }
  throw new Error(lastErr);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  const gkey = Deno.env.get("GEMINI_API_KEY"), akey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!gkey && !akey) return json({ error: "no-key" }, 503);
  const ask = (system: string, content: any[]) => gkey ? askGemini(gkey, system, content) : askClaude(akey!, system, content);
  const auth = req.headers.get("Authorization") || "";
  const ur = await fetch(`${SB_URL}/auth/v1/user`, { headers: { Authorization: auth, apikey: SB_ANON } });
  const user = ur.ok ? await ur.json() : null;
  if (!user?.id) return json({ error: "auth" }, 401);
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "bad-request" }, 400); }

  try {
    if (body?.mode === "summary") {
      const items = (Array.isArray(body.analyses) ? body.analyses : []).slice(0, 30);
      if (!items.length) return json({ error: "nothing" }, 400);
      const text = `Subject: ${clip(body.subject, 80)}\n\n` + items.map((a: any, i: number) =>
        `Paper ${i + 1}: ${clip(a.title, 120)} (${clip(a.date, 20)}${a.marks ? ", " + clip(a.marks, 40) : ""})\nSummary: ${clip(a.summary, 800)}\nFocus: ${(a.focus || []).map((x: any) => `${clip(x.topic, 120)} - ${clip(x.detail, 300)}`).join("; ")}\nDone well: ${(a.strengths || []).map((x: any) => `${clip(x.topic, 120)} - ${clip(x.detail, 300)}`).join("; ")}`).join("\n\n");
      return json(await ask(SUMMARY_PROMPT, [{ type: "text", text }]));
    }

    const paths: string[] = (Array.isArray(body?.paths) ? body.paths : []).map(String).slice(0, 20);
    if (!paths.length) return json({ error: "nothing" }, 400);
    if (paths.some((p) => !p.startsWith(user.id + "/") || p.includes(".."))) return json({ error: "forbidden" }, 403);
    const content: unknown[] = [];
    let total = 0;
    for (const p of paths) {
      const fr = await fetch(`${SB_URL}/storage/v1/object/authenticated/papers/${p.split("/").map(encodeURIComponent).join("/")}`, { headers: { Authorization: auth, apikey: SB_ANON } });
      if (!fr.ok) return json({ error: "file" }, 404);
      const bytes = new Uint8Array(await fr.arrayBuffer());
      total += bytes.length; if (total > 14_000_000) return json({ error: "too-large" }, 413);
      const type = (fr.headers.get("content-type") || "").split(";")[0] || (p.toLowerCase().endsWith(".pdf") ? "application/pdf" : "image/jpeg");
      if (type === "application/pdf") content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: encodeBase64(bytes) } });
      else if (["image/jpeg", "image/png", "image/webp", "image/gif"].includes(type)) content.push({ type: "image", source: { type: "base64", media_type: type, data: encodeBase64(bytes) } });
    }
    if (!content.length) return json({ error: "unsupported" }, 415);
    content.push({ type: "text", text: `Subject: ${clip(body.subject, 80)}\nPaper: ${clip(body.title, 120)}${body.kind ? ` (${clip(body.kind, 20)})` : ""}${body.date ? `, ${clip(body.date, 20)}` : ""}` });
    return json(await ask(PAPER_PROMPT, content));
  } catch (e) {
    const m = e instanceof Error ? e.message : "ai-failed";
    return json({ error: ["bad-key", "busy", "no-json"].includes(m) ? m : "ai-failed" }, 502);
  }
});
