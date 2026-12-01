import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const recordRequest = vi.fn();
vi.mock("@/lib/request-log-writer", () => ({ recordRequest: (r: unknown) => recordRequest(r) }));

import { POST } from "./route";
import { resetRateLimits } from "@/lib/rate-limit";

const BROWSER =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

function post(body: unknown, userAgent: string = BROWSER): NextRequest {
  return new NextRequest("https://biogrammatics.com/api/traffic", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": userAgent,
      host: "biogrammatics.com",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  recordRequest.mockClear();
  resetRateLimits();
});

describe("POST /api/traffic", () => {
  it("records an onward click and answers 204", async () => {
    const response = await POST(post({ path: "/vectors", referrer: "" }));
    expect(response.status).toBe(204);
    expect(recordRequest).toHaveBeenCalledTimes(1);
    expect(recordRequest.mock.calls[0][0]).toMatchObject({
      path: "/vectors",
      source: "CLIENT",
      channel: "DIRECT",
    });
  });

  it("carries the arrival channel onto the onward page", () => {
    // The point of the whole endpoint. document.referrer does not change
    // across a client-side navigation, so a visitor who arrived from an AI
    // answer is still attributed to it on the third page they read — with no
    // cookie and no identifier joining the two requests.
    return POST(post({ path: "/strains", referrer: "https://chatgpt.com/" })).then(() => {
      expect(recordRequest.mock.calls[0][0]).toMatchObject({
        path: "/strains",
        channel: "AI_REFERRAL",
        referrerHost: "chatgpt.com",
      });
    });
  });

  it("stores the referrer host only, never the URL", async () => {
    await POST(post({ path: "/vectors", referrer: "https://www.perplexity.ai/search?q=secret" }));
    const row = recordRequest.mock.calls[0][0];
    expect(row.referrerHost).toBe("www.perplexity.ai");
    expect(JSON.stringify(row)).not.toContain("secret");
  });

  it("refuses a forged crawler user-agent instead of filing it as human", async () => {
    // Crawlers run no JavaScript, so this can only be someone posting by hand.
    // Accepting it would let anyone write into the AI crawler numbers.
    const response = await POST(post({ path: "/vectors" }, "Mozilla/5.0 (compatible; GPTBot/1.2)"));
    expect(response.status).toBe(400);
    expect(recordRequest).not.toHaveBeenCalled();
  });

  it("refuses private paths, foreign origins and junk", async () => {
    for (const path of ["/admin/orders", "/account", "https://evil.test/x", "//evil.test/x", 42]) {
      recordRequest.mockClear();
      const response = await POST(post({ path }));
      expect(response.status, String(path)).toBe(400);
      expect(recordRequest, String(path)).not.toHaveBeenCalled();
    }
  });

  it("refuses a malformed body without throwing", async () => {
    const response = await POST(post("not json at all"));
    expect(response.status).toBe(400);
    expect(recordRequest).not.toHaveBeenCalled();
  });

  it("rate limits a client that floods it", async () => {
    // The limiter is a no-op under NODE_ENV=test unless this is set, so a
    // test that forgot it would pass while asserting nothing.
    process.env.RATE_LIMIT_IN_TESTS = "1";
    try {
      resetRateLimits();
      let lastStatus = 0;
      for (let i = 0; i < 200; i++) {
        lastStatus = (await POST(post({ path: "/vectors" }))).status;
      }
      expect(lastStatus).toBe(429);
    } finally {
      delete process.env.RATE_LIMIT_IN_TESTS;
    }
  });
});
