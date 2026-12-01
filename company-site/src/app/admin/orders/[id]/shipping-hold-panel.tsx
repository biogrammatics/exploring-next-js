"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { OrderStatus } from "@/generated/prisma/client";

interface Props {
  orderId: string;
  orderNumber: string;
  status: OrderStatus;
  /** Cents, as charged so far — shipping excluded, since it was never priced. */
  total: number;
}

/**
 * Resolving an order the carrier could not price at checkout.
 *
 * This order cannot be despatched until a shipping service and cost are
 * recorded — the server refuses the transition, so hiding this panel would
 * simply leave an admin stuck rather than let anything slip through.
 */
export function ShippingHoldPanel({ orderId, orderNumber, status, total }: Props) {
  const router = useRouter();

  const [method, setMethod] = useState("");
  const [dollars, setDollars] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Already paid or invoiced means the money for carriage has to be collected
  // separately; recording it here only makes the order shippable and correct.
  const alreadyBilled = status !== "PENDING" && status !== "INVOICE_REQUESTED";

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const parsed = Number(dollars);
      if (!Number.isFinite(parsed) || parsed < 0) {
        setError("Enter the shipping cost in dollars, for example 24.50.");
        return;
      }

      const response = await fetch(`/api/admin/orders/${orderId}/shipping`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shippingMethod: method.trim(),
          shippingCost: Math.round(parsed * 100),
        }),
      });

      if (!response.ok) {
        let message = `Could not save (${response.status})`;
        try {
          const body = (await response.json()) as { error?: unknown };
          if (typeof body.error === "string" && body.error) message = body.error;
        } catch {
          // non-JSON body
        }
        setError(message);
        return;
      }
      router.refresh();
    } catch {
      setError("Could not reach the server. Nothing was changed.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="mb-6 rounded-lg border border-red-300 bg-red-50/60 p-6">
      <h2 className="text-lg font-semibold text-gray-900">
        Held — shipping was never priced
      </h2>
      <p className="mt-1 text-sm text-gray-800">
        The carrier was unreachable when {orderNumber} was placed, so the order
        was taken without pricing carriage and <strong>nothing was charged
        for shipping</strong>. This order cannot be marked Shipped until a
        service and cost are recorded.
      </p>

      {alreadyBilled && (
        <p className="mt-3 rounded bg-white/70 p-3 text-sm text-gray-800">
          This order has already been {status === "INVOICED" ? "invoiced" : "paid"} for{" "}
          {new Intl.NumberFormat("en-US", {
            style: "currency",
            currency: "USD",
          }).format(total / 100)}
          . Recording the shipping here corrects the order and releases it for
          despatch, but <strong>it does not collect the money</strong> — bill it
          separately, or enter 0 if you are absorbing it.
        </p>
      )}

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <div>
          <label
            htmlFor="hold-method"
            className="mb-1 block text-sm font-medium text-gray-800"
          >
            Shipping service arranged
          </label>
          <input
            id="hold-method"
            value={method}
            onChange={(e) => setMethod(e.target.value)}
            disabled={saving}
            placeholder="FedEx Priority Overnight"
            className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm disabled:opacity-50"
          />
        </div>
        <div>
          <label
            htmlFor="hold-cost"
            className="mb-1 block text-sm font-medium text-gray-800"
          >
            Shipping cost (USD)
          </label>
          <input
            id="hold-cost"
            type="number"
            min={0}
            step="0.01"
            value={dollars}
            onChange={(e) => setDollars(e.target.value)}
            disabled={saving}
            placeholder="24.50"
            className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm disabled:opacity-50"
          />
          <p className="mt-1 text-xs text-gray-600">
            Enter 0 to waive it. That is a decision; leaving it unresolved is not.
          </p>
        </div>
      </div>

      <button
        type="button"
        onClick={save}
        disabled={saving || !method.trim() || dollars === ""}
        className="mt-4 rounded-md bg-gray-900 px-4 py-2 text-sm text-white disabled:opacity-40"
      >
        {saving ? "Saving…" : "Record shipping and release"}
      </button>

      {error && (
        <p role="alert" className="mt-3 rounded bg-red-100 p-3 text-sm text-red-900">
          {error}
        </p>
      )}
    </section>
  );
}
