"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface Props {
  userId: string;
  userEmail: string;
  invoicingEnabled: boolean;
  paymentTermsDays: number | null;
  billingContactEmail: string | null;
  invoicingApprovedAt: Date | null;
}

/**
 * Granting or revoking an account's standing authority to buy on terms.
 *
 * Calls `/api/admin/users/[id]/invoicing` rather than using a Server Action
 * like the role form above it. The validation for a credit grant — terms
 * bounds, the accounts-payable address, defaulting terms so an approved
 * account can never be enabled with none — lives in that route and is tested
 * there. Reimplementing it in an action would be two authorities on the same
 * decision, which is exactly the drift the shared-module convention exists to
 * prevent.
 */
export function InvoicingForm({
  userId,
  userEmail,
  invoicingEnabled,
  paymentTermsDays,
  billingContactEmail,
  invoicingApprovedAt,
}: Props) {
  const router = useRouter();

  const [enabled, setEnabled] = useState(invoicingEnabled);
  const [terms, setTerms] = useState(
    paymentTermsDays ? String(paymentTermsDays) : "30"
  );
  const [billing, setBilling] = useState(billingContactEmail ?? "");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const response = await fetch(`/api/admin/users/${userId}/invoicing`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invoicingEnabled: enabled,
          paymentTermsDays: terms.trim() ? Number(terms) : null,
          billingContactEmail: billing.trim() || null,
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

      setSaved(true);
      router.refresh();
    } catch {
      setError("Could not reach the server. Nothing was changed.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="bg-white border rounded-lg p-6 mb-8">
      <h2 className="text-lg font-semibold mb-1">Invoicing and credit terms</h2>
      <p className="mb-4 text-sm text-gray-600">
        With this on, {userEmail} can check out on terms without review: the
        order is invoiced automatically and the goods ship, with their file
        downloads unlocked, before any money arrives. It is a credit decision,
        not a convenience setting.
      </p>

      <label className="flex items-start gap-2 mb-4 cursor-pointer">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
          disabled={saving}
          className="mt-1"
        />
        <span className="text-sm text-gray-800">
          Approved to buy on terms
          {invoicingApprovedAt && (
            <span className="block text-xs text-gray-500">
              Last granted{" "}
              {new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(
                new Date(invoicingApprovedAt)
              )}
            </span>
          )}
        </span>
      </label>

      <div className="grid gap-4 sm:grid-cols-2 mb-4">
        <div>
          <label
            htmlFor="terms-days"
            className="block text-sm font-medium text-gray-700 mb-1"
          >
            Payment terms (days)
          </label>
          <input
            id="terms-days"
            type="number"
            min={1}
            max={365}
            value={terms}
            onChange={(e) => setTerms(e.target.value)}
            disabled={saving || !enabled}
            className="w-full border rounded-lg px-3 py-2 disabled:bg-gray-100"
          />
        </div>
        <div>
          <label
            htmlFor="billing-email"
            className="block text-sm font-medium text-gray-700 mb-1"
          >
            Accounts payable email{" "}
            <span className="font-normal text-gray-500">(optional)</span>
          </label>
          <input
            id="billing-email"
            type="email"
            value={billing}
            onChange={(e) => setBilling(e.target.value)}
            disabled={saving}
            placeholder={userEmail}
            className="w-full border rounded-lg px-3 py-2"
          />
          <p className="mt-1 text-xs text-gray-500">
            Invoices go here instead of to the account address.
          </p>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={save}
          disabled={saving}
          className="bg-blue-600 text-white px-4 py-2 rounded-lg hover:bg-blue-700 disabled:bg-gray-400"
        >
          {saving ? "Saving…" : "Save credit terms"}
        </button>
        {saved && <span className="text-sm text-green-700">Saved.</span>}
      </div>

      {error && (
        <p role="alert" className="mt-3 rounded bg-red-50 p-3 text-sm text-red-800">
          {error}
        </p>
      )}
    </div>
  );
}
