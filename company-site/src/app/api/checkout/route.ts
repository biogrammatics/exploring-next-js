import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { stripe } from "@/lib/stripe";
import { auth } from "@/lib/auth";
import { getQuotedRates, type ShippingRate } from "@/lib/shipstation";
import { SHIPPING_PENDING_QUOTE } from "@/lib/order-status";
import { isStrainPurchasable, isVectorPurchasable } from "@/lib/visibility";
import { isValidEmail, normalizeEmail } from "@/lib/identity";
import { issueInvoiceForOrder } from "@/lib/invoicing";
import { notifyInvoiceRequested } from "@/lib/invoice-notification";

const MAX_QUANTITY_PER_ITEM = 1000;

interface ShippingAddress {
  name: string;
  email: string;
  phone: string;
  address1: string;
  address2: string;
  city: string;
  state: string;
  zip: string;
  country: string;
}

interface CheckoutItem {
  productId: string;
  productType: "vector" | "strain" | "product";
  quantity: number;
}

interface ShippingRateInfo {
  serviceCode: string;
  // serviceName and costCents may be sent by the client for display purposes
  // but are NOT trusted — the authoritative price is recomputed server-side
  // from serviceCode against the shipping destination.
  serviceName?: string;
  costCents?: number;
}

export async function POST(request: NextRequest) {
  try {
    const session = await auth();
    const { items, shipping, shippingRate, createAccount, paymentMethod } =
      (await request.json()) as {
        items: CheckoutItem[];
        shipping?: ShippingAddress;
        shippingRate?: ShippingRateInfo | null;
        createAccount?: boolean;
        paymentMethod?: "card" | "invoice";
      };

    // "card" is the default, so an older client that sends no paymentMethod
    // keeps working unchanged.
    const payByInvoice = paymentMethod === "invoice";
    if (paymentMethod !== undefined && !["card", "invoice"].includes(paymentMethod)) {
      return NextResponse.json(
        { error: "Unsupported payment method" },
        { status: 400 }
      );
    }

    // Billing on terms means shipping goods before being paid, so it is only
    // ever offered to an account we can hold responsible. A team login is
    // allowed: session.user.id is the OWNER's id, so the credit decision and
    // the billing contact both resolve to the account, not the colleague.
    if (payByInvoice && !session?.user?.id) {
      return NextResponse.json(
        { error: "Please sign in to request an invoice." },
        { status: 401 }
      );
    }

    if (!items || !Array.isArray(items) || items.length === 0) {
      return NextResponse.json(
        { error: "Items are required" },
        { status: 400 }
      );
    }

    if (!shipping?.email) {
      return NextResponse.json(
        { error: "Email is required" },
        { status: 400 }
      );
    }

    if (!isValidEmail(shipping.email)) {
      return NextResponse.json(
        { error: "A valid email address is required" },
        { status: 400 }
      );
    }

    // Normalize once and use the same value for the order record and Stripe
    // so the webhook's user lookup matches the account row.
    const customerEmail = normalizeEmail(shipping.email);

    // Build Stripe line items by looking up each product type
    type StripeLineItem = {
      price_data: {
        currency: string;
        product_data: { name: string; description?: string };
        unit_amount: number;
      };
      quantity: number;
    };

    const lineItems: StripeLineItem[] = [];
    let subtotal = 0;

    // Track each product type separately so every charged item is persisted as
    // its corresponding order-item record (not just vectors).
    const vectorItems: { vectorId: string; quantity: number; price: number }[] = [];
    const strainItems: { strainId: string; quantity: number; price: number }[] = [];
    const productItems: { productId: string; quantity: number; price: number }[] = [];

    for (const item of items) {
      // Reject non-positive / non-integer / absurd quantities before they can
      // corrupt the subtotal.
      if (
        !Number.isInteger(item.quantity) ||
        item.quantity < 1 ||
        item.quantity > MAX_QUANTITY_PER_ITEM
      ) {
        return NextResponse.json(
          { error: `Invalid quantity for item "${item.productId}"` },
          { status: 400 }
        );
      }

      if (item.productType === "vector") {
        const vector = await prisma.vector.findUnique({
          where: { id: item.productId },
          include: { productStatus: true },
        });

        // Same predicate as the public catalog: unpublished / unavailable /
        // not-for-sale / unpriced vectors cannot be bought even if the client
        // knows the id.
        if (!vector || !isVectorPurchasable(vector)) {
          return NextResponse.json(
            {
              error: `Vector "${vector?.name || item.productId}" is not available for sale`,
            },
            { status: 400 }
          );
        }
        const vectorPrice = vector.salePrice as number;

        lineItems.push({
          price_data: {
            currency: "usd",
            product_data: {
              name: vector.name,
              description: vector.description || undefined,
            },
            unit_amount: vectorPrice,
          },
          quantity: item.quantity,
        });

        subtotal += vectorPrice * item.quantity;
        vectorItems.push({
          vectorId: vector.id,
          quantity: item.quantity,
          price: vectorPrice,
        });
      } else if (item.productType === "strain") {
        const strain = await prisma.pichiaStrain.findUnique({
          where: { id: item.productId },
          include: { productStatus: true },
        });

        if (!strain || !isStrainPurchasable(strain)) {
          return NextResponse.json(
            {
              error: `Strain "${strain?.name || item.productId}" is not available`,
            },
            { status: 400 }
          );
        }
        const strainPrice = strain.salePrice as number;

        lineItems.push({
          price_data: {
            currency: "usd",
            product_data: {
              name: strain.name,
              description: strain.genotype || undefined,
            },
            unit_amount: strainPrice,
          },
          quantity: item.quantity,
        });

        subtotal += strainPrice * item.quantity;
        strainItems.push({
          strainId: strain.id,
          quantity: item.quantity,
          price: strainPrice,
        });
      } else {
        // Fallback to generic Product model
        const product = await prisma.product.findUnique({
          where: { id: item.productId, active: true },
        });

        if (!product) {
          return NextResponse.json(
            { error: `Product "${item.productId}" not found or inactive` },
            { status: 400 }
          );
        }

        lineItems.push({
          price_data: {
            currency: "usd",
            product_data: {
              name: product.name,
              description: product.description || undefined,
            },
            unit_amount: product.price,
          },
          quantity: item.quantity,
        });

        subtotal += product.price * item.quantity;
        productItems.push({
          productId: product.id,
          quantity: item.quantity,
          price: product.price,
        });
      }
    }

    // ── Shipping ───────────────────────────────────────────────────────
    // Every product sold here is physical, so shipping is never optional and
    // never client-controlled. The server quotes the carrier itself for the
    // submitted destination:
    //   * client selected a service  -> price re-derived from the quote
    //   * no selection, quote exists  -> reject; the client must pick one
    //   * no selection, carrier down  -> accept the order with shipping owed
    //                                    (SHIPPING_PENDING_QUOTE), never $0
    // The client's `ratesFallback` flag is not consulted.
    if (!shipping.zip || !shipping.country) {
      return NextResponse.json(
        { error: "A shipping address is required to calculate shipping" },
        { status: 400 }
      );
    }

    let quotedRates: ShippingRate[] = [];
    let carrierUnavailable = false;
    try {
      const rates = await getQuotedRates({
        postalCode: shipping.zip,
        country: shipping.country,
        state: shipping.state,
        city: shipping.city,
      });
      quotedRates = Array.isArray(rates) ? rates : [];
    } catch (err) {
      console.error("Server-side shipping rate lookup failed:", err);
      carrierUnavailable = true;
    }

    let shippingCostCents = 0;
    let shippingServiceName: string | null = null;
    let shippingPending = false;

    if (shippingRate?.serviceCode) {
      if (carrierUnavailable) {
        return NextResponse.json(
          { error: "Unable to verify shipping rates. Please try again." },
          { status: 502 }
        );
      }

      const matched = quotedRates.find(
        (r) => r.serviceCode === shippingRate.serviceCode
      );
      if (!matched) {
        return NextResponse.json(
          {
            error:
              "The selected shipping method is no longer available. Please reselect a shipping option.",
          },
          { status: 400 }
        );
      }

      // Handling fee already applied in getQuotedRates; totalCost is a whole
      // number of dollars.
      shippingCostCents = Math.round(matched.totalCost * 100);
      shippingServiceName = matched.serviceName;

      lineItems.push({
        price_data: {
          currency: "usd",
          product_data: {
            name: `Shipping: ${shippingServiceName}`,
          },
          unit_amount: shippingCostCents,
        },
        quantity: 1,
      });
    } else if (!carrierUnavailable && quotedRates.length > 0) {
      return NextResponse.json(
        { error: "Please select a shipping method" },
        { status: 400 }
      );
    } else {
      // Carrier threw or returned no services for this destination. Take the
      // order so the sale isn't lost, but record that shipping is still owed.
      shippingPending = true;
      shippingServiceName = SHIPPING_PENDING_QUOTE;
      shippingCostCents = 0;
    }

    // Defense-in-depth: the persisted item prices must sum to the subtotal we
    // charge. These are built from the same values, so a mismatch means a code
    // bug — fail closed rather than charge an amount we can't account for.
    const persistedSubtotal =
      vectorItems.reduce((s, i) => s + i.price * i.quantity, 0) +
      strainItems.reduce((s, i) => s + i.price * i.quantity, 0) +
      productItems.reduce((s, i) => s + i.price * i.quantity, 0);
    if (persistedSubtotal !== subtotal) {
      console.error(
        `Checkout subtotal mismatch: charged ${subtotal}, persisted ${persistedSubtotal}`
      );
      return NextResponse.json(
        { error: "Order total could not be verified. Please try again." },
        { status: 500 }
      );
    }

    const totalAmount = subtotal + shippingCostCents;

    // Create pending order
    const order = await prisma.order.create({
      data: {
        customerEmail,
        userId: session?.user?.id || null,
        // Card orders wait at PENDING for Stripe. Invoice orders start at
        // INVOICE_REQUESTED and only reach INVOICED once a real invoice has
        // been finalized and sent, so a failure here is always recoverable.
        status: payByInvoice ? "INVOICE_REQUESTED" : "PENDING",
        subtotal,
        shippingCost: shippingCostCents,
        total: totalAmount,
        shippingName: shipping.name,
        shippingPhone: shipping.phone,
        shippingAddress1: shipping.address1,
        shippingAddress2: shipping.address2,
        shippingCity: shipping.city,
        shippingState: shipping.state,
        shippingZip: shipping.zip,
        shippingCountry: shipping.country,
        shippingMethod: shippingServiceName,
        // Persist every charged item as its corresponding order-item record.
        vectorOrderItems: {
          create: vectorItems.map((vi) => ({
            vectorId: vi.vectorId,
            quantity: vi.quantity,
            price: vi.price,
          })),
        },
        strainOrderItems: {
          create: strainItems.map((si) => ({
            strainId: si.strainId,
            quantity: si.quantity,
            price: si.price,
          })),
        },
        items: {
          create: productItems.map((pi) => ({
            productId: pi.productId,
            quantity: pi.quantity,
            price: pi.price,
          })),
        },
      },
    });

    // ── Pay by invoice ─────────────────────────────────────────────────
    // No Checkout Session: the money is collected by a Stripe invoice on
    // terms. An approved account is billed immediately; anyone else leaves a
    // request for an admin to approve, which is also what grants them the
    // flag for next time.
    if (payByInvoice) {
      const account = await prisma.user.findUnique({
        where: { id: session!.user!.id },
        select: { invoicingEnabled: true, paymentTermsDays: true },
      });

      if (!account?.invoicingEnabled) {
        await notifyInvoiceRequested({
          orderNumber: order.orderNumber,
          orderId: order.id,
          customerEmail,
          total: totalAmount,
        });
        return NextResponse.json({
          paymentMethod: "invoice",
          status: "INVOICE_REQUESTED",
          orderNumber: order.orderNumber,
          url: `/checkout/success?order=${encodeURIComponent(order.orderNumber)}&invoice=requested`,
        });
      }

      try {
        const result = await issueInvoiceForOrder(order.id, {
          termsDays: account.paymentTermsDays,
        });
        return NextResponse.json({
          paymentMethod: "invoice",
          status: "INVOICED",
          orderNumber: order.orderNumber,
          hostedInvoiceUrl: result.hostedInvoiceUrl,
          url: `/checkout/success?order=${encodeURIComponent(order.orderNumber)}&invoice=sent`,
        });
      } catch (error) {
        // The order stays at INVOICE_REQUESTED, so nothing is lost and an
        // admin can retry. Tell the customer their order was received rather
        // than that payment failed — it has not been attempted.
        console.error(
          `[order ${order.orderNumber}] invoice could not be raised:`,
          error
        );
        await notifyInvoiceRequested({
          orderNumber: order.orderNumber,
          orderId: order.id,
          customerEmail,
          total: totalAmount,
          failed: true,
        });
        return NextResponse.json({
          paymentMethod: "invoice",
          status: "INVOICE_REQUESTED",
          orderNumber: order.orderNumber,
          url: `/checkout/success?order=${encodeURIComponent(order.orderNumber)}&invoice=requested`,
        });
      }
    }

    // Create Stripe checkout session
    const stripeSession = await stripe.checkout.sessions.create({
      payment_method_types: ["card"],
      line_items: lineItems,
      mode: "payment",
      success_url: `${process.env.NEXT_PUBLIC_BASE_URL}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.NEXT_PUBLIC_BASE_URL}/checkout/cancelled`,
      customer_email: customerEmail,
      metadata: {
        orderId: order.id,
        createAccount: createAccount ? "true" : "false",
        shippingPending: shippingPending ? "true" : "false",
      },
    });

    // Update order with session ID
    await prisma.order.update({
      where: { id: order.id },
      data: { stripeSessionId: stripeSession.id },
    });

    return NextResponse.json({
      sessionId: stripeSession.id,
      url: stripeSession.url,
    });
  } catch (error) {
    console.error("Checkout error:", error);
    return NextResponse.json(
      { error: "Failed to create checkout session" },
      { status: 500 }
    );
  }
}
