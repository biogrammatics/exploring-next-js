import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { stripe } from "@/lib/stripe";
import { auth } from "@/lib/auth";
import { getQuotedRates, type ShippingRate } from "@/lib/shipstation";
import { SHIPPING_PENDING_QUOTE } from "@/lib/order-status";
import { isStrainPurchasable, isVectorPurchasable } from "@/lib/visibility";
import { isValidEmail, normalizeEmail } from "@/lib/identity";
import { validateAddress } from "@/lib/address";
import { rateLimitResponse, RATE_LIMITS } from "@/lib/rate-limit";
import { BODY_LIMITS, readJsonBody } from "@/lib/request-body";
import { californiaTaxRate, issueInvoiceForOrder } from "@/lib/invoicing";
import { salesTaxCents } from "@/lib/sales-tax";
import { isAddressOnAccount } from "@/lib/account-emails";
import { notifyInvoiceRequested } from "@/lib/invoice-notification";
import { sendOrderConfirmation } from "@/lib/order-notification";
import { absoluteUrl } from "@/lib/site";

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
    // This route sends mail and can raise a real Stripe invoice, so it falls
    // under the rule every other such endpoint already follows. It was the
    // one exception (AUDIT H63). A second, address-keyed pass runs once the
    // customer email is known, so one IP cannot work through a list of
    // victims and one victim cannot be targeted from many IPs.
    const ipLimited = rateLimitResponse(RATE_LIMITS.checkout, request.headers);
    if (ipLimited) return ipLimited;

    const session = await auth();
    const body = await readJsonBody<{
      items: CheckoutItem[];
      shipping?: ShippingAddress;
      shippingRate?: ShippingRateInfo | null;
      /**
       * Accepted and ignored. Account creation is no longer optional: every
       * card order establishes one, and invoicing requires a session. Older
       * clients still send it, so it stays in the type rather than tripping
       * an unknown-field rejection.
       */
      createAccount?: boolean;
      paymentMethod?: "card" | "invoice";
      billingContactEmail?: string | null;
    }>(request, BODY_LIMITS.checkout);
    if (body.response) return body.response;
    const {
      items,
      shipping,
      shippingRate,
      paymentMethod,
      billingContactEmail,
    } = body.value;

    // "card" is the default, so an older client that sends no paymentMethod
    // keeps working unchanged.
    const payByInvoice = paymentMethod === "invoice";
    if (paymentMethod !== undefined && !["card", "invoice"].includes(paymentMethod)) {
      return NextResponse.json(
        { error: "Unsupported payment method" },
        { status: 400 }
      );
    }

    // Anyone may ask to be invoiced, signed in or not. There is no approval
    // gate: this automates what the team already did by hand for whoever
    // asked, rather than introducing a credit check that never existed.
    //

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

    const emailLimited = rateLimitResponse(
      RATE_LIMITS.checkout,
      request.headers,
      customerEmail
    );
    if (emailLimited) return emailLimited;

    // ── Who may order, and on what terms ──────────────────────────────
    // Both paths sit behind an email address we can reach. Card checkout
    // establishes an account if one does not exist, so every order has a
    // durable record rather than a guest row nobody can chase.
    //
    // Terms are stricter: paying by invoice means the goods leave before the
    // money arrives, so it requires a signed-in session. In this application
    // a session can only come from clicking a magic link, so it is proof the
    // customer controls that mailbox — which anonymous checkout never
    // established (AUDIT H63).
    //
    // Worth stating plainly, because it is the limit of this gate: mailbox
    // control is not identity and not creditworthiness. A disposable address
    // passes it, and it says NOTHING about where the invoice is sent — this
    // comment used to claim it stopped third-party delivery and it never did;
    // that is enforced separately, below. What it buys is an account to chase
    // for every terms order. If first-order losses ever justify it, the next
    // lever is a value cap on a new account's first invoice order, here.
    if (payByInvoice && !session?.user) {
      return NextResponse.json(
        {
          error:
            "Paying by invoice needs an account. Sign in, or choose card payment.",
          code: "SIGN_IN_REQUIRED",
        },
        { status: 401 }
      );
    }

    // ── Where the invoice is sent ─────────────────────────────────────
    // Optionally the bill goes to accounts payable rather than to the person
    // ordering. That address must be one the ACCOUNT has proved it controls,
    // not merely one the buyer typed.
    //
    // It used to be taken on trust, format-checked only, and preferred over
    // the signed-in address — so a buyer could place a real Net-30 order and
    // have a finalized Stripe invoice emailed to anyone. The sign-in gate
    // above does not stop that, despite what its comment used to claim:
    // signing in proves control of the ORDERING mailbox and says nothing
    // about the billing one.
    //
    // Verified means the account's own address, or an ACTIVE AuthorizedEmail —
    // someone who accepted an invitation sent to that mailbox. Anything else
    // is refused here rather than quietly ignored, because a customer who
    // asked for the bill to go to purchasing needs to know it will not.
    let invoiceEmail: string | null = null;
    if (payByInvoice && billingContactEmail && billingContactEmail.trim()) {
      if (!isValidEmail(billingContactEmail)) {
        return NextResponse.json(
          { error: "The billing email address is not valid." },
          { status: 400 }
        );
      }
      const candidate = normalizeEmail(billingContactEmail);
      const owned = await isAddressOnAccount(session!.user!.id, candidate);
      if (!owned) {
        return NextResponse.json(
          {
            error:
              "We can only send invoices to an address on your account. Add it under team access and accept the invitation, then order again — or leave this blank to have the invoice sent to you.",
            code: "BILLING_EMAIL_NOT_ON_ACCOUNT",
          },
          { status: 403 }
        );
      }
      invoiceEmail = candidate;
    }

    // ── Address ───────────────────────────────────────────────────────
    // Validated and normalised before anything reads it, so tax, the carrier
    // quote, the invoice and the shipping label all see the same codes. The
    // form posts ISO codes from the same tables, but the server does not
    // trust that: the free-text state field this replaces let a customer type
    // "California" and be charged no sales tax, because the rate rule matched
    // the string "CA" (AUDIT C62). An unrecognised region is now an error the
    // customer sees, never a silent $0 tax line.
    const addressCheck = validateAddress(shipping);
    if (!addressCheck.ok) {
      return NextResponse.json(
        { error: "Check the shipping address", details: addressCheck.errors },
        { status: 400 }
      );
    }
    const address = addressCheck.address;

    // Build Stripe line items by looking up each product type
    type StripeLineItem = {
      price_data: {
        currency: string;
        product_data: { name: string; description?: string };
        unit_amount: number;
      };
      quantity: number;
      tax_rates?: string[];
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
    let quotedRates: ShippingRate[] = [];
    let carrierUnavailable = false;
    try {
      const rates = await getQuotedRates({
        postalCode: address.zip,
        country: address.country,
        state: address.state,
        city: address.city,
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

    // Sales tax on the goods only. California does not tax separately stated
    // delivery, so shippingCostCents is excluded. Computed server-side from
    // the submitted destination, exactly like the shipping price — the
    // browser shows the same figure but has no say in what is charged.
    const taxAmount = salesTaxCents(subtotal, {
      country: address.country,
      state: address.state,
    });

    const totalAmount = subtotal + shippingCostCents + taxAmount;

    // Create pending order
    const order = await prisma.order.create({
      data: {
        customerEmail,
        userId: session?.user?.id || null,
        // Card orders wait at PENDING for Stripe. Invoice orders start at
        // INVOICE_REQUESTED and only reach INVOICED once a real invoice has
        // been finalized and sent, so a failure here is always recoverable.
        status: payByInvoice ? "INVOICE_REQUESTED" : "PENDING",
        billingContactEmail: invoiceEmail,
        subtotal,
        shippingCost: shippingCostCents,
        taxAmount,
        total: totalAmount,
        shippingName: address.name,
        shippingPhone: shipping.phone,
        shippingAddress1: address.address1,
        shippingAddress2: address.address2,
        shippingCity: address.city,
        shippingState: address.state,
        shippingZip: address.zip,
        shippingCountry: address.country,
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
    // Net 30, raised and sent the moment the order is placed.
    if (payByInvoice) {
      try {
        const result = await issueInvoiceForOrder(order.id);
        // The order is real now — invoiced, and being prepared. Best-effort,
        // so a mail failure cannot undo an invoice Stripe has already sent.
        await sendOrderConfirmation(order.id);
        return NextResponse.json({
          paymentMethod: "invoice",
          status: "INVOICED",
          orderNumber: order.orderNumber,
          hostedInvoiceUrl: result.hostedInvoiceUrl,
          url: `/checkout/success?order=${encodeURIComponent(order.orderNumber)}&invoice=sent`,
        });
      } catch (error) {
        // The order is captured and stays at INVOICE_REQUESTED, so nothing is
        // lost and an admin can retry from the order page. Tell the customer
        // their order was received rather than that payment failed — it has
        // not been attempted.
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

    // Create Stripe checkout session.
    //
    // Tax goes on the line items as an explicit rate, NOT via automatic_tax:
    // Stripe sources US sales tax to the destination, and this business
    // collects at its own location rate. The shipping line is appended last
    // and deliberately left untaxed.
    if (taxAmount > 0) {
      const taxRateId = await californiaTaxRate(stripe);
      for (const item of lineItems) {
        const isShipping = item.price_data.product_data.name.startsWith("Shipping:");
        if (!isShipping) item.tax_rates = [taxRateId];
      }
    }

    const stripeSession = await stripe.checkout.sessions.create({
      payment_method_types: ["card"],
      line_items: lineItems,
      mode: "payment",
      // Built from siteUrl(), not NEXT_PUBLIC_BASE_URL. Next inlines every
      // NEXT_PUBLIC_ value at BUILD time — in server code as well as client —
      // so this handler used to compile down to a string literal with no
      // process.env lookup left to re-read. Changing the variable and
      // restarting moved nothing; only a rebuild did. That made the launch
      // origin a four-variable flip where three took effect on restart and the
      // fourth silently did not, on the one path least likely to be noticed.
      // `siteUrl()` reads process.env per request, so this now follows
      // SITE_URL like canonical tags, Open Graph and the sitemap. Closes H10.
      success_url: absoluteUrl("/checkout/success?session_id={CHECKOUT_SESSION_ID}"),
      cancel_url: absoluteUrl("/checkout/cancelled"),
      customer_email: customerEmail,
      metadata: {
        orderId: order.id,
        // Always true now: a card order either belongs to a signed-in user
        // or establishes an account for the address it was placed with.
        // The flag stays in the metadata so a session created before this
        // change still reads correctly on replay.
        createAccount: "true",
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
