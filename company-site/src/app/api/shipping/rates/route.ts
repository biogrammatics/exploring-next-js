import { NextRequest, NextResponse } from "next/server";
import {
  getQuotedRates,
  type ShippingDestination,
} from "@/lib/shipstation";
import { BODY_LIMITS, readJsonBody } from "@/lib/request-body";

export async function POST(request: NextRequest) {
  try {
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
