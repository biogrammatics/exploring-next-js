// ShipStation V2 API client for shipping rate calculation.
// Docs: https://docs.shipstation.com/openapi/rates
//
// Migrated from the V1 API (ssapi.shipstation.com, Basic auth) which
// ShipStation has deprecated and will remove. V2 differs in three ways that
// matter here: the key goes in an `api-key` header rather than Basic auth,
// carriers are addressed by account-specific ids rather than a code string,
// and rates come back as nested money objects instead of flat numbers.
//
// The exported contract is deliberately unchanged. `getQuotedRates` is the
// single source of truth for shipping prices — the browser quote endpoint and
// checkout both call it, so the price shown is the price charged and cannot be
// altered client-side. Nothing downstream knows which API is underneath.

const SHIPSTATION_API_KEY = process.env.SHIPSTATION_API_KEY || "";
const SHIPSTATION_BASE_URL = "https://api.shipstation.com/v2";

/** Rates are quoted for this carrier only, as they were under V1. */
const CARRIER_CODE = "fedex";

// BioGrammatics ship-from address (Carlsbad, CA)
export const SHIP_FROM = {
  postalCode: "92011",
  country: "US",
  state: "CA",
  city: "Carlsbad",
};

// Default package for vectors: FedEx envelope
const DEFAULT_WEIGHT = {
  value: 8, // ounces - typical vector shipment
  unit: "ounce" as const,
};

export interface ShippingRate {
  serviceName: string;
  serviceCode: string;
  carrierCode: string;
  shipmentCost: number; // in dollars
  otherCost: number; // surcharges in dollars
  totalCost: number; // shipmentCost + otherCost
}

export interface ShippingDestination {
  postalCode: string;
  country: string;
  state?: string;
  city?: string;
  residential?: boolean;
}

interface Money {
  amount?: number;
  currency?: string;
}

interface V2Rate {
  carrier_id?: string;
  carrier_code?: string;
  service_code?: string;
  service_type?: string;
  shipping_amount?: Money;
  other_amount?: Money;
  insurance_amount?: Money;
  confirmation_amount?: Money;
}

function authHeaders(): Record<string, string> {
  return {
    "api-key": SHIPSTATION_API_KEY,
    "Content-Type": "application/json",
  };
}

/**
 * Carrier ids are per-account (`se-923520`), so they cannot be hard-coded and
 * have to be looked up. They effectively never change, so the result is cached
 * for the process rather than fetched on every quote — a checkout that already
 * waits on a rate call should not wait on two.
 */
let carrierIdCache: { ids: string[]; at: number } | null = null;
const CARRIER_CACHE_TTL_MS = 60 * 60 * 1000;

/** Drops the cached carrier ids. Exported for tests. */
export function resetCarrierCache(): void {
  carrierIdCache = null;
}

async function carrierIds(): Promise<string[]> {
  const fresh =
    carrierIdCache && Date.now() - carrierIdCache.at < CARRIER_CACHE_TTL_MS;
  if (fresh && carrierIdCache) return carrierIdCache.ids;

  const response = await fetch(`${SHIPSTATION_BASE_URL}/carriers`, {
    method: "GET",
    headers: authHeaders(),
  });

  if (!response.ok) {
    const body = await response.text();
    console.error("ShipStation carriers error:", response.status, body);
    throw new Error(`ShipStation carriers error: ${response.status}`);
  }

  const data = (await response.json()) as { carriers?: V2Rate[] };
  const ids = (data.carriers ?? [])
    .filter((c) => c.carrier_code === CARRIER_CODE)
    .map((c) => c.carrier_id)
    .filter((id): id is string => !!id);

  if (ids.length === 0) {
    throw new Error(
      `No ${CARRIER_CODE} carrier is connected to this ShipStation account.`
    );
  }

  carrierIdCache = { ids, at: Date.now() };
  return ids;
}

/** Today, UTC, as YYYY-MM-DD — the date rates are quoted for. */
function shipDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function dollars(money: Money | undefined): number {
  return typeof money?.amount === "number" ? money.amount : 0;
}

/**
 * Get shipping rates from the ShipStation V2 API for a given destination.
 */
export async function getShippingRates(
  destination: ShippingDestination
): Promise<ShippingRate[]> {
  if (!SHIPSTATION_API_KEY) {
    throw new Error("SHIPSTATION_API_KEY is not configured");
  }

  const ids = await carrierIds();

  const requestBody = {
    carrier_ids: ids,
    from_country_code: SHIP_FROM.country,
    from_postal_code: SHIP_FROM.postalCode,
    from_city_locality: SHIP_FROM.city,
    from_state_province: SHIP_FROM.state,
    to_country_code: destination.country,
    to_postal_code: destination.postalCode,
    to_city_locality: destination.city || undefined,
    to_state_province: destination.state || undefined,
    weight: DEFAULT_WEIGHT,
    ship_date: shipDate(),
    address_residential_indicator: destination.residential ? "yes" : "no",
  };

  const response = await fetch(`${SHIPSTATION_BASE_URL}/rates/estimate`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const error = await response.text();
    console.error("ShipStation API error:", response.status, error);
    throw new Error(`ShipStation API error: ${response.status}`);
  }

  const rates = (await response.json()) as V2Rate[];
  if (!Array.isArray(rates)) return [];

  const mappedRates: ShippingRate[] = rates
    .filter((rate) => !!rate.service_code)
    .map((rate) => {
      // Every surcharge the carrier quotes, not just `other_amount`.
      // Insurance and signature confirmation are separate fields in V2 and are
      // usually zero, but omitting them would quietly under-charge the
      // customer on any shipment where they are not.
      const otherCost =
        dollars(rate.other_amount) +
        dollars(rate.insurance_amount) +
        dollars(rate.confirmation_amount);
      const shipmentCost = dollars(rate.shipping_amount);

      return {
        serviceName: rate.service_type || rate.service_code || "Shipping",
        serviceCode: rate.service_code as string,
        carrierCode: rate.carrier_code || CARRIER_CODE,
        shipmentCost,
        otherCost,
        totalCost: shipmentCost + otherCost,
      };
    });

  // Sort cheapest to most expensive
  return mappedRates.sort((a, b) => a.totalCost - b.totalCost);
}

/**
 * Get the customer-facing quoted rates for a destination: the raw carrier
 * rates filtered to common services with the handling fee applied.
 *
 * This is the single source of truth for shipping prices. Both the rate-quote
 * endpoint (browser display) and checkout (server-side price authority) call
 * it, so the price a customer sees is exactly the price that is charged and
 * cannot be altered client-side.
 */
export async function getQuotedRates(
  destination: ShippingDestination
): Promise<ShippingRate[]> {
  const allRates = await getShippingRates(destination);
  return addHandlingFee(filterCommonRates(allRates));
}

/**
 * Filter rates to only include commonly used FedEx services.
 * Removes obscure or business-specific services.
 *
 * V2 returns the same `service_code` values V1 did, so this list carried over
 * unchanged across the migration.
 */
export function filterCommonRates(rates: ShippingRate[]): ShippingRate[] {
  const commonServices = [
    "fedex_ground",
    "fedex_home_delivery",
    "fedex_2day",
    "fedex_2day_am",
    "fedex_express_saver",
    "fedex_standard_overnight",
    "fedex_priority_overnight",
    "fedex_first_overnight",
    "fedex_international_economy",
    "fedex_international_priority",
    "fedex_international_ground",
  ];

  const filtered = rates.filter((rate) =>
    commonServices.includes(rate.serviceCode)
  );

  // If no common services matched, return all rates
  return filtered.length > 0 ? filtered : rates;
}

/**
 * Add a handling fee to shipping rates and round up to nearest dollar.
 */
export function addHandlingFee(
  rates: ShippingRate[],
  handlingFee: number = 5.0
): ShippingRate[] {
  return rates.map((rate) => {
    const rawTotal = rate.totalCost + handlingFee;
    const roundedTotal = Math.ceil(rawTotal); // Round up to nearest dollar
    return {
      ...rate,
      totalCost: roundedTotal,
    };
  });
}
