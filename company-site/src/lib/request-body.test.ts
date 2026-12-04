import { describe, expect, it } from "vitest";
import { BODY_LIMITS, readBodyText, readJsonBody } from "./request-body";

const encoder = new TextEncoder();

/** A request whose body is a real stream, with headers exactly as given. */
function streamed(
  chunks: string[],
  headers: Record<string, string> = {}
): Request {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Request("http://localhost/api/x", {
    method: "POST",
    body: stream,
    headers,
    // Required by undici for a streaming body.
    duplex: "half",
  } as RequestInit & { duplex: "half" });
}

/** A request built the ordinary way, so undici sets Content-Length itself. */
function plain(body: string): Request {
  return new Request("http://localhost/api/x", {
    method: "POST",
    body,
    headers: { "content-type": "application/json" },
  });
}

describe("readBodyText", () => {
  it("returns a body that fits", async () => {
    const result = await readBodyText(plain("hello"), 1024);
    expect(result.response).toBeUndefined();
    expect(result.value).toBe("hello");
  });

  it("reassembles a body that arrives in several chunks", async () => {
    const result = await readBodyText(streamed(["abc", "def", "ghi"]), 1024);
    expect(result.value).toBe("abcdefghi");
  });

  it("accepts a body exactly at the limit and refuses one byte more", async () => {
    const atLimit = await readBodyText(plain("x".repeat(64)), 64);
    expect(atLimit.value).toBe("x".repeat(64));

    const overLimit = await readBodyText(plain("x".repeat(65)), 64);
    expect(overLimit.response?.status).toBe(413);
  });

  it("refuses on the declared Content-Length without reading the body", async () => {
    const request = streamed(["x"], {
      "content-length": String(10 * 1024 * 1024),
    });

    const result = await readBodyText(request, 1024);
    expect(result.response?.status).toBe(413);
    // The point of the header gate: refused without the body stream being
    // touched, so nothing of a declared 10 MB upload is ever read.
    expect(request.bodyUsed).toBe(false);
  });

  it("refuses an oversized body that declares no length at all", async () => {
    // Chunked transfer encoding: there is no Content-Length to check, so only
    // counting the stream catches this.
    const result = await readBodyText(
      streamed(["x".repeat(600), "x".repeat(600)]),
      1024
    );
    expect(result.response?.status).toBe(413);
  });

  it("refuses an oversized body that lies about its length", async () => {
    const result = await readBodyText(
      streamed(["x".repeat(5000)], { "content-length": "5" }),
      1024
    );
    expect(result.response?.status).toBe(413);
  });

  it("stops reading as soon as the cap is passed", async () => {
    let produced = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        produced += 1;
        controller.enqueue(encoder.encode("x".repeat(512)));
      },
    });
    const request = new Request("http://localhost/api/x", {
      method: "POST",
      body: stream,
      duplex: "half",
    } as RequestInit & { duplex: "half" });

    const result = await readBodyText(request, 1024);
    expect(result.response?.status).toBe(413);
    // Three pulls of 512 bytes: the third is what passes 1024. An endless
    // stream must not be drained to the end to be refused.
    expect(produced).toBeLessThanOrEqual(4);
  });

  it("treats a request with no body as empty rather than an error", async () => {
    const request = new Request("http://localhost/api/x", { method: "POST" });
    const result = await readBodyText(request, 1024);
    expect(result.response).toBeUndefined();
    expect(result.value).toBe("");
  });

  it("decodes multi-byte characters split across chunk boundaries", async () => {
    // "é" is two bytes; a naive per-chunk decode would produce replacement
    // characters here.
    const bytes = encoder.encode("café");
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 4));
        controller.enqueue(bytes.slice(4));
        controller.close();
      },
    });
    const request = new Request("http://localhost/api/x", {
      method: "POST",
      body: stream,
      duplex: "half",
    } as RequestInit & { duplex: "half" });

    const result = await readBodyText(request, 1024);
    expect(result.value).toBe("café");
  });
});

describe("readJsonBody", () => {
  it("parses a body that fits", async () => {
    const result = await readJsonBody<{ a: number }>(
      plain(JSON.stringify({ a: 1 })),
      1024
    );
    expect(result.value).toEqual({ a: 1 });
  });

  it("answers 400 for a body that is not JSON", async () => {
    const result = await readJsonBody(plain("{not json"), 1024);
    expect(result.response?.status).toBe(400);
  });

  it("answers 400 for an empty body", async () => {
    const request = new Request("http://localhost/api/x", { method: "POST" });
    const result = await readJsonBody(request, 1024);
    expect(result.response?.status).toBe(400);
  });

  it("answers 413 before parsing, not 400", async () => {
    // An oversized body that is also malformed must report the size, since
    // that is the reason it was refused.
    const result = await readJsonBody(plain("{".repeat(2000)), 1024);
    expect(result.response?.status).toBe(413);
  });

  it("reports the limit in kilobytes", async () => {
    const result = await readJsonBody(plain("x".repeat(9000)), BODY_LIMITS.small);
    const payload = await result.response!.json();
    expect(payload.error).toContain("8 KB");
  });
});
