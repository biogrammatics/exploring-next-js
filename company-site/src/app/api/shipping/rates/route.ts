import { NextRequest, NextResponse } from "next/server";
import {
  getQuotedRates,
  type ShippingDestination,
} from "@/lib/shipstation";
import { BODY_LIMITS, readJsonBody } from "@/lib/request-body";
import { rateLimitResponse, RATE_LIMITS } from "@/lib/rate-limit";

/**
 * Quote shipping for a destination.
 *
 * Public and unauthenticated, because the price has to be visible before
 * anyone has an account. That makes it the one endpoint here that spends a
 * metered third-party allowance on behalf of an anonymous caller, so it is
 * limited per IP (AUDIT M81) and `getQuotedRates` serves repeat destinations
 * from its own short-lived cache. Exhausting the ShipStation allowance would
 * not surface as an error: it would surface as every later checkout falling
 * through to SHIPPING_PENDING_QUOTE, i.e. real orders shipping unpriced.
 */
export async function POST(request: NextRequest) {
  try {
    const limited = rateLimitResponse(
      RATE_LIMITS.shippingRates,
      request.headers
    );
    if (limited) return limited;

    const body = await readJsonBody<ShippingDestination>(
      request,
      BODY_LIMITS.small
    );
    if (body.response) return body.response;
    const { postalCode, country, state, city } = body.value;

    if (!postalCode || !country) {
      return NextResponse.json(
        { error: "Postal code and country are required" },
        { status: 400 }
      );
    }

    const ratesWithHandling = await getQuotedRates({
      postalCode,
      country,
      state,
      city,
    });

    return NextResponse.json({ rates: ratesWithHandling });
  } catch (error) {
    console.error("Shipping rate error:", error);

    // Return a fallback flat rate if ShipStation is unavailable
    return NextResponse.json({
      rates: [],
      fallback: true,
      message: "Unable to calculate shipping rates. Shipping will be calculated separately.",
    });
  }
}
