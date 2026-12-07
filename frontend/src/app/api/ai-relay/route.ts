/**
 * Gemini relay (Dec 2026). Google answers "User location is not supported for the API use" to
 * the Render server's address, while the same key works from India and from Vercel. The backend
 * (app/visionary/ai.py, GEMINI_RELAY_URL) then sends its Gemini request here, and this route
 * forwards it to Google unchanged and returns Google's answer unchanged.
 *
 * Only the backend can use it: it must send AI_RELAY_SECRET (set on Vercel, the same text as
 * GEMINI_RELAY_SECRET on Render). Without that setting the route is off (404). The Gemini key
 * comes from the backend with each request; it is not stored on Vercel. Only generateContent of
 * a model named like "gemini-3.5-flash-lite" can be called.
 */
import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const GOOGLE = "https://generativelanguage.googleapis.com/v1beta/models";
const MODEL_RE = /^gemini-[a-z0-9.-]{1,60}$/;
const MAX_BODY = 512 * 1024;

function sameSecret(given: string | null, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: NextRequest) {
  const expected = (process.env.AI_RELAY_SECRET ?? "").trim();
  if (!expected) return NextResponse.json({ error: { message: "Not found" } }, { status: 404 });
  if (!sameSecret(request.headers.get("x-relay-secret"), expected)) {
    return NextResponse.json({ error: { message: "Not allowed" } }, { status: 401 });
  }
  const model = request.nextUrl.searchParams.get("model") ?? "";
  const key = request.headers.get("x-goog-api-key") ?? "";
  if (!MODEL_RE.test(model) || !key) {
    return NextResponse.json({ error: { message: "Bad request" } }, { status: 400 });
  }
  const body = await request.text();
  if (body.length > MAX_BODY) return NextResponse.json({ error: { message: "Too large" } }, { status: 413 });

  let upstream: Response;
  try {
    upstream = await fetch(`${GOOGLE}/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body,
      signal: AbortSignal.timeout(55_000),
    });
  } catch {
    return NextResponse.json({ error: { message: "Gemini did not answer", status: "RELAY_UNREACHABLE" } }, { status: 504 });
  }
  const retryAfter = upstream.headers.get("retry-after");
  return new NextResponse(await upstream.text(), {
    status: upstream.status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...(retryAfter ? { "retry-after": retryAfter } : {}) },
  });
}
