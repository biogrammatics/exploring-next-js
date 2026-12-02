import { Resend } from "resend";

/**
 * Outbound email: one client, one from-address, one escaping function, and
 * one place that notices when a send fails.
 *
 * ## Why this exists
 *
 * Two defects shared a cause, which was that every sender had its own copy of
 * the plumbing:
 *
 * 1. **Unescaped customer text (AUDIT H64).** The order confirmation
 *    interpolated the shipping name, address and PO number straight into HTML.
 *    A name of `<a href="https://evil.test">Pay your balance here</a>` arrived
 *    as a working link in a DKIM-signed message from our own domain. One of
 *    four senders escaped; the other three did not.
 *
 * 2. **Failures that looked like successes.** The Resend SDK returns
 *    `{ data, error }` and does NOT throw on a non-2xx response or a network
 *    error. Every `catch` around a send was therefore dead code for the cases
 *    that actually happen — a 429, an unverified domain, a rejected
 *    recipient — and each of those returned `sent: true` with nothing logged.
 *
 * Both are fixed by going through `sendEmail`, which inspects the returned
 * error and reports it, and by building bodies with `escapeHtml` at every
 * point user-controlled text enters markup.
 *
 * ## What this does not do
 *
 * Delivery is still at-most-once. There is no retry and no outbox: if the
 * process dies between committing a transaction and sending, that message is
 * lost, and a webhook replay will not resend it because the event ledger
 * already records the event as handled. Making delivery durable is a larger
 * change than this module.
 */

const FALLBACK_FROM = "BioGrammatics <noreply@links.biogrammatics.com>";

/**
 * Escape text for interpolation into an HTML email body.
 *
 * Covers the five characters that can break out of either element content or
 * a double- or single-quoted attribute value. Apply it at every point
 * customer-controlled text meets markup — a name, an address line, a PO
 * number, a protein name, an error message derived from submitted input.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Escape a value that may be absent, yielding "" rather than "null". */
export function escapeOptional(value: string | null | undefined): string {
  return value ? escapeHtml(value) : "";
}

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  /**
   * Prefixed to any log line, so a failure can be traced to the order, job or
   * quote it belongs to. For example `order BG-1042`.
   */
  context?: string;
}

export interface SendEmailResult {
  sent: boolean;
  /** Set when the send did not happen, for callers that surface it. */
  error?: string;
}

let client: Resend | null = null;

function resend(apiKey: string): Resend {
  if (!client) client = new Resend(apiKey);
  return client;
}

export function fromAddress(): string {
  return process.env.EMAIL_FROM || FALLBACK_FROM;
}

/**
 * Send one message. Never throws: callers are notification paths where a mail
 * failure must not roll back the work that earned the notification.
 *
 * Unlike the hand-rolled senders this replaces, a failure is actually
 * detected. The SDK reports API and network failures through its return
 * value, so the returned error is checked rather than relying on a `catch`
 * that only fires for programming mistakes.
 */
export async function sendEmail(
  input: SendEmailInput
): Promise<SendEmailResult> {
  const prefix = input.context ? `[${input.context}] ` : "";

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    const error = "RESEND_API_KEY unset; no mail sent";
    console.warn(`${prefix}${error}`);
    return { sent: false, error };
  }

  try {
    const result = await resend(apiKey).emails.send({
      from: fromAddress(),
      to: input.to,
      subject: input.subject,
      html: input.html,
      text: input.text,
      ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    });

    // The SDK signals API failures here, not by throwing.
    if (result.error) {
      const error =
        result.error.message || String(result.error) || "unknown Resend error";
      console.error(`${prefix}email to ${input.to} was not sent: ${error}`);
      return { sent: false, error };
    }

    return { sent: true };
  } catch (err) {
    // Reached only for something the SDK could not handle at all.
    const error = err instanceof Error ? err.message : String(err);
    console.error(`${prefix}email to ${input.to} threw: ${error}`);
    return { sent: false, error };
  }
}

/** Test hook: drop the memoised client so a new key takes effect. */
export function resetMailer(): void {
  client = null;
}
