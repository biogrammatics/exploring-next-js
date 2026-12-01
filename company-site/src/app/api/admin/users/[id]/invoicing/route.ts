import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireSuperAdmin } from "@/lib/auth-guards";
import { isValidEmail, normalizeEmail } from "@/lib/identity";
import { DEFAULT_PAYMENT_TERMS_DAYS } from "@/lib/invoicing";

type RouteParams = { params: Promise<{ id: string }> };

const MAX_TERMS_DAYS = 365;

/**
 * Grant or revoke an account's standing authority to buy on terms.
 *
 * `requireSuperAdmin`, unlike the per-order invoice endpoint which only needs
 * `requireAdmin`. The distinction is deliberate: billing one order is an
 * operational act, while granting an account standing credit decides that
 * every future order ships before payment with no further review. That is a
 * financial policy decision and belongs with the same authority that changes
 * roles.
 */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  const guard = await requireSuperAdmin();
  if (guard.response) return guard.response;

  const { id } = await params;

  let body: {
    invoicingEnabled?: unknown;
    paymentTermsDays?: unknown;
    billingContactEmail?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (typeof body.invoicingEnabled !== "boolean") {
    return NextResponse.json(
      { error: "invoicingEnabled is required and must be a boolean." },
      { status: 400 }
    );
  }

  let paymentTermsDays: number | null = null;
  if (body.paymentTermsDays !== undefined && body.paymentTermsDays !== null) {
    if (
      typeof body.paymentTermsDays !== "number" ||
      !Number.isInteger(body.paymentTermsDays) ||
      body.paymentTermsDays < 1 ||
      body.paymentTermsDays > MAX_TERMS_DAYS
    ) {
      return NextResponse.json(
        {
          error: `paymentTermsDays must be a whole number of days between 1 and ${MAX_TERMS_DAYS}.`,
        },
        { status: 400 }
      );
    }
    paymentTermsDays = body.paymentTermsDays;
  }

  let billingContactEmail: string | null = null;
  if (
    body.billingContactEmail !== undefined &&
    body.billingContactEmail !== null &&
    body.billingContactEmail !== ""
  ) {
    if (!isValidEmail(body.billingContactEmail)) {
      return NextResponse.json(
        { error: "billingContactEmail is not a valid email address." },
        { status: 400 }
      );
    }
    billingContactEmail = normalizeEmail(body.billingContactEmail);
  }

  const user = await prisma.user.findUnique({
    where: { id },
    select: { id: true, email: true, invoicingEnabled: true },
  });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  const enabling = body.invoicingEnabled;

  const updated = await prisma.user.update({
    where: { id },
    data: {
      invoicingEnabled: enabling,
      // Default the terms on the way in, so an approved account can never end
      // up enabled with null terms and silently fall back at billing time.
      paymentTermsDays: enabling
        ? (paymentTermsDays ?? DEFAULT_PAYMENT_TERMS_DAYS)
        : paymentTermsDays,
      billingContactEmail,
      // Stamp the approval, and clear it on revocation so the record always
      // reflects the current grant rather than a stale one.
      invoicingApprovedAt: enabling ? new Date() : null,
      invoicingApprovedById: enabling ? guard.session.user.id : null,
    },
    select: {
      id: true,
      email: true,
      invoicingEnabled: true,
      paymentTermsDays: true,
      billingContactEmail: true,
      invoicingApprovedAt: true,
      invoicingApprovedById: true,
    },
  });

  console.info(
    `[credit] ${guard.session.user.email} ${enabling ? "granted" : "revoked"} invoicing for ${user.email}`
  );

  return NextResponse.json(updated);
}
