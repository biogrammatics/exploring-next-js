import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/db", () => ({
  prisma: { user: { findUnique: vi.fn(), update: vi.fn() } },
}));

import { PATCH } from "./route";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { DEFAULT_PAYMENT_TERMS_DAYS } from "@/lib/invoicing";
import {
  adminSession,
  superAdminSession,
  userSession,
  teamLoginSession,
} from "@/test/session-fixtures";

const params = { params: Promise.resolve({ id: "u1" }) };

function req(body: unknown) {
  return new Request("http://localhost/api/admin/users/u1/invoicing", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  }) as unknown as Parameters<typeof PATCH>[0];
}

function lastUpdateData() {
  return vi.mocked(prisma.user.update).mock.calls.at(-1)![0].data as Record<
    string,
    unknown
  >;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.mocked(auth).mockResolvedValue(superAdminSession as never);
  vi.mocked(prisma.user.findUnique).mockResolvedValue({
    id: "u1",
    email: "buyer@lab.edu",
    invoicingEnabled: false,
  } as never);
  vi.mocked(prisma.user.update).mockResolvedValue({ id: "u1" } as never);
});

describe("user invoicing route — authorization", () => {
  it("rejects anonymous callers with 401", async () => {
    vi.mocked(auth).mockResolvedValue(null as never);
    expect((await PATCH(req({ invoicingEnabled: true }), params)).status).toBe(401);
  });

  it("rejects a plain USER with 403", async () => {
    vi.mocked(auth).mockResolvedValue(userSession as never);
    expect((await PATCH(req({ invoicingEnabled: true }), params)).status).toBe(403);
  });

  it("rejects a team login with 403", async () => {
    vi.mocked(auth).mockResolvedValue(teamLoginSession as never);
    expect((await PATCH(req({ invoicingEnabled: true }), params)).status).toBe(403);
  });

  it("rejects a plain ADMIN — standing credit is a SUPER_ADMIN decision", async () => {
    // Billing one order needs only requireAdmin. Deciding that every future
    // order ships before payment is policy, not operations.
    vi.mocked(auth).mockResolvedValue(adminSession as never);
    const res = await PATCH(req({ invoicingEnabled: true }), params);
    expect(res.status).toBe(403);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("allows SUPER_ADMIN", async () => {
    expect((await PATCH(req({ invoicingEnabled: true }), params)).status).toBe(200);
  });
});

describe("PATCH /api/admin/users/[id]/invoicing", () => {
  it("grants terms and records who approved them", async () => {
    await PATCH(req({ invoicingEnabled: true, paymentTermsDays: 45 }), params);
    const data = lastUpdateData();
    expect(data.invoicingEnabled).toBe(true);
    expect(data.paymentTermsDays).toBe(45);
    expect(data.invoicingApprovedAt).toBeInstanceOf(Date);
    expect(data.invoicingApprovedById).toBe(superAdminSession.user.id);
  });

  it("never leaves an approved account with no terms", async () => {
    // Enabled with null terms would silently fall back at billing time; the
    // record should say what was actually granted.
    await PATCH(req({ invoicingEnabled: true }), params);
    expect(lastUpdateData().paymentTermsDays).toBe(DEFAULT_PAYMENT_TERMS_DAYS);
  });

  it("clears the approval stamp on revocation", async () => {
    await PATCH(req({ invoicingEnabled: false }), params);
    const data = lastUpdateData();
    expect(data.invoicingEnabled).toBe(false);
    expect(data.invoicingApprovedAt).toBeNull();
    expect(data.invoicingApprovedById).toBeNull();
  });

  it("normalizes the accounts-payable address", async () => {
    await PATCH(
      req({ invoicingEnabled: true, billingContactEmail: " AP@Lab.EDU " }),
      params
    );
    expect(lastUpdateData().billingContactEmail).toBe("ap@lab.edu");
  });

  it("rejects an invalid accounts-payable address", async () => {
    const res = await PATCH(
      req({ invoicingEnabled: true, billingContactEmail: "not-an-email" }),
      params
    );
    expect(res.status).toBe(400);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("treats a blank accounts-payable address as none", async () => {
    await PATCH(req({ invoicingEnabled: true, billingContactEmail: "" }), params);
    expect(lastUpdateData().billingContactEmail).toBeNull();
  });

  it("requires an explicit boolean rather than inferring intent", async () => {
    for (const body of [{}, { invoicingEnabled: "yes" }, { invoicingEnabled: 1 }]) {
      vi.clearAllMocks();
      vi.mocked(auth).mockResolvedValue(superAdminSession as never);
      expect((await PATCH(req(body), params)).status).toBe(400);
    }
  });

  it("rejects nonsense terms", async () => {
    for (const bad of [0, -5, 1.5, 400, "30"]) {
      vi.clearAllMocks();
      vi.mocked(auth).mockResolvedValue(superAdminSession as never);
      const res = await PATCH(
        req({ invoicingEnabled: true, paymentTermsDays: bad }),
        params
      );
      expect(res.status, `paymentTermsDays ${JSON.stringify(bad)}`).toBe(400);
    }
  });

  it("404s an unknown user", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null as never);
    expect((await PATCH(req({ invoicingEnabled: true }), params)).status).toBe(404);
  });

  it("rejects a malformed body", async () => {
    const bad = new Request("http://localhost/api/admin/users/u1/invoicing", {
      method: "PATCH",
      body: "{nope",
      headers: { "content-type": "application/json" },
    }) as unknown as Parameters<typeof PATCH>[0];
    expect((await PATCH(bad, params)).status).toBe(400);
  });
});
