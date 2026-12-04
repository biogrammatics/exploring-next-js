import { NextResponse } from "next/server";

/**
 * Size-capped reading of a request body.
 *
 * Every route handler in this app used to open with `await request.json()`,
 * which buffers the entire body into memory before a single line of our code
 * runs. Route handlers have no equivalent of the Server Action
 * `bodySizeLimit`, and `next.config.ts` sets none, so every cap in the
 * application — the 2,500 aa protein length, the 200-character name, the
 * exclusion-pattern count — was enforced only after an arbitrarily large
 * payload was already resident. One POST of a few hundred megabytes to an
 * unauthenticated endpoint was enough to exhaust a single Render instance
 * (AUDIT M73, first noted for the codon route as M54).
 *
 * Two gates, in cost order:
 *
 *   1. `Content-Length`, when the sender declares one. Rejected without
 *      reading a byte.
 *   2. The stream itself, counted as it arrives and abandoned the moment it
 *      passes the cap. This is the gate that matters: `Content-Length` is
 *      absent under chunked transfer encoding and is in any case a claim by
 *      the sender, so it can only ever be an optimisation, never the check.
 *
 * The reader is cancelled on every exit path. Walking away from a half-read
 * body without cancelling leaves the sender streaming into a reader nobody is
 * draining, which is the same resource exhaustion by a slower route.
 *
 * Callers follow the house guard shape, as with `requireAdmin` and
 * `rateLimitResponse`:
 *
 *   const body = await readJsonBody(request, BODY_LIMITS.sequence);
 *   if (body.response) return body.response;
 *   // body.value is the parsed JSON
 */

/**
 * Caps per kind of endpoint, in bytes.
 *
 * Each is generous against the largest legitimate payload for that shape —
 * these are a ceiling on abuse, not a validation rule. The real limits
 * (sequence length, pattern count, field lengths) stay where they are and
 * still produce their own specific errors.
 */
export const BODY_LIMITS = {
  /** An address, an id, a flag or two. */
  small: 8 * 1024,
  /**
   * Intake carrying a protein sequence. The sequence itself is capped at
   * `MAX_PROTEIN_LENGTH * 1.5` ≈ 3.7 KB of raw characters; the rest is the
   * wizard's design object and up to `MAX_EXCLUSION_PATTERNS` motifs.
   */
  sequence: 64 * 1024,
  /** A cart, a shipping address, a billing contact, a PO number. */
  checkout: 64 * 1024,
  /** The traffic beacon: one path and one referrer host. */
  beacon: 4 * 1024,
  /**
   * A Stripe event. Stripe's own limit on the webhook payloads it sends is
   * well under this; the cap exists because the endpoint is public and the
   * signature is only checked after the body has been read.
   */
  webhook: 512 * 1024,
  /** A profile: name, phone, one address. */
  profile: 32 * 1024,
} as const;

type BodyOk<T> = { value: T; response?: undefined };
type BodyFail = { value?: undefined; response: NextResponse };
export type BodyResult<T> = BodyOk<T> | BodyFail;

function tooLarge(limitBytes: number): NextResponse {
  return NextResponse.json(
    {
      error: `Request body too large. The limit is ${Math.floor(limitBytes / 1024)} KB.`,
    },
    { status: 413 }
  );
}

function invalidJson(): NextResponse {
  return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
}

/**
 * Read the body as text, refusing anything over `limitBytes`.
 *
 * Returns the empty string for a request with no body at all, which is what
 * `request.text()` does and what a GET-shaped call to a POST handler produces.
 */
export async function readBodyText(
  request: Request,
  limitBytes: number
): Promise<BodyResult<string>> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > limitBytes) {
      return { response: tooLarge(limitBytes) };
    }
  }

  const stream = request.body;
  if (!stream) return { value: "" };

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      // Checked before the chunk is kept, so at most one chunk past the cap
      // is ever held.
      if (total > limitBytes) return { response: tooLarge(limitBytes) };
      chunks.push(value);
    }
  } catch {
    // A truncated or reset upload is the client's problem, not a 500.
    return { response: invalidJson() };
  } finally {
    // No-op once the stream has closed on its own; on the overflow path it is
    // what stops the sender.
    await reader.cancel().catch(() => {});
  }

  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { value: new TextDecoder("utf-8").decode(joined) };
}

/**
 * Read and parse a JSON body, refusing anything over `limitBytes`.
 *
 * `T` is what the caller expects, not what arrived: nothing here validates
 * shape. Every caller still has to check the fields it uses, exactly as it
 * did when it called `request.json()`.
 */
export async function readJsonBody<T = unknown>(
  request: Request,
  limitBytes: number
): Promise<BodyResult<T>> {
  const text = await readBodyText(request, limitBytes);
  if (text.response) return { response: text.response };

  try {
    return { value: JSON.parse(text.value) as T };
  } catch {
    return { response: invalidJson() };
  }
}
