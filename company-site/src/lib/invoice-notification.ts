import { formatUsd } from "@/lib/money";
import { escapeHtml, sendEmail } from "@/lib/mailer";

/**
 * Tells the team that an order is waiting to be billed on terms.
 *
 * Never throws and never blocks the customer: by the time this is called the
 * order row already exists, and failing to send mail must not turn a captured
 * order into an error page. Same contract as
 * `src/lib/quote-notification.ts`, including constructing the Resend client
 * inside the function behind a key guard rather than at module scope (L27).
 */

export interface InvoiceRequestedInput {
  orderNumber: string;
  orderId: string;
  customerEmail: string;
  /** Cents. */
  total: number;
  /**
   * True when the account was approved for terms but Stripe refused the
   * invoice. The order is identical either way, but this one needs looking at
   * rather than merely approving.
   */
  failed?: boolean;
}

// formatUsd now lives in @/lib/money, so the invoice alert and the customer's
// confirmation cannot disagree about how a price is written.

export async function notifyInvoiceRequested(
  input: InvoiceRequestedInput
): Promise<{ notified: boolean }> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn(
      `[order ${input.orderNumber}] RESEND_API_KEY unset; invoice request not notified.`
    );
    return { notified: false };
  }

  const adminEmail = process.env.ADMIN_EMAIL;
  if (!adminEmail) {
    console.warn(
      `[order ${input.orderNumber}] ADMIN_EMAIL unset; invoice request not notified.`
    );
    return { notified: false };
  }

  const subject = input.failed
    ? `Invoice FAILED to send — order ${input.orderNumber}`
    : `Invoice requested — order ${input.orderNumber}`;

  const lead = input.failed
    ? "This account is approved for terms, but Stripe refused the invoice. The order is held at INVOICE_REQUESTED and can be retried from the admin order page."
    : "This customer asked to be invoiced and the account is not approved for terms. Approving the order sends the invoice, and you can grant the account terms so future orders bill automatically.";

  const body = [
    lead,
    "",
    `Order:    ${input.orderNumber}`,
    `Customer: ${input.customerEmail}`,
    `Total:    ${formatUsd(input.total)}`,
    "",
    `Admin:    /admin/orders/${input.orderId}`,
  ].join("\n");

  try {
    // The customer address is the one caller-supplied value here, and it is
    // escaped into the HTML part. sendEmail reports a rejected send rather
    // than letting it pass as notified (AUDIT H64).
    const result = await sendEmail({
      to: adminEmail,
      subject,
      text: body,
      html: `<pre style="font-family:ui-monospace,Menlo,monospace;font-size:13px;white-space:pre-wrap">${escapeHtml(body)}</pre>`,
      context: `order ${input.orderNumber}`,
    });
    return { notified: result.sent };
  } catch (error) {
    console.error(
      `[order ${input.orderNumber}] failed to notify the team of an invoice request:`,
      error
    );
    return { notified: false };
  }
}
