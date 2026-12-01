import Link from "next/link";
import { auth } from "@/lib/auth";

/**
 * Confirmation after checkout.
 *
 * Three outcomes land here, and saying "Payment Successful!" for all of them
 * would be a lie for two: an invoiced order has not been paid, and a requested
 * one has not even been billed yet. The copy is chosen from `?invoice=`, which
 * the checkout route sets.
 */
type PageProps = {
  // Next.js 16: searchParams is a Promise. Reading it synchronously yields
  // undefined and would silently fall through to the card wording.
  searchParams: Promise<{ invoice?: string; order?: string }>;
};

type Outcome = "paid" | "invoice-sent" | "invoice-requested";

const COPY: Record<Outcome, { mark: string; tone: string; title: string; body: string }> = {
  paid: {
    mark: "✓",
    tone: "text-green-500",
    title: "Payment successful",
    body: "Thank you for your purchase. You will receive a confirmation email shortly.",
  },
  "invoice-sent": {
    mark: "✓",
    tone: "text-green-500",
    title: "Order placed",
    body: "Your invoice is on its way by email. It can be paid by card or bank transfer, and your order is being prepared now — you do not need to wait for payment to clear.",
  },
  "invoice-requested": {
    mark: "✉",
    tone: "text-sky-600",
    title: "Order received",
    body: "We have your order and will email your invoice once it has been reviewed, usually within one business day. Nothing has been charged.",
  },
};

export default async function CheckoutSuccessPage({ searchParams }: PageProps) {
  const session = await auth();
  const { invoice, order } = await searchParams;

  const outcome: Outcome =
    invoice === "sent"
      ? "invoice-sent"
      : invoice === "requested"
        ? "invoice-requested"
        : "paid";
  const copy = COPY[outcome];

  return (
    <main className="container mx-auto px-4 py-16 text-center">
      {/* Load-bearing — see the note in auth/signin/page.tsx. This is the
          first thing a customer sees after checking out. */}
      <div className="glass-panel p-8 max-w-md mx-auto">
        <div className={`${copy.tone} text-6xl mb-4`}>{copy.mark}</div>
        <h1 className="text-3xl font-bold mb-4">{copy.title}</h1>
        <p className="text-gray-600 mb-4">{copy.body}</p>
        {order && (
          <p className="text-sm text-gray-500 mb-8">
            Order reference <span className="font-mono">{order}</span>
          </p>
        )}
        {!order && <div className="mb-4" />}

        <div className="space-y-4">
          {session ? (
            <Link
              href="/account/orders"
              className="inline-block bg-blue-600 text-white px-6 py-3 rounded hover:bg-blue-700"
            >
              View Your Orders
            </Link>
          ) : (
            <>
              <p className="text-gray-600">
                Sign in to view your order history and track your orders.
              </p>
              <Link
                href="/auth/signin"
                className="inline-block bg-blue-600 text-white px-6 py-3 rounded hover:bg-blue-700"
              >
                Sign In
              </Link>
            </>
          )}

          <div>
            <Link
              href="/products"
              className="inline-block text-gray-600 hover:text-gray-900 underline"
            >
              Continue Shopping
            </Link>
          </div>
        </div>
      </div>
    </main>
  );
}
