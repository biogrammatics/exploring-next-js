import { prisma } from "@/lib/db";
import { normalizeEmail } from "@/lib/identity";

/**
 * Which addresses an account has actually proved it controls.
 *
 * Two, and only two: the account's own address, proved by clicking a magic
 * link, and any `AuthorizedEmail` in ACTIVE status, proved by accepting an
 * invitation sent to it. A PENDING invitation proves nothing — anyone can type
 * an address into the team form — and a REVOKED one proved something that has
 * since been withdrawn.
 *
 * This exists because being signed in proves control of the ORDERING mailbox
 * and nothing else. Checkout let a buyer nominate any address for the invoice
 * and a real finalized Stripe invoice was emailed there: a branded,
 * DKIM-signed bill delivered to someone who never asked for it, with that
 * recipient's Stripe customer record then permanently cross-linked onto the
 * buyer's account.
 *
 * On a team login `session.user.id` is the OWNER's id, so the question this
 * answers is "does the account control this address", not "does the person at
 * the keyboard" — which is the right question for where an account's bill goes.
 */
export async function isAddressOnAccount(
  userId: string,
  email: string
): Promise<boolean> {
  const wanted = normalizeEmail(email);

  const [user, authorized] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { email: true } }),
    prisma.authorizedEmail.findMany({
      where: { userId, status: "ACTIVE" },
      select: { email: true },
    }),
  ]);

  if (!user) return false;

  // Addresses are normalized on write (lib/identity), but normalize on read
  // too: a row written before that convention, or by any path that skipped it,
  // must not make this fail open.
  return (
    normalizeEmail(user.email) === wanted ||
    authorized.some((a) => normalizeEmail(a.email) === wanted)
  );
}
