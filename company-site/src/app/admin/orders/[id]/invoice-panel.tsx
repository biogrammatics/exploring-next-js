"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { OrderStatus } from "@/generated/prisma/client";

interface Props {
  orderId: string;
  orderNumber: string;
  status: OrderStatus;
  stripeInvoiceId: string | null;
  poNumber: string | null;
  paymentTermsDays: number | null;
  invoiceSentAt: Date | null;
  invoiceDueAt: Date | null;
}

/** Pull a usable message out of an error response body. */
async function errorMessage(response: Response, fallback: string) {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === "string" && body.error) return body.error;
  } catch {
    // non-JSON body; fall through
  }
  return `${fallback} (${response.status})`;
}

function formatDate(date: Date | null) {
  if (!date) return null;
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(
    new Date(date)
  );
}

/**
 * Retrying an invoice that did not go out, and the record of one that did.
 *
 * Invoices are raised automatically the moment an order is placed, so an order
 * resting at INVOICE_REQUESTED means Stripe refused and nobody has been
 * billed. This is a recovery surface, not an approval queue.
 *
 * Kept apart from the status dropdown deliberately: sending emails a real bill
 * to a customer, which should take a considered action rather than a stray
 * selection in a generic select.
 */
export function InvoicePanel({
  orderId,
  orderNumber,
  status,
  stripeInvoiceId,
  poNumber,
  paymentTermsDays,
  invoiceSentAt,
  invoiceDueAt,
}: Props) {
  const router = useRouter();

  const [po, setPo] = useState(poNumber ?? "");
  const [terms, setTerms] = useState<string>(
    paymentTermsDays ? String(paymentTermsDays) : ""
  );
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Nothing to show for an ordinary card order that was never invoiced.
  if (status !== "INVOICE_REQUESTED" && !stripeInvoiceId) return null;

  async function send() {
    setSending(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {};
      if (po.trim()) payload.poNumber = po.trim();
      if (terms.trim()) payload.termsDays = Number(terms);

      const response = await fetch(`/api/admin/orders/${orderId}/invoice`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        setError(await errorMessage(response, "Could not send the invoice"));
        return;
      }
      router.refresh();
    } catch {
      setError("Could not reach the server. The order is unchanged.");
    } finally {
      setSending(false);
    }
  }

  if (stripeInvoiceId) {
    return (
      <section className="bg-white border rounded-lg p-6 mb-6">
        <h2 className="text-lg font-semibold mb-4">Invoice</h2>
        <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-gray-500">Stripe invoice</dt>
            <dd className="font-mono text-xs break-all">{stripeInvoiceId}</dd>
          </div>
          <div>
            <dt className="text-gray-500">Purchase order</dt>
            <dd>{poNumber || <span className="text-gray-400">none</span>}</dd>
          </div>
          <div>
            <dt className="text-gray-500">Terms</dt>
            <dd>{paymentTermsDays ? `Net ${paymentTermsDays}` : "—"}</dd>
          </div>
          <div>
            <dt className="text-gray-500">Sent</dt>
            <dd>{formatDate(invoiceSentAt) ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-gray-500">Due</dt>
            <dd>{formatDate(invoiceDueAt) ?? "—"}</dd>
          </div>
        </dl>
        <p className="mt-4 text-xs text-gray-500">
          Payment is recorded by Stripe&rsquo;s <code>invoice.paid</code>{" "}
          webhook. This order moves to Paid on its own; there is no button for
          it, so an invoice can never be marked settled that Stripe has not
          collected.
        </p>
      </section>
    );
  }

  return (
    <section className="bg-white border rounded-lg p-6 mb-6 border-amber-300 bg-amber-50/40">
      <h2 className="text-lg font-semibold">Invoice not sent</h2>
      <p className="mt-1 mb-4 text-sm text-gray-700">
        This customer asked to be invoiced, but the invoice could not be raised
        when the order was placed, so <strong>nobody has been billed</strong>.
        The order is captured and nothing was charged. Sending it here puts{" "}
        {orderNumber} into <strong>Invoiced</strong> and releases the goods.
      </p>

      <div className="grid gap-4 sm:grid-cols-2 mb-4">
        <div>
          <label
            htmlFor="invoice-po"
            className="mb-1 block text-sm font-medium text-gray-800"
          >
            Purchase order number{" "}
            <span className="font-normal text-gray-500">(optional)</span>
          </label>
          <input
            id="invoice-po"
            value={po}
            onChange={(e) => setPo(e.target.value)}
            disabled={sending}
            placeholder="PO-12345"
            className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm disabled:opacity-50"
          />
          <p className="mt-1 text-xs text-gray-500">Printed on the invoice.</p>
        </div>
        <div>
          <label
            htmlFor="invoice-terms"
            className="mb-1 block text-sm font-medium text-gray-800"
          >
            Terms in days{" "}
            <span className="font-normal text-gray-500">(optional)</span>
          </label>
          <input
            id="invoice-terms"
            type="number"
            min={1}
            max={365}
            value={terms}
            onChange={(e) => setTerms(e.target.value)}
            disabled={sending}
            placeholder="30"
            className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm disabled:opacity-50"
          />
          <p className="mt-1 text-xs text-gray-500">Defaults to Net 30.</p>
        </div>
      </div>

      <button
        type="button"
        onClick={send}
        disabled={sending}
        className="rounded-md bg-gray-900 px-4 py-2 text-sm text-white disabled:opacity-40"
      >
        {sending ? "Sending…" : "Send invoice now"}
      </button>

      {error && (
        <p role="alert" className="mt-3 rounded bg-red-50 p-3 text-sm text-red-800">
          {error}
        </p>
      )}
    </section>
  );
}
