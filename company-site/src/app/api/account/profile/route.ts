import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import { updateProfileSchema, formatZodError } from "@/lib/validations";
import { BODY_LIMITS, readJsonBody } from "@/lib/request-body";

export async function GET() {
  const guard = await requireUser();
  if (guard.response) return guard.response;
  const { session } = guard;

  // A team login reads the owner's profile deliberately: a colleague placing
  // an order needs the shipping address on it. Writing it is another matter —
  // see the PUT below.

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: {
      name: true,
      email: true,
      phone: true,
      address1: true,
      address2: true,
      city: true,
      state: true,
      zip: true,
      country: true,
    },
  });

  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  return NextResponse.json(user);
}

export async function PUT(request: NextRequest) {
  const guard = await requireUser();
  if (guard.response) return guard.response;
  const { session } = guard;

  // This route used `auth()` directly and checked only that someone was signed
  // in, skipping both `requireUser()` and the team-login rejection its two
  // siblings perform (`change-email`, `team`). A colleague signed in through
  // an owner's AuthorizedEmail could therefore rewrite the owner's name, phone
  // and shipping address — and `checkout/page.tsx` pre-fills from this row, so
  // the owner's next order would have shipped to the colleague's address.
  //
  // `requireUser()` deliberately does not reject team logins by itself; each
  // caller decides, because reading the owner's profile is legitimate here and
  // rewriting it is not.
  if (session.user.isTeamLogin) {
    return NextResponse.json(
      { error: "Team members cannot change account settings" },
      { status: 403 }
    );
  }

  const raw = await readJsonBody(request, BODY_LIMITS.profile);
  if (raw.response) return raw.response;
  const parsed = updateProfileSchema.safeParse(raw.value);

  if (!parsed.success) {
    return NextResponse.json(formatZodError(parsed.error), { status: 400 });
  }

  const user = await prisma.user.update({
    where: { id: session.user.id },
    data: parsed.data,
  });

  return NextResponse.json(user);
}
