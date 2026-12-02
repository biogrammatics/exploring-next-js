import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { sendMock } = vi.hoisted(() => ({ sendMock: vi.fn() }));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: sendMock };
  },
}));

import { escapeHtml, escapeOptional, sendEmail, resetMailer, fromAddress } from "./mailer";

beforeEach(() => {
  vi.clearAllMocks();
  resetMailer();
  process.env.RESEND_API_KEY = "re_test";
  sendMock.mockResolvedValue({ data: { id: "msg_1" }, error: null });
});
afterEach(() => {
  delete process.env.RESEND_API_KEY;
  delete process.env.EMAIL_FROM;
});

describe("escapeHtml", () => {
  it("neutralises markup a customer could put in a name or address", () => {
    const attack = '<a href="https://evil.test">Pay your balance here</a>';
    const escaped = escapeHtml(attack);
    expect(escaped).not.toContain("<a");
    expect(escaped).not.toContain('"');
    expect(escaped).toContain("&lt;a href=&quot;");
  });

  it("escapes both quote styles so attribute contexts are safe too", () => {
    expect(escapeHtml(`" onload='x'`)).toBe("&quot; onload=&#39;x&#39;");
  });

  it("escapes the ampersand first, so entities are not double-formed", () => {
    expect(escapeHtml("Tom & Jerry <b>")).toBe("Tom &amp; Jerry &lt;b&gt;");
  });

  it("leaves ordinary text alone", () => {
    expect(escapeHtml("Carlsbad, CA 92008")).toBe("Carlsbad, CA 92008");
  });

  it("renders an absent value as empty rather than the word null", () => {
    expect(escapeOptional(null)).toBe("");
    expect(escapeOptional(undefined)).toBe("");
    expect(escapeOptional("PO <1>")).toBe("PO &lt;1&gt;");
  });
});

describe("sendEmail", () => {
  it("sends with the configured from address", async () => {
    process.env.EMAIL_FROM = "BioGrammatics <orders@example.com>";
    const result = await sendEmail({
      to: "ada@example.com", subject: "s", html: "<p>h</p>", text: "t",
    });
    expect(result.sent).toBe(true);
    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({ from: "BioGrammatics <orders@example.com>", to: "ada@example.com" })
    );
  });

  it("falls back to the default from address", async () => {
    expect(fromAddress()).toContain("noreply@links.biogrammatics.com");
  });

  /**
   * AUDIT H64. The SDK reports API failures through its return value and
   * never throws, so every catch-based sender treated a 429 or a rejected
   * recipient as a success and logged nothing.
   */
  it("reports a returned error as a failure instead of a silent success", async () => {
    sendMock.mockResolvedValue({
      data: null,
      error: { name: "rate_limit_exceeded", message: "Too many requests" },
    });
    const result = await sendEmail({
      to: "ada@example.com", subject: "s", html: "<p>h</p>", text: "t",
      context: "order BG-1",
    });
    expect(result.sent).toBe(false);
    expect(result.error).toBe("Too many requests");
  });

  it("reports a thrown error without propagating it", async () => {
    sendMock.mockRejectedValue(new Error("socket hang up"));
    const result = await sendEmail({
      to: "ada@example.com", subject: "s", html: "<p>h</p>", text: "t",
    });
    expect(result.sent).toBe(false);
    expect(result.error).toBe("socket hang up");
  });

  it("does not attempt a send when the key is unset", async () => {
    delete process.env.RESEND_API_KEY;
    const result = await sendEmail({
      to: "ada@example.com", subject: "s", html: "<p>h</p>", text: "t",
    });
    expect(result.sent).toBe(false);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("reuses one client across sends", async () => {
    await sendEmail({ to: "a@b.c", subject: "s", html: "h", text: "t" });
    await sendEmail({ to: "d@e.f", subject: "s", html: "h", text: "t" });
    expect(sendMock).toHaveBeenCalledTimes(2);
  });
});
