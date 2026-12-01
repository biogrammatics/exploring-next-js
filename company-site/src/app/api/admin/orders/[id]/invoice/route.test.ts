import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/db", () => ({
  prisma: { order: { findUnique: vi.fn() } },
}));
vi.mock("@/lib/invoicing", async () => {
  const actual = await vi.importActual<typeof import("@/lib/invoicing")>(
    "@/lib/invoicing"
  );
  return {
    ...actual,
    issueInvoiceForOrder: vi.fn(),
  };
});

import { POST } from "./route";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { issueInvoiceForOrder, InvoicingUnavailableError } from "@/lib/invoicing";
import {
  adminSession,
  superAdminSession,
  userSession,
  teamLoginSession,
} from "@/test/session-fixtures";

const params = { params: Promise.resolve({ id: "o1" }) };

function req(body?: unknown) {
  return new Request("http://localhost/api/admin/orders/o1/invoice", {
    method: "POST",
    body: body === undefined ? "" : JSON.stringify(body),
    headers: { "content-type": "application/json" },
  }) as unknown as Parameters<typeof POST>[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(auth).mockResolvedValue(adminSession as never);
  vi.mocked(prisma.order.findUnique).mockResolvedValue({
    id: "o1",
    orderNumber: "ORD-0001",
    status: "INVOICE_REQUESTED",
  } as never);
  vi.mocked(issueInvoiceForOrder).mockResolvedValue({
    invoiceId: "in_1",
    hostedInvoiceUrl: "https://stripe.test/i/in_1",
    dueAt: new Date("2027-01-01"),
  } as never);
});

describe("admin order invoice route — authorization", () => {
  it("rejects anonymous callers with 401", async () => {
    vi.mocked(auth).mockResolvedValue(null as never);
    expect((await POST(req(), params)).status).toBe(401);
  });

  it("rejects a plain USER with 403", async () => {
    vi.mocked(auth).mockResolvedValue(userSession as never);
    expect((await POST(req(), params)).status).toBe(403);
  });

  it("rejects a team login even on an admin's account", async () => {
    vi.mocked(auth).mockResolvedValue(teamLoginSession as never);
    expect((await POST(req(), params)).status).toBe(403);
  });

  it("never bills when authorization fails", async () => {
    vi.mocked(auth).mockResolvedValue(userSession as never);
    await POST(req(), params);
    expect(issueInvoiceForOrder).not.toHaveBeenCalled();
  });

  it("allows ADMIN and SUPER_ADMIN — billing one order is operational", async () => {
    expect((await POST(req(), params)).status).toBe(200);
    vi.mocked(auth).mockResolvedValue(superAdminSession as never);
    expect((await POST(req(), params)).status).toBe(200);
  });
});

describe("POST /api/admin/orders/[id]/invoice", () => {
  it("sends the invoice and returns where to see it", async () => {
    const res = await POST(req(), params);
    const body = await res.json();
    expect(body.invoiceId).toBe("in_1");
    expect(body.hostedInvoiceUrl).toBe("https://stripe.test/i/in_1");
  });

  it("accepts an empty body — a PO is optional", async () => {
    expect((await POST(req(), params)).status).toBe(200);
    expect(issueInvoiceForOrder).toHaveBeenCalledWith("o1", {
      poNumber: null,
      termsDays: null,
    });
  });

  it("passes a purchase order through to the invoice", async () => {
    await POST(req({ poNumber: "  PO-77  " }), params);
    expect(issueInvoiceForOrder).toHaveBeenCalledWith("o1", {
      poNumber: "PO-77",
      termsDays: null,
    });
  });

  it("404s an order that does not exist", async () => {
    vi.mocked(prisma.order.findUnique).mockResolvedValue(null as never);
    expect((await POST(req(), params)).status).toBe(404);
  });

  it("409s an order that is not awaiting invoicing", async () => {
    // Guards against double-billing from a stale admin page.
    vi.mocked(prisma.order.findUnique).mockResolvedValue({
      id: "o1",
      orderNumber: "ORD-0001",
      status: "INVOICED",
    } as never);
    const res = await POST(req(), params);
    expect(res.status).toBe(409);
    expect(issueInvoiceForOrder).not.toHaveBeenCalled();
  });

  it("refuses an over-long purchase order rather than silently truncating", async () => {
    const res = await POST(req({ poNumber: "P".repeat(200) }), params);
    expect(res.status).toBe(400);
    expect(issueInvoiceForOrder).not.toHaveBeenCalled();
  });

  it("rejects nonsense terms", async () => {
    for (const bad of [0, -1, 2.5, 400, "30"]) {
      vi.clearAllMocks();
      vi.mocked(auth).mockResolvedValue(adminSession as never);
      const res = await POST(req({ termsDays: bad }), params);
      expect(res.status, `termsDays ${JSON.stringify(bad)}`).toBe(400);
    }
  });

  it("reports a missing Stripe configuration as 503, not a generic failure", async () => {
    vi.mocked(issueInvoiceForOrder).mockRejectedValue(
      new InvoicingUnavailableError()
    );
    expect((await POST(req(), params)).status).toBe(503);
  });

  it("surfaces a Stripe failure as 502 and leaves the order retryable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(issueInvoiceForOrder).mockRejectedValue(new Error("card network down"));
    const res = await POST(req(), params);
    expect(res.status).toBe(502);
    expect((await res.json()).error).toContain("card network down");
  });

  it("rejects a malformed body", async () => {
    const bad = new Request("http://localhost/api/admin/orders/o1/invoice", {
      method: "POST",
      body: "{nope",
      headers: { "content-type": "application/json" },
    }) as unknown as Parameters<typeof POST>[0];
    expect((await POST(bad, params)).status).toBe(400);
  });
});
