import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  // Read at module scope in shipstation.ts, so it has to be set before the
  // import below is evaluated.
  process.env.SHIPSTATION_API_KEY = "test-key";
});

import {
  addHandlingFee,
  filterCommonRates,
  getQuotedRates,
  resetShippingCaches,
  type ShippingRate,
} from "./shipstation";

function rate(overrides: Partial<ShippingRate>): ShippingRate {
  return {
    serviceName: "FedEx Ground",
    serviceCode: "fedex_ground",
    carrierCode: "fedex",
    shipmentCost: 10,
    otherCost: 0,
    totalCost: 10,
    ...overrides,
  };
}

describe("addHandlingFee", () => {
  it("adds the default $5 handling fee and rounds up to the nearest dollar", () => {
    const [r] = addHandlingFee([rate({ totalCost: 12.1 })]);
    // 12.1 + 5 = 17.1 -> ceil -> 18
    expect(r.totalCost).toBe(18);
  });

  it("rounds a whole-dollar result to itself (no phantom rounding up)", () => {
    const [r] = addHandlingFee([rate({ totalCost: 10 })]);
    // 10 + 5 = 15 exactly
    expect(r.totalCost).toBe(15);
  });

  it("respects a custom handling fee", () => {
    const [r] = addHandlingFee([rate({ totalCost: 20 })], 7.5);
    // 20 + 7.5 = 27.5 -> ceil -> 28
    expect(r.totalCost).toBe(28);
  });

  it("does not mutate the input rate objects", () => {
    const input = rate({ totalCost: 10 });
    addHandlingFee([input]);
    expect(input.totalCost).toBe(10);
  });
});

describe("filterCommonRates", () => {
  it("keeps only recognized common FedEx services", () => {
    const rates = [
      rate({ serviceCode: "fedex_ground" }),
      rate({ serviceCode: "fedex_some_obscure_service" }),
      rate({ serviceCode: "fedex_priority_overnight" }),
    ];
    const filtered = filterCommonRates(rates);
    expect(filtered.map((r) => r.serviceCode)).toEqual([
      "fedex_ground",
      "fedex_priority_overnight",
    ]);
  });

  it("falls back to all rates when none match the common list", () => {
    const rates = [
      rate({ serviceCode: "fedex_weird_a" }),
      rate({ serviceCode: "fedex_weird_b" }),
    ];
    expect(filterCommonRates(rates)).toHaveLength(2);
  });
});

// --- quote cache (AUDIT M81) -------------------------------------------

const CARRIERS_RESPONSE = {
  carriers: [{ carrier_code: "fedex", carrier_id: "se-fedex-1" }],
};

const RATES_RESPONSE = [
  {
    service_code: "fedex_ground",
    service_type: "FedEx Ground",
    carrier_code: "fedex",
    shipping_amount: { amount: 12.1, currency: "usd" },
  },
];

/** Counts only the calls that actually spend a ShipStation rate quota. */
function stubShipStation(): { rateCalls: () => number } {
  let rateCalls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (String(url).endsWith("/carriers")) {
        return new Response(JSON.stringify(CARRIERS_RESPONSE), { status: 200 });
      }
      rateCalls += 1;
      return new Response(JSON.stringify(RATES_RESPONSE), { status: 200 });
    })
  );
  return { rateCalls: () => rateCalls };
}

const SAN_DIEGO = {
  postalCode: "92101",
  country: "US",
  state: "CA",
  city: "San Diego",
};

describe("getQuotedRates caching", () => {
  beforeEach(() => {
    resetShippingCaches();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("asks ShipStation once for repeated identical destinations", async () => {
    const { rateCalls } = stubShipStation();

    const first = await getQuotedRates(SAN_DIEGO);
    const second = await getQuotedRates(SAN_DIEGO);
    const third = await getQuotedRates(SAN_DIEGO);

    expect(rateCalls()).toBe(1);
    expect(second).toEqual(first);
    expect(third).toEqual(first);
  });

  it("ignores case and surrounding space in the destination", async () => {
    const { rateCalls } = stubShipStation();

    await getQuotedRates(SAN_DIEGO);
    await getQuotedRates({
      postalCode: " 92101 ",
      country: "us",
      state: "ca",
      city: "san diego",
    });

    // The checkout page re-quotes on every address field, so the same place
    // typed slightly differently must not cost a second quota call.
    expect(rateCalls()).toBe(1);
  });

  it("asks again for a different destination", async () => {
    const { rateCalls } = stubShipStation();

    await getQuotedRates(SAN_DIEGO);
    await getQuotedRates({ ...SAN_DIEGO, postalCode: "10001", state: "NY" });

    expect(rateCalls()).toBe(2);
  });

  it("asks again once the entry has expired", async () => {
    vi.useFakeTimers();
    // Fixed mid-day, so advancing the clock cannot cross a UTC day boundary
    // and expire the entry by changing the ship date instead of the TTL.
    vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
    const { rateCalls } = stubShipStation();

    await getQuotedRates(SAN_DIEGO);
    vi.advanceTimersByTime(11 * 60 * 1000);
    await getQuotedRates(SAN_DIEGO);

    expect(rateCalls()).toBe(2);
  });

  it("does not cache a failed quote", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).endsWith("/carriers")) {
          return new Response(JSON.stringify(CARRIERS_RESPONSE), { status: 200 });
        }
        calls += 1;
        if (calls === 1) return new Response("upstream down", { status: 503 });
        return new Response(JSON.stringify(RATES_RESPONSE), { status: 200 });
      })
    );

    await expect(getQuotedRates(SAN_DIEGO)).rejects.toThrow();
    // A ten-minute-old failure served to the next shopper would turn one bad
    // minute at ShipStation into ten minutes of unpriced orders.
    const rates = await getQuotedRates(SAN_DIEGO);
    expect(rates.length).toBe(1);
  });

  it("hands back a copy, so one caller cannot edit another's quote", async () => {
    stubShipStation();

    const first = await getQuotedRates(SAN_DIEGO);
    first[0].totalCost = 1;

    const second = await getQuotedRates(SAN_DIEGO);
    expect(second[0].totalCost).not.toBe(1);
  });

  it("stays bounded, evicting the oldest destinations first", async () => {
    const { rateCalls } = stubShipStation();

    // 501 distinct postcodes: one more than the cap, so the first is gone.
    for (let i = 0; i < 501; i++) {
      await getQuotedRates({ ...SAN_DIEGO, postalCode: `9${1000 + i}` });
    }
    expect(rateCalls()).toBe(501);

    // The most recent is still cached; the first has been evicted.
    await getQuotedRates({ ...SAN_DIEGO, postalCode: "91500" });
    expect(rateCalls()).toBe(501);

    await getQuotedRates({ ...SAN_DIEGO, postalCode: "91000" });
    expect(rateCalls()).toBe(502);
  });
});
