import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getQuotedRates = vi.fn();
vi.mock("@/lib/shipstation", () => ({
  getQuotedRates: (d: unknown) => getQuotedRates(d),
}));

import { POST } from "./route";
import { resetRateLimits } from "@/lib/rate-limit";

function post(body: unknown, ip = "203.0.113.7") {
  return new Request("https://biogrammatics.com/api/shipping/rates", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "cf-connecting-ip": ip,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }) as unknown as Parameters<typeof POST>[0];
}

const DESTINATION = {
  postalCode: "92101",
  country: "US",
  state: "CA",
  city: "San Diego",
};

beforeEach(() => {
  vi.clearAllMocks();
  resetRateLimits();
  getQuotedRates.mockResolvedValue([
    {
      serviceName: "FedEx Ground",
      serviceCode: "fedex_ground",
      carrierCode: "fedex",
      shipmentCost: 12,
      otherCost: 0,
      totalCost: 18,
    },
  ]);
});

afterEach(() => {
  delete process.env.RATE_LIMIT_IN_TESTS;
});

describe("POST /api/shipping/rates", () => {
  it("quotes a destination", async () => {
    const res = await POST(post(DESTINATION));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.rates).toHaveLength(1);
  });

  it("requires a postal code and a country", async () => {
    const res = await POST(post({ city: "San Diego" }));
    expect(res.status).toBe(400);
    expect(getQuotedRates).not.toHaveBeenCalled();
  });

  it("limits one address and stops spending ShipStation quota (M81)", async () => {
    // The limiter is a no-op under NODE_ENV=test unless this is set, so a
    // test that forgot it would pass while asserting nothing.
    process.env.RATE_LIMIT_IN_TESTS = "1";
    resetRateLimits();

    let lastStatus = 0;
    for (let i = 0; i < 100; i++) {
      lastStatus = (await POST(post(DESTINATION))).status;
    }

    expect(lastStatus).toBe(429);
    // The point of the limit: the upstream call stops too, rather than the
    // handler shedding load after it has already spent the quota.
    expect(getQuotedRates.mock.calls.length).toBeLessThanOrEqual(60);
  });

  it("limits per address, so one flooder does not block everyone", async () => {
    process.env.RATE_LIMIT_IN_TESTS = "1";
    resetRateLimits();

    for (let i = 0; i < 100; i++) await POST(post(DESTINATION, "198.51.100.1"));
    const other = await POST(post(DESTINATION, "198.51.100.2"));

    expect(other.status).toBe(200);
  });

  it("answers the fallback shape, not a 500, when ShipStation fails", async () => {
    getQuotedRates.mockRejectedValue(new Error("ShipStation API error: 503"));

    const res = await POST(post(DESTINATION));
    expect(res.status).toBe(200);
    const body = await res.json();
    // Checkout stays completable; shipping is invoiced separately.
    expect(body.fallback).toBe(true);
    expect(body.rates).toEqual([]);
  });
});
