// @vitest-environment node
/** The Gemini relay on Vercel (Dec 2026): only the backend (with the secret) can use it, only for
 * a Gemini model's generateContent; Google's answer comes back unchanged. */
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/ai-relay/route";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const req = (headers: Record<string, string>, model = "gemini-3.5-flash-lite") =>
  new NextRequest(`https://x.test/api/ai-relay?model=${model}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ contents: [{ parts: [{ text: "hi" }] }] }),
  });

describe("Gemini relay", () => {
  it("is off without AI_RELAY_SECRET", async () => {
    vi.stubEnv("AI_RELAY_SECRET", "");
    expect((await POST(req({ "x-relay-secret": "x", "x-goog-api-key": "k" }))).status).toBe(404);
  });

  it("refuses a wrong secret, a bad model name and a missing key; never calls Google then", async () => {
    vi.stubEnv("AI_RELAY_SECRET", "s3cret");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect((await POST(req({ "x-relay-secret": "nope", "x-goog-api-key": "k" }))).status).toBe(401);
    expect((await POST(req({ "x-relay-secret": "s3cret", "x-goog-api-key": "k" }, "../../secret"))).status).toBe(400);
    expect((await POST(req({ "x-relay-secret": "s3cret" }))).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards to Google's generateContent and returns its answer and status", async () => {
    vi.stubEnv("AI_RELAY_SECRET", "s3cret");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { code: 429 } }), { status: 429, headers: { "retry-after": "3" } }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await POST(req({ "x-relay-secret": "s3cret", "x-goog-api-key": "g-key" }));
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("3");
    expect(await res.json()).toEqual({ error: { code: 429 } });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("g-key");
    expect(JSON.parse(String(init.body))).toEqual({ contents: [{ parts: [{ text: "hi" }] }] });
  });
});
