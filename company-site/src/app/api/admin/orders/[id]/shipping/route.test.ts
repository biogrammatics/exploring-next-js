import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/db", () => ({
  prisma: { order: { findUnique: vi.fn(), updateMany: vi.fn() } },
}));

import { POST } from "./route";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { SHIPPING_PENDING_QUOTE } from "@/lib/order-status";
import {
  adminSession,
  superAdminSession,
  userSession,
  teamLoginSession,
} from "@/test/session-fixtures";

const params = { params: Promise.resolve({ id: "o1" }) };

function req(body: unknown) {
  return new Request("http://localhost/api/admin/orders/o1/shipping", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "content-type": "application/json" },
  }) as unknown as Parameters<typeof POST>[0];
}

const good = { shippingMethod: "FedEx Ground®", shippingCost: 2000 };

function lastUpdate() {
  return vi.mocked(prisma.order.updateMany).mock.calls.at(-1)![0] as {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.mocked(auth).mockResolvedValue(adminSession as never);
  vi.mocked(prisma.order.findUnique).mockResolvedValue({
    id: "o1",
    orderNumber: "ORD-1",
    shippingMethod: SHIPPING_PENDING_QUOTE,
    subtotal: 12500,
    taxAmount: 969,
  } as never);
  vi.mocked(prisma.order.updateMany).mockResolvedValue({ count: 1 } as never);
});

describe("shipping resolve route — authorization", () => {
  it("rejects anonymous callers with 401", async () => {
    vi.mocked(auth).mockResolvedValue(null as never);
    expect((await POST(req(good), params)).status).toBe(401);
  });

  it("rejects a plain USER with 403", async () => {
    vi.mocked(auth).mockResolvedValue(userSession as never);
    expect((await POST(req(good), params)).status).toBe(403);
  });

  it("rejects a team login with 403", async () => {
    vi.mocked(auth).mockResolvedValue(teamLoginSession as never);
    expect((await POST(req(good), params)).status).toBe(403);
  });

  it("writes nothing when authorization fails", async () => {
    vi.mocked(auth).mockResolvedValue(userSession as never);
    await POST(req(good), params);
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it("allows ADMIN and SUPER_ADMIN", async () => {
    expect((await POST(req(good), params)).status).toBe(200);
    vi.mocked(auth).mockResolvedValue(superAdminSession as never);
    expect((await POST(req(good), params)).status).toBe(200);
  });
});

describe("POST /api/admin/orders/[id]/shipping", () => {
  it("records the service and cost, releasing the hold", async () => {
    await POST(req(good), params);
    expect(lastUpdate().data).toMatchObject({
      shippingMethod: "FedEx Ground®",
      shippingCost: 2000,
    });
  });

  it("recomputes the total, leaving tax alone — shipping is not taxed", async () => {
    await POST(req(good), params);
    // 12500 goods + 2000 shipping + 969 tax already charged on the goods.
    expect(lastUpdate().data.total).toBe(15469);
  });

  it("guards on the sentinel still being present", async () => {
    // Two admins resolving the same order must not both apply a figure.
    await POST(req(good), params);
    expect(lastUpdate().where).toEqual({
      id: "o1",
      shippingMethod: SHIPPING_PENDING_QUOTE,
    });
  });

  it("409s when the order changed under the editor", async () => {
    vi.mocked(prisma.order.updateMany).mockResolvedValue({ count: 0 } as never);
    expect((await POST(req(good), params)).status).toBe(409);
  });

  it("refuses an order that was never held", async () => {
    vi.mocked(prisma.order.findUnique).mockResolvedValue({
      id: "o1",
      orderNumber: "ORD-1",
      shippingMethod: "FedEx Ground®",
      subtotal: 12500,
      taxAmount: 0,
    } as never);
    const res = await POST(req(good), params);
    expect(res.status).toBe(409);
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it("refuses to write the sentinel back as a shipping method", async () => {
    // That would leave the hold in place while looking resolved.
    const res = await POST(
      req({ shippingMethod: SHIPPING_PENDING_QUOTE, shippingCost: 2000 }),
      params
    );
    expect(res.status).toBe(400);
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it("requires a named service", async () => {
    for (const method of ["", "   ", undefined, 42]) {
      vi.clearAllMocks();
      vi.mocked(auth).mockResolvedValue(adminSession as never);
      const res = await POST(req({ shippingMethod: method, shippingCost: 2000 }), params);
      expect(res.status, JSON.stringify(method)).toBe(400);
    }
  });

  it("accepts a deliberate zero — waiving is a decision, unlike the sentinel", async () => {
    const res = await POST(
      req({ shippingMethod: "Collected by customer", shippingCost: 0 }),
      params
    );
    expect(res.status).toBe(200);
    expect(lastUpdate().data.shippingCost).toBe(0);
  });

  it("rejects a cost that is not whole cents, negative, or absurd", async () => {
    for (const cost of [-1, 12.5, "2000", 600_000, null]) {
      vi.clearAllMocks();
      vi.mocked(auth).mockResolvedValue(adminSession as never);
      const res = await POST(req({ shippingMethod: "FedEx", shippingCost: cost }), params);
      expect(res.status, JSON.stringify(cost)).toBe(400);
    }
  });

  it("404s an unknown order", async () => {
    vi.mocked(prisma.order.findUnique).mockResolvedValue(null as never);
    expect((await POST(req(good), params)).status).toBe(404);
  });

  it("rejects a malformed body", async () => {
    expect((await POST(req("{nope"), params)).status).toBe(400);
  });
});
