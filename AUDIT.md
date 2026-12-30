# BioGrammatics Company Site — Code Audit

**Target:** `company-site/` (the codebase behind https://beta.biogrammatics.com)
**Date:** 2026-12-01 (third pass). Previously 2026-09-12, amended 2026-09-13 after the independent Codex Astra review (`CODEX_ASTRA.md`); supersedes the 2026-06-02 audit, preserved in git at `b17b01c`.
**Stack:** Next.js 16 (App Router) · React 19 · TypeScript (strict) · Prisma 7 / PostgreSQL · NextAuth v5 · Stripe · AWS S3 · Twist / Twilio / ShipStation · background codon-optimization worker (~28k LOC incl. scripts)

**Method:** Whole-codebase review, not a diff review. Eight independent finder passes (three line-by-line correctness sweeps split by subsystem — auth/admin, commerce, codon pipeline — plus an authorization-invariant audit, a cross-file producer/consumer trace, and reuse, efficiency and root-cause passes). Every candidate that survived deduplication was independently re-verified against the source before being reported; 13 of 14 verified as confirmed, one as plausible, none refuted. The ten highest-severity findings were then fixed the same day in six themed commits (`e76d61d..9420262`) and this document records the resulting state.

**Baseline at 2026-12-01 (`710a4a1`):** `tsc --noEmit` clean · **559 tests in 37 files** passing (`vitest`, 0.66 s) · eslint 3 errors, all pre-existing in untouched files (`benchmark-optimizers.ts` ×2, `cart-context.tsx` ×1) · 53 pages + 38 API routes (`npm run routes`) · 47 Prisma models · Next 16.3.5 in the lockfile against 16.4.6 latest · working tree clean on `main`.

*(September baseline, for comparison: 196 tests in 19 files.)*

Findings keep the stable-ID convention from the June audit (`C#` critical, `H#` high, `M#` medium, `L#` low). IDs 1–29 are the June findings, 30–46 the September pass, 47–60 the Codex Astra review and the November work, and **61–80 the December 2026 review**. Note one historical collision: `L44` and `M44` are different findings. Cite IDs in commit messages.

---

## Executive summary

Two remediation rounds have landed since June. In July (`e9c1543`, `877515b`, `8fe8fe2`, `2c06c05`, `cbb80a6`) the payment-integrity criticals were closed: all product types are persisted on the order, shipping is recomputed server-side, the Stripe webhook is payment-aware and idempotent, and a test harness was introduced. On 2026-09-12 this review closed the access-control cluster and a second layer of correctness bugs: admin Server Actions are guarded, team logins no longer inherit the owner's role, product visibility is enforced by one predicate, shipping can no longer be omitted *in code*, the codon endpoint is bounded and its worker claims jobs atomically, and admin order views show what was actually bought.

**Amendment, 2026-12-01.** The December review changed the shape of this list. The commerce path added since September — Stripe invoicing, California sales tax, order confirmation email, a shipping hold, the traffic log, cookie consent and the request wizard — is substantial and mostly well built, but three production secrets were never set (**C61**), so *no order has ever reached PAID on its own and every order ever created carries $0 shipping*. Several items below are therefore marked fixed on code that has never executed against a live carrier or webhook. Re-verify them after C61 is closed.

**The site is not launch-ready.** The blockers, in the order they should be taken:

- **C61 — the three unset secrets.** 🟡 Set in the dashboard 2026-12-01 and now declared in `render.yaml`. Closes on a live order reaching PAID with a real shipping line; Stripe is still in test mode.
- ~~**C62 — sales tax is not collected when the buyer spells out the state.**~~ ✅ Fixed 2026-12-01 by making the address a validated value rather than four unchecked strings; see C62.
- ~~**H63 / H64 — anonymous unthrottled checkout that raises real invoices, and unescaped user text in outbound email.**~~ ✅ Fixed 2026-12-01. Terms now require a signed-in account, checkout is rate-limited per IP and per address, and all seven senders escape through one mailer that also notices a rejected send.
- ~~**H65 — an invoiced order that ships before payment never records the payment.**~~ ✅ Fixed 2026-12-01. `paidAt` and `writtenOffAt` separate money from fulfilment.
- ~~**H66 / H67 — unauthenticated writes grow the orders database without bound, and every per-IP limit is bypassable with one header.**~~ ✅ Fixed 2026-12-01. All three traffic tables are pruned, scanner paths collapse to one key, rows are clamped before insert, and the rate-limit key comes from our own edge.

The older blockers below stand, with the noted corrections:

0. **C47 — framework and runtime currency.** Resolved 2026-09-13: Next.js moved from 16.1.6 to 16.3.5 (July release: Server Action CPU DoS CVE-2026-64641 and Server Function endpoint disclosure CVE-2026-64643; August release: AVIF image-optimizer RCE GHSA-2xp9-vwfh-vxw4), and both Render services moved from end-of-life Node 20 to Node 24. Keep this current; see the Astra section for the recurring rule.
1. **C4 — migrations.** Production schema is still synced by `prisma db push`, now from the web service's pre-deploy command (Render build containers cannot reach the database's internal hostname). `--accept-data-loss` is gone, so a destructive change fails the new instance and the previous release keeps serving, but the migrations directory is frozen at January and `prisma migrate deploy` has not been adopted. Needs production database access to baseline.
2. **H9 / H37 — rate limiting.** A limiter now guards seven routes, but **H67 shows the per-IP key is client-controlled**, so the recorded "interim limits" mitigation does not hold; `/api/checkout` has no limiter at all (H63). `check-email` still returns four distinguishable shapes.
3. **H39 — environment provisioning** (H10 closed 2026-12-01). `render.yaml` now declares the environment the web service reads. Amended 2026-11-30: a full inventory found `SITE_INDEXABLE` and `SITE_URL` undeclared, which made going public a dashboard toggle invisible to the repo; both flip on the `launch-plans` branch alongside a corrected `NEXTAUTH_URL`. Amended 2026-12-01: `NEXT_PUBLIC_BASE_URL` was deleted rather than declared — Next inlines `NEXT_PUBLIC_` values at build time in server code as well as client, so it could not have been flipped at launch without a rebuild; checkout now uses `absoluteUrl()`. Still open: a fail-fast `lib/env.ts` (L27), and `sync: false` entries have no value during the first build after a sync.
4. **Public-site honesty (Codex 11, 12, 17).** Partly closed in November: `/path-to-protein` exists, Services points at `/pichia-protein-expression-services`, the Subscriptions link was removed, and the legal dates now come from `LEGAL_DOCUMENT_DATE`. Still open: `/services` is linked from two dashboard pages and 404s, the strain "Add to Cart" is still an inert placeholder, `/privacy` is still boilerplate, and the cookie registry's contents are wrong (**M71**).
5. **H38 — the worker has no per-job deadline.** Still true, but **H69 corrects the diagnosis**: the optimizer measures 376 ms at the 2,500 aa maximum and is already bounded by intake. The unbounded wait is Twist's untimed `fetch`, which needs `AbortSignal.timeout()`, not a worker thread.

### Architecture note: authorization is centralized in helpers, not middleware

**Amended 2026-12-01:** `src/proxy.ts` now exists, but only to log traffic — it is a plain function that never wraps NextAuth's handler, so the `authorized` callback in `auth.config.ts` is still dead code and must stay that way (see CLAUDE.md). The remediation chose a different mechanism: `src/lib/auth-guards.ts` is the single definition of "who is an admin", and grep re-confirmed on 2026-12-01 that it is called by all 12 admin Server Actions, all 22 admin page/layout files, and 25 of 27 admin and Twist API handlers — the two exceptions being the deliberately public file routes, which gate on `isVectorPublic`. **The one gap is `/api/account/profile`, which uses bare `auth()` (M74).** This is robust as long as new routes follow the convention (see `CLAUDE.md`). A `proxy.ts` matcher on `/admin` and `/api/admin` would add defense in depth at low cost and is still recommended.

### Deploy configuration note (2026-09-12)

Editing `render.yaml` for C4 triggered the first Blueprint sync since February and exposed that the file and the dashboard had diverged: the worker used the retired `starter` plan name, the database had been upgraded to Basic-256mb, the web service had been upgraded to the $7 instance, and `DATABASE_URL` had been pointed at the external hostname so the build could run `db push`. The sync failed on the database downgrade, then briefly downgraded the web service to free, then restored the Blueprint-supplied internal `DATABASE_URL`, which the build container cannot reach. All of this is now reconciled (`ccd5289`, `793e4da`, `ff40ea7`, `814442a`): plans are declared as they actually are, and the schema sync runs as a `preDeployCommand` inside the private network. **Rule going forward:** change plans and env vars in `render.yaml`, not in the dashboard; a sync overwrites the dashboard.

### Severity legend

| Tier | Meaning |
|------|---------|
| 🔴 Critical | Revenue loss, data loss, payment integrity, or trivial unauth abuse. |
| 🟠 High | Broken access control or production breakage. |
| 🟡 Medium | Correctness / robustness / operational risk. |
| 🟢 Low | Hygiene, cleanup, hardening. |

---

## Status of the June 2026 findings

| ID | Finding | Status | Resolved in / notes |
|----|---------|--------|---------------------|
| C1 | Strain & product purchases charged but not recorded | ✅ Fixed | `e9c1543` — all three item types persisted; totals asserted |
| C2 | Shipping price trusted from client | ✅ Fixed | `e9c1543` recomputed from ShipStation; `4ffb044` closed the remaining hole where *omitting* the rate yielded $0 shipping |
| C3 | Webhook not payment-aware / not idempotent | ✅ Fixed | `877515b` — `payment_status` check, `ProcessedWebhookEvent`, transaction, refund/dispute/async-failure handlers |
| C4 | `db push --accept-data-loss` on deploy | 🟡 Partial | `9420262` — `npm run build` no longer runs `db push`; flag removed. Follow-up moved `db push` to a Render `preDeployCommand` because the build container cannot reach the internal DB hostname. **Baseline + `migrate deploy` still open** |
| C5 | Codon endpoint unbounded / ReDoS | ✅ Fixed (except throttling) | `273d351` — hard 10,000 aa cap, IUPAC-plus-bounded-quantifier pattern grammar, email required for guests, uuid ids. Rate limiting tracked as H37 |
| H6 | Team login inherits owner identity and role | ✅ Fixed | `78b289e` — Session flagged, role forced to USER, identity-changing routes reject team sessions, primary user resolved first |
| H7 | Any user can download non-public vector files | ✅ Fixed | `8fe8fe2`; `4ffb044` added the `isPublic` half of the predicate |
| H8 | Any user can list lot QC files | ✅ Fixed | `8fe8fe2`, tests in `cbb80a6` |
| H9 | No rate limiting; user enumeration | ❌ Open | See H37 |
| H10 | `NEXT_PUBLIC_BASE_URL` missing from `render.yaml` | ✅ Fixed | Variable deleted, not declared: checkout now builds Stripe's return URLs from `absoluteUrl()` |
| H11 | SUPER_ADMIN locked out of order/user detail | ✅ Fixed | `e0736d3` / `4ffb044` via `requireAdmin()` |
| H12 | Order status unvalidated, no transitions | ✅ Fixed | `4ffb044` — Zod enum + `ADMIN_ORDER_TRANSITIONS`; form checks `response.ok` |
| H13 | Webhook ↔ createUser race | ✅ Fixed | `877515b` upsert-in-transaction; `78b289e` made both sides agree on email case |
| H14 | No quantity validation | ✅ Fixed | `e9c1543` — positive integer ≤ 1000 |
| H15 | Uploads: no size limit, no content check; unbounded thumbnail | ❌ Open | `file.size` is stored, never checked; thumbnail still base64 in DB |
| M16 | Dangling PENDING order on Stripe failure | ❌ Open | Order still created before the Stripe call; catch does not clean up |
| M17 | No tax | 🟡 Partial | **Stale as written; corrected 2026-12-01.** Tax *is* computed — `sales-tax.ts`, `checkout/route.ts:361-380`, `invoicing.ts:413` — for California only, at the seller's rate, on both paths. Two live defects: **C62** (state matched as a two-letter code only) and the display/charge rounding split noted there. The roadmap's "M17 — Stripe Tax" contradicts `sales-tax.ts`, which explains why Stripe Tax was deliberately not used. |
| M18 | Webhook ignores refunds/disputes | ✅ Fixed | `877515b` |
| M19 | State-changing GETs (accept-invite, verify-email-change) | ❌ Open | Both still mutate on GET |
| M20 | Misleading comment in verify-email-change | ✅ Fixed | `78b289e` — route now actually checks team emails |
| M21 | `notificationEmail` / `proteinName` unvalidated | ✅ Fixed | `273d351` |
| M22 | Worker claim not atomic; no stale sweep | ✅ Fixed | `273d351` — `updateMany` guarded on PENDING; 30-min stale requeue; graceful SIGTERM |
| M23 | Free-tier hosting for a transactional store | 🟡 Partial | Postgres is Basic-256mb (no point-in-time recovery); web service and worker are on 0.5c-512mb. Note: a Blueprint sync applies the plans in `render.yaml`, so they must be kept in step with dashboard changes |
| M24 | No tests; no error/not-found/loading boundaries; no robots/sitemap | 🟡 Partial | **559 tests in 37 files** as of 2026-12-01. `robots.ts` and `sitemap.ts` now exist with tests (`463bdc4`). Still absent: `error.tsx`, `not-found.tsx`, `loading.tsx`, and any CI workflow. Coverage gaps: 22 of 38 API routes untested, `lib/path-to-protein.ts` (685 lines) untested, and the worker excluded from the run entirely (**L78**) |
| L25 | `Math.random()` for ambiguous residues | ❌ Open | `codon-optimization.ts:268-270` |
| L26 | Unsanitized filename in `Content-Disposition` | ❌ Open | `s3.ts:38` |
| L27 | `process.env.X!` assertions, no fail-fast `env.ts` | 🟡 Partial | `stripe.ts` fixed: the client is now built on first property access behind a Proxy, so importing it asserts nothing and route tests can import their own handler. **`s3.ts` still asserts `AWS_ACCESS_KEY_ID!` / `AWS_SECRET_ACCESS_KEY!` at module scope**, and there is still no fail-fast `lib/env.ts` |
| L28 | `.env.example` missing `AWS_*`, `SHIPSTATION_API_KEY` | ❌ Open | Also still documents `AUTH_URL` while code reads `NEXTAUTH_URL` |
| L29 | Dead/duplicate code (otp.ts, legacy models, scripts) | ❌ Open | See L44 and **L80** for the current inventory; counts re-measured 2026-12-01 and unchanged or worse |

---

## New findings in this review

### Resolved on 2026-09-12

| ID | Finding | Commit |
|----|---------|--------|
| 🔴 **C30** | **Admin Server Actions had no auth check.** Twelve inline `"use server"` actions (create/update/delete vector, strain, lot; delete vector-file and lot-file) relied on the admin layout's redirect, which does not run before an action executes. Action IDs ship in public chunks; `createVector`/`createStrain` were callable with the ID alone and `deleteFile` took its target from form data. Every action now calls `assertAdminAction()` first; deletes are scoped to their parent; all admin pages call `requireAdminPage()` themselves. | `e0736d3` |
| 🟠 **H31** | **Admin order list/detail and both admin order APIs loaded only the legacy `items` relation**, so every vector or strain order rendered as "0 items" with an empty table under a non-zero total. Shared `orderLineInclude` / `flattenOrderLines` now used everywhere. | `4ffb044` |
| 🟠 **H32** | **Terminal `*` passed API validation but failed the worker's whitelist**, so every UniProt/FASTA-style paste produced a FAILED job. One trailing stop is stripped; internal stops are rejected with a position. | `273d351` |
| 🟠 **H33** | **Checkout and webhook stored raw mixed-case emails while auth routes lowercased**, creating a second User the customer could never log into with their paid order attached to the first. `normalizeEmail` is now used on every identity path; re-link queries match case-insensitively. | `78b289e` |
| 🟡 **M34** | **Re-inviting a revoked team email always 500'd** on `@@unique([email,userId])` because DELETE soft-revokes and POST only looked for ACTIVE/PENDING rows. Revoked rows are reactivated. | `78b289e` |
| 🟡 **M35** | **`/auth/error` read `searchParams` synchronously** (a Promise in Next 16), so every error showed the generic message; `InvalidToken`/`TokenExpired`/`EmailAlreadyInUse` had no copy at all. | `78b289e` |
| 🟡 **M36** | **Four different visibility predicates.** Vectors ignored `isPublic` (which no admin form wrote), the strain detail ignored `isAvailable`, the strain checkout branch checked neither. One `visibility.ts` module now serves catalog, detail, file and checkout paths; `Vector.isPublic` is editable. | `4ffb044`, `e0736d3` |

### Open

#### 🟠 H37 — No rate limiting on auth, email or job-submission endpoints (supersedes H9)

> **Amended 2026-12-01, twice.** The limiter's per-IP key was attacker-controlled and `/api/checkout` had no limiter at all. Both are now fixed (**H67**, **H63**), so the mitigation below does hold against a single client. What remains open is that the store is in-memory and per-process, so it does not survive a restart or bind more than one instance, and `check-email` still returns four distinguishable shapes.
`send-magic-link`, `check-email`, `account/team` POST, `change-email` and `codon-optimization` POST are unthrottled. `check-email` still returns four distinguishable shapes (primary / team / pending-invite / none), so a customer list can be classified in one pass. Inputs are now validated, but unlimited outbound Resend mail to third parties remains possible.
**Fix:** per-IP and per-identifier limits (e.g. 5 sends / 15 min) via Upstash Ratelimit or Arcjet in a small `lib/rate-limit.ts`; make `check-email` return a uniform response.

#### 🟠 H38 — Worker has no per-job wall-clock deadline

> **Diagnosis corrected 2026-12-01 — see H69.** The optimizer is not the slow part: 376 ms for DP and 479 ms for the beam fallback at the 2,500 aa intake maximum, measured with the real score table. The unbounded wait is `scoreTwist`, whose eight `fetch` calls carry no `AbortSignal`. The fix below (`worker_threads` + `terminate()`) would not touch it.
`optimizeCodon` is synchronous CPU work called inline in the poll loop (`worker/codon-worker.ts`). Input caps bound the worst case, but a 10,000 aa job with 50 patterns still holds the single worker for its full duration and no `Promise.race` can interrupt synchronous code.
**Fix:** run the optimizer in a `worker_threads` Worker with `terminate()` on a deadline (e.g. 10 min); mark the job FAILED with a "timed out" reason.

#### 🟠 H39 — `render.yaml` does not declare the environment the code reads (supersedes H10)
Missing from the web service: `NEXT_PUBLIC_BASE_URL` (checkout `success_url`), `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`/`AWS_S3_BUCKET`/`AWS_REGION`, `SHIPSTATION_API_KEY`, `TWIST_*`, `TWILIO_*`. Missing from the worker service: `TWIST_AUTH_TOKEN`/`TWIST_END_USER_TOKEN`, so `getHeaders()` throws inside `scoreTwist` and every job silently records `twistScore: null`. `STRIPE_PUBLISHABLE_KEY` is declared but nothing reads it.

Amended 2026-11-30, after an inventory of every `process.env` read in `src/`, `worker/` and `prisma/` against the file. The original list was drawn from integration credentials and missed the variables that decide what the site *is*:

- **`SITE_INDEXABLE` and `SITE_URL`** were undeclared, and they are the two most consequential settings on the deployment. Absent, or anything but the exact string `"true"`, `SITE_INDEXABLE` serves `Disallow: /`, `noindex, nofollow` and an empty sitemap; `siteUrl()` falls back to the beta hostname, so canonical tags, Open Graph and every sitemap entry name a host that is meant to disappear at launch. Launch therefore came down to a dashboard toggle no reader of the repo could see. Both are now declared on the `launch-plans` branch together with `NEXTAUTH_URL` — which was *declared with the wrong value* (`beta`), the only one of the three already wrong rather than merely absent, on the web service and the worker alike.
- **`NEXT_PUBLIC_GA_MEASUREMENT_ID`** is undeclared and deliberately unset: setting it is what makes the analytics consent category `configured()` and causes the banner to appear at all (see `lib/consent.ts`). It is a decision, not an omission, and belongs in the file as a commented-out entry so that is legible.
- **`NEXT_PUBLIC_CONSENT_PREVIEW`** must never be set on a Render service. It forces the banner without a real property, for local work only.

One distinction the blanket `sync: false` fix misses: `NEXT_PUBLIC_*` values are inlined at build time, so changing one needs a rebuild, not a restart, and a `sync: false` entry has no value during the first build after a sync. The `SITE_*` pair is the opposite — `lib/site.ts` reads `process.env` lazily on purpose, so those take effect on restart. A fail-fast `lib/env.ts` has to respect both.

Amended 2026-12-01, correcting the paragraph above. It said "inlined into the client bundle", which reads as a limit on the blast radius and is wrong: the inlining reaches **server** code too. `api/checkout/route.ts` is a server route handler, and after `npm run build` its compiled chunk in `.next/server` contains

```
success_url:"<origin>/checkout/success?session_id={CHECKOUT_SESSION_ID}"
```

as a string literal, with no `process.env` lookup left to re-read. So `NEXT_PUBLIC_BASE_URL` could not be flipped at launch at all — the Blueprint sync would move the variable, restart the service, and Stripe would go on returning customers to the beta host, on the checkout path, which is the one place least likely to be noticed from a smoke test of the home page.

Fixed by deleting the variable rather than declaring it (closes H10): checkout builds both URLs from `absoluteUrl()`, so the origin is read per request from `SITE_URL` like canonical tags, Open Graph, robots and the sitemap. The launch flip is now `SITE_URL`, `SITE_INDEXABLE` and `NEXTAUTH_URL` (web + worker), all effective on restart, none needing a rebuild. `.env.example` gained `SITE_URL`, since an unset value falls back to the beta hostname and would otherwise send a *local* checkout to the live beta host.

The general lesson, which is the same one C47–M56 taught: the local code path read `process.env` correctly the whole time. Only the build output showed the bug. Tests cannot see it either — Vitest does no inlining, so the route's tests pass against both versions.

**Fix:** declare each as `sync: false` in `render.yaml`; add a fail-fast `lib/env.ts` (also closes L27).

#### 🟡 M40 — Exclusion patterns are comma-joined in storage, so `{m,n}` quantifiers are unsupported

> **Amended 2026-12-01.** Two consequences worse than "`{m,n}` unsupported": any legacy row written under the column's documented meaning holds enzyme *names* (`"PmeI,SwaI,BsaI"`), which compile to valid regexes that can never match ACGT — so the job completes, emails the customer, and silently applies no constraint. The schema comment still documents that dead meaning. `vectorName` and `goldenGateExclusion` are returned by the `[id]` route but written by nothing.
The pattern grammar introduced in `273d351` rejects commas with a clear message rather than silently splitting (the pre-fix behaviour), but the project's own `exclusions.txt` uses `TAAC[ACGT]{1,19}[TC]AG`-style patterns that users cannot enter.
**Fix:** store `excludedEnzymeNames` as a JSON array (or newline-delimited) and split accordingly in the worker.

#### 🟡 M41 — `SECURITY_README.md` describes an encryption feature that does not exist
It names `src/lib/encryption.ts`, `POST /api/account/enable-encryption`, `isEncrypted`/`encryptionIV` columns and guarantees ("company cannot decrypt user data") with no implementation. Sequences are plaintext and readable by any admin.
**Fix:** delete the document or retitle it as a design proposal with an explicit "not implemented" banner.

#### 🟡 M42 — Debug tooling ships in the production admin navigation
`/admin/twist-test` (633 lines), `/admin/twilio-test`, and `api/twist/{test,config,probe,resource,vectors,constructs,constructs/describe}` are development probes; `api/twist/resource` is an admin-authenticated generic GET proxy against Twist with production credentials. `lib/twist.ts` defaults `env` to `"staging"` and the production worker relies on that default.
**Fix:** gate under `NODE_ENV !== "production"` or an `/admin/dev` group; make `env` a required argument in `lib/twist.ts`.

#### 🟡 M43 — Efficiency
- `strains/page.tsx`, `admin/vectors/page.tsx`, `admin/strains/page.tsx` fetch `thumbnailBase64` (tens of KB per row) they never render — use `select`.
- `admin/orders`, `admin/users`, `admin/vectors`, `admin/strains` lists and their APIs are unpaginated `findMany` with full relation trees.
- `admin/page.tsx` runs four independent aggregates serially after an existing `Promise.all`.
- Checkout looks up each cart line in a separate sequential round trip.
- ~~`dp-optimizer.ts` `maxPatternLength` defaults to 100 while the longest real pattern is 26; measured 40% faster at 30.~~ **Withdrawn (Astra A5):** the window must be derived from the parsed motifs, not shrunk; user motifs can already exceed 100 bases (H49).
- No catalog page sets `revalidate`; every visit hits Postgres.

#### 🟡 M44 — Orphaned PENDING orders and cart cleared too early (supersedes M16)
The order row is created before the Stripe session; a Stripe failure returns 500 and leaves a PENDING order with no `stripeSessionId` that no webhook will ever expire. The client also calls `clearCart()` before the redirect, so a user who cancels on Stripe returns to an empty cart.

#### 🟢 L44 — Duplication and dead code (supersedes L29)
- `formatPrice` declared 21× and `formatDate` 13× (three different formats) — add `lib/format.ts`.
- Genetic-code table defined 4× (`beam-search-optimizer`, `dp-optimizer`, `repeat-breaker`, `codon-optimization`), `parseExclusionPatterns` 3× with differing grammars, `translateDna` 2×.
- `src/lib/otp.ts`, `product-form.tsx`, `thumbnail-upload.tsx`: zero importers. Twilio's `formatPhoneNumber`/`sendOtpCode`/`sendPhoneVerification` and three OTP Zod schemas: unused.
- Four root-level scripts (`analyze-proteins.ts`, `benchmark-optimizers.ts`, `score-calm-cav.ts`, `test-tripletcounts.ts`) hard-code `/Users/studio/...` paths and are compiled by every `next build`; ten one-off scripts in `worker/` re-implement `parseFasta` nine times while `src/lib/fasta-parser.ts` has no non-test importer.
- Legacy `Product`/`OrderItem` path is still reachable from the home page (`/products`) and `CustomProject` is still read by four account pages.

#### 🟢 L45 — Cart hydrates `localStorage` without a shape check
`cart-context.tsx:39` passes `JSON.parse(stored)` straight to state; a non-array value throws inside the root-layout provider and takes down every route until storage is cleared. Validate with Zod and discard on failure.

#### 🟢 L46 — Public-site items from the Codex review remain unchanged
Dead navigation links (Codex 11), inert strain add-to-cart (12), legal pages with a live "Last updated" date and unverifiable claims (17), no mobile navigation or reduced-motion handling (14), no SEO baseline (15). See `CODEX_ACTIONS.md` for the per-item log.

---

## Codex Astra review (2026-09-13) — findings and status

An independent review of `b18f89a` (`CODEX_ASTRA.md`) ran six adversarial probes against the real route and optimizer code; all six exposed defects this audit had marked fixed or had not considered. Its findings are adopted here with stable IDs. Status reflects the first remediation gate, landed 2026-09-13.

| ID | Astra | Finding | Status |
|----|-------|---------|--------|
| 🔴 **C47** | A1 | Lockfile pinned Next 16.1.6 despite the July and August 2026 security releases (Server Action DoS, endpoint-ID disclosure, AVIF RCE); both Render services on end-of-life Node 20. | ✅ Fixed — Next 16.3.5, `eslint-config-next` aligned, `@types/node` 24, `engines.node >=24`, Render `NODE_VERSION` 24, clean `next build`. **Recurring rule:** check `npm view next dist-tags` and Node LTS status at the start of every work session. |
| 🟠 **H48** | A2 | Revoking a team email left the colleague's 30-day session alive; sessions minted before the team flag existed defaulted to "owner" and kept the owner's role. | ✅ Fixed — revocation deletes matching sessions in the same transaction; the adapter re-checks ACTIVE membership on every team-session lookup; `Session.authVersion` (see `src/lib/session-version.ts`) invalidates every pre-versioning session on next use instead of guessing its actor. Everyone signed in before this deploy will be asked to sign in again once. |
| 🟠 **H49** | A5 | **Measured, not inferred, 2026-12-01.** Probe with an empty score table: `GCN` against 10 alanines yields a COMPLETED job and a "Complete!" email whose output contains 10 matches after IUPAC expansion and 0 by the engine's own regex; `[ACGT]{101}` against 180 bp yields a COMPLETED job whose output the engine's *own* regex matches once — it simply never ran it on the finished sequence. Both reproduce in under a second, and the beam fallback behaves identically. `processJob` writes `result.dnaSequence` straight to COMPLETED with **no verification pass against the requested patterns anywhere**. Original: exclusion motifs are accepted as IUPAC but compiled as literal regex: `GCN` never matches; `[ACGT]{101}` exceeds the 100-base scan window. Optimizer reports success on sequences that violate the requested exclusion. | ❌ Open — needs one shared motif parser (intake + both optimizers) that expands IUPAC, bounds expanded length, derives the scan window from the parsed motifs, and independently validates the final DNA against every exclusion before reporting success. Until then, treat IUPAC codes other than ACGT in user patterns as unsupported. |
| 🟠 **H50** | A3 | Webhook: a refund or dispute arriving before `checkout.session.completed` matches no order (payment-intent id not yet recorded) yet is written to the ledger, so it can never be retried; and any P2002 was acknowledged as a replay. | 🟡 Partial — the P2002 classification now requires `meta.modelName === "ProcessedWebhookEvent"`; other uniqueness failures return 500 and stay retryable (tested). **Ordering convergence still open:** persist unmatched payment events for reconciliation, resolve orders by session and payment-intent, verify amount/currency, and test paid/refund/dispute permutations against a real database. |
| 🟠 **H51** | A4 | Admin order PATCH validated against a read then updated by id alone (stale write overwrites a refund); transition table allowed DISPUTED → REFUNDED by hand. | ✅ Fixed — conditional `updateMany` on the expected current status, 409 on mismatch; manual REFUNDED target removed. Longer term: separate payment status from fulfilment status. |
| 🟡 **H52** | A7 | `PENDING_QUOTE` is a label, not a fulfilment hold; an admin can ship an order whose shipping was never collected, and "no rates" may mean an unsupported destination. | 🟡 Partial — 2026-12-01: the hold is now enforced. `shippingHoldReason` in `lib/order-status.ts` is the single definition of "fit to despatch", and the admin status route refuses SHIPPED and DELIVERED while the sentinel is present, returning 409 `SHIPPING_HOLD` with a reason and writing nothing. PROCESSING and CANCELLED stay open so work can continue. Released only through `POST /api/admin/orders/[id]/shipping`, which records the service and cost under a conditional write on the sentinel, so two admins cannot both apply a figure; the admin page offers that form in place of the old passive notice and says plainly that recording is not collecting. Became load-bearing when invoicing arrived, since an invoiced order ships before payment. **Still open:** checkout continues to accept an order the carrier cannot price rather than offering a quote path, so the hold is a catch rather than a prevention, and "no rates" is still not distinguished from an unsupported destination. |
| 🟡 **M53** | A6 | The C4 baseline recipe in this document was wrong (diffed production against the desired schema; "safe-by-failure" overstated). | ✅ Fixed in the roadmap text above. |
| 🟡 **M54** | A8 | **Amended 2026-12-01 — see H68 for the exact interleaving, and note the failure path is unguarded too, which is worse: a stale worker can stamp FAILED over a delivered result and email the customer a failure notice for a job that succeeded. The recorded status leans on H37's per-IP limits, which H67 shows do not hold.** Stale-job sweep can requeue a still-running job; no claim token, so a stale worker can overwrite a newer attempt's result. Body-size check runs after JSON parsing (**fixed 2026-12-03, M73**); guest email proves format, not ownership. | 🟡 Partial — interim per-IP limits on job submission (H37 below). Claim token / attempt id, heartbeat, retry bound and an interruptible deadline (H38) still open. M22 is downgraded to Partial accordingly. |
| 🟠 **H37** | A1, A8 | No rate limiting (from June H9). | 🟡 Partial — `src/lib/rate-limit.ts`, an in-memory fixed-window limiter, now guards send-magic-link (per IP and per target address), check-email, change-email, team invite and codon submission. Adequate for one instance; replace the store with Upstash/Arcjet before scaling out. `check-email` still returns distinguishable shapes. |
| 🟡 **M55** | Arch. | Checkout success page does not verify `session_id`; deleting a pending order on Stripe failure would lose the reference if Stripe succeeded but the response was lost. | ❌ Open — replaces M44's "delete on failure" advice: keep the order as a durable attempt, send a stable idempotency key, reconcile uncertain outcomes, clear only confirmed items from the cart. |
| 🟡 **M56** | Arch. | Worker randomly resolves B/Z/J/X residues and substitutes U/O; `targetOrganism` is accepted but never selects anything. | 🟡 Partial — 2026-09-13: intake and worker now accept only the 20 standard amino acids (plus one trailing `*`); ambiguity codes and U/O are rejected with a per-character explanation shown to the customer, never substituted. Still open: store algorithm version and parameters with the job; reject unknown `targetOrganism` values. Raised from L25. |

| 🟡 **M57** | Legal | **Reopened as 🟡 Partial 2026-12-01 — see M71.** The single-source mechanism is sound and should stand; its *contents* are wrong. The policy names `authjs.session-token` where production sets `__Secure-authjs.session-token`, says "Until you sign out" against a 30-day expiry, and omits the two cookies Auth.js sets for anonymous visitors via the globally mounted `SessionProvider`. Missed because a `curl` of the page never triggers the client-side session fetch. Original finding and fix follow. | 🟡 Partial — mechanism fixed, contents wrong (**M71**) |
| 🟡 **M57** (orig.) | Legal | `/cookies` was unmodified create-next-app boilerplate describing a different website: Google Analytics cookies (`_ga`, `_gid`, `_gat`), a Marketing category for "ad targeting and campaign measurement", and the promises "Accept or reject non-essential cookies when you first visit" and "Change your cookie preferences at any time". The site set no cookie at all for an anonymous visitor, loaded no third-party script, and had no banner or preferences UI anywhere. Overstating collection is odd; promising a control that does not exist is a representation the site cannot honour, and is what a pharma customer's procurement review checks. | ✅ Fixed — 2026-11-30: `src/lib/consent.ts` is the single source of truth; the policy page, the banner and the script gate all render from it, so they cannot disagree again. Consent is recorded in `cookie_consent` (`<version>:<granted,…>`), versioned like `SESSION_AUTH_VERSION`. No optional category is offered, and no banner shown, unless its technology is actually configured — today nothing is, so the policy says so. |

| 🟠 **H58** | Infra | Render Postgres accepts connections from any address on the internet. Observed in the dashboard 2026-11-30: Inbound IP Restrictions inherit a workspace-level rule of `0.0.0.0/0` ("everywhere") with no Postgres-specific rules set, so the external endpoint is reachable from anywhere and the password is the only barrier. Postgres does not rate-limit authentication attempts, so this turns any credential disclosure — a leaked `.env`, a shared connection string, a stolen laptop — into immediate remote access to customer orders, emails and sessions, with no network boundary to cross. | ✅ Fixed — 2026-12-01. A Postgres-specific rule of `192.0.2.1/32` (TEST-NET-1, RFC 5737: reserved, never routable, so nothing can originate from it) now replaces the inherited workspace rule, and it is declared as `ipAllowList` in `render.yaml` so a Blueprint sync can only enforce it. Per-datastore rules need no plan upgrade — Render's docs say "All workspaces"; only workspace/service/environment rules require Scale or Enterprise, which is the padlock on that settings page and a red herring here. Neither service is affected: `DATABASE_URL` comes from `fromDatabase.property: connectionString`, the *internal* hostname, and the list governs only the external URL. Ad-hoc work goes through Shell or a One-Off Job.<br><br>**The verification is the part worth keeping.** Render terminates TCP and the TLS negotiation at an edge proxy *before* applying this list, so `nc -z host 5432` succeeds and a Postgres SSLRequest still answers `S` regardless of whether external access is permitted. Both were read as "still open" three times running while the database was in fact shut. Only a real connection attempt reaches the filter: send a StartupMessage with a deliberately invalid user and the connection closes with no reply. Measured three for three on 2026-12-01, with `/`, `/vectors`, `/strains` and `/api/health` all returning 200 throughout.<br><br>**Caveat on the original finding.** The `0.0.0.0/0` recorded above was the *workspace-level* rule displayed on the database's own Networking page; the Postgres-specific list was empty. Because the shallow probes above cannot distinguish open from shut, it was never established that the empty list actually permitted external connections — it may have been internal-only all along. The explicit rule is kept regardless: a measured, declared state beats an ambiguous default. |

| 🟡 **M59** | UI | Every `/admin` page heading renders directly onto the background video. `admin/layout.tsx` gives `main` no surface of its own, so any content outside a white panel — which in practice is each page's `<h1>` and its subtitle — is `text-gray-900` on dark footage and reads as an invisible smudge. Same class as the auth-page failure fixed in d0c72c6, and it has been there as long as the admin section has. | ✅ Fixed — 2026-11-30: `bg-gray-50` on the layout's `main`, matching the sidebar, so the admin area is one continuous console and the video is confined to the public site. Fixes every admin page at once rather than per heading; the interim `text-white` workaround on `/admin/traffic` was reverted in the same commit. Measured on `/admin/traffic` afterwards: heading contrast 38.2:1, and no admin `main` is transparent. |
| 🟠 **M60** | Bug | `/api/files/[fileId]/download` does not exist. `src/app/account/dashboard/vectors/[id]/page.tsx:227` and `:265` link to it for every vector file and every shipped-lot file, so a customer who has paid and is looking at their own purchase gets a 404 on each download. There is no customer-facing file delivery route at all — only `/api/admin/files/[fileId]/download`. The entitlement query on those pages is correct; it is the route behind the link that was never built. | ❌ Open — found 2026-12-01 while adding invoicing. **Correction 2026-12-01: entitlement is *not* already correct on the pages behind these links.** `account/dashboard/vectors/[id]/page.tsx:18-57` and `strains/[id]/page.tsx:18-46` check ownership only (`order.userId !== session.user.id`), not order status, so file links render for PENDING, CANCELLED and REFUNDED orders; only the list pages filter on `PURCHASED_ORDER_STATUSES`. Building the route "with the same check" would copy the gap. The new route needs an explicit `PURCHASED_ORDER_STATUSES` check plus the S3 presign the admin route already does. Until it exists, every change to who may download files (including INVOICED orders now counting as purchased) is a no-op. |

Astra also confirmed, and this audit adopts: keep authorization beside data access rather than adding a blanket proxy; keep the Next.js monolith plus worker; do not make every optional integration's secret mandatory in every service; treat `SECURITY_README.md` as an unimplemented proposal (M41).

---

## December 2026 review — findings and status

**Method.** Whole-codebase review of `b18f89a`..`710a4a1` (41 commits, +13,726/-584 lines since the September pass), run as four parallel subsystem finders — documentation drift, the money path, the traffic/consent subsystem, the request wizard and job queue — with every headline claim independently re-verified against the source before it was recorded here. Probes were read-only: no database was queried, no Stripe or ShipStation call was made, no browser was driven. Claims about live production state, real Stripe event ordering, and how Render populates `X-Forwarded-For` are reasoned from code and are marked below where that matters.

**Coverage caveat, and it is a real one.** The finder assigned to the codon pipeline and the strain wizard was terminated by Fable 5.2's safeguards with a `[bio]` classifier hit, on a task that reads TypeScript doing string substitution. The session's own turn was stopped by a safety classifier at the same moment. H68, H69 and the H49 measurement below exist only because the session was switched to Opus and the finder relaunched. **Any session reviewing the worker, the optimizers, `lib/path-to-protein.ts` or `lib/codon-optimization.ts` should expect the same block under Fable 5.2, and should treat a terminated finder as a coverage gap rather than a clean pass.** A blocked agent fails loudly; a model that quietly steers around a biology-adjacent file produces a report that looks complete and is not.

### 🔴 Critical

#### 🔴 C61 — Three production secrets were declared but never set, and the commerce path has never worked end to end
`render.yaml:88-107` and `:189-212`. Recorded in the file's own comments on 2026-12-01 while declaring the environment (`d286f80`), but not carried into this audit until now.

- `STRIPE_WEBHOOK_SECRET` — never set, so `constructEvent` threw on every delivery and the route answered 400 to all of them. **No order has ever reached PAID on its own.** Invoices send and then never settle.
- `SHIPSTATION_API_KEY` — never declared and never set. `getQuotedRates` throws, checkout treats the carrier as unavailable, and **every order ever created carries $0 shipping and the `SHIPPING_PENDING_QUOTE` sentinel.** Measured against a real Stripe invoice on 2026-12-01, which went out with no shipping line at all.
- Worker `TWIST_AUTH_TOKEN` / `TWIST_END_USER_TOKEN` — the worker service declares five variables and these are not among them, so `getHeaders()` throws inside `scoreTwist` and every job silently records `twistScore: null`.

This supersedes the "What's genuinely solid" claim that shipping "can no longer be omitted": the guard is correct in code and has never been exercised, because the carrier call has always failed. Fixing this is a dashboard action, not a code change, and it must come before any other commerce work — several findings below are currently masked by it.

**Status:** 🟡 Partial — resolved in configuration 2026-12-01, pending a live-order verification.

- `STRIPE_WEBHOOK_SECRET` — **set**, correct `whsec_` shape. Note the account is in **test mode** (`sk_test`), so this is a test-mode endpoint secret; going live needs a different one.
- `SHIPSTATION_API_KEY` — **set**, a bare 43-character key with no colon, which is the V2 format the code expects rather than the V1 `apiKey:apiSecret` pair.
- Worker `TWIST_API_BASE_URL`, `TWIST_API_EMAIL`, `TWIST_AUTH_TOKEN`, `TWIST_END_USER_TOKEN` — **set**. They had been set in the dashboard only, with no slot in the Blueprint, which is the divergence the September sync incident was about; all four are now declared `sync: false` on the worker service so the repo reproduces a working worker.

**What still closes this.** A live test order that reaches PAID on its own with a real shipping line. Until then, every item in this file that depends on the webhook or the carrier is verified in code and unverified in production — including C2, C3, H52 and the shipping hold.

**Found alongside, and not closed by the above.** Twist scoring runs against the **staging** account: the worker inherited `env: TwistEnv = "staging"`, a default written for the admin debug pages. Fixed structurally on 2026-12-01 — `env` is now required on every export of `lib/twist.ts`, and the worker states its choice in a `TWIST_ENV` constant that preserves the existing staging behaviour rather than silently changing which account is billed. Moving to production is now a one-line change plus the four `TWIST_PROD_*` values, which remain unset. This is the concrete half of M42.

#### 🔴 C62 — California sales tax is skipped whenever the buyer spells the state out
`src/lib/sales-tax.ts:52-54`; the field is free text at `src/app/checkout/page.tsx:409-417`; the server validates only zip and country at `src/app/api/checkout/route.ts:265`.

`isCaliforniaSale` matches `state === "CA"` after trim and upper-case. Measured on a $1,000 order:

| Entered state | Tax charged |
|---|---|
| `CA`, `ca`, `" Ca "` | $77.50 |
| `California`, `california`, `Calif.`, `CA.` | $0.00 |

A San Diego buyer who types "California" is shown and charged no tax on both the card and invoice paths, and `Order.taxAmount` is stored as 0. The seller still owes it. The module comment claiming "the checkout form submits ISO codes" is true for country only; profile prefill carries whatever the user previously stored.

**Status:** ✅ Fixed 2026-12-01. The repair is structural rather than a patch to the tax rule, because the rule was not the broken part — the address was four strings nobody had checked.

- **`src/lib/address.ts`** is now the single source of truth for what a country is called, which of its subdivisions exist, and what its postal code looks like. It carries the ISO country list offered at checkout, all 56 US states/DC/territories, the 13 Canadian provinces and 8 Australian states, plus per-country labels and postal-code rules.
- **`validateAddress()` runs server-side in checkout before anything reads the address**, so tax, the carrier quote, the invoice and the stored order all see the same codes. An unrecognised region in a country we have a list for is now an error the customer sees, never a silent pass.
- **Normalisation accepts what people type.** "California", "california", "Calif." and " Ca " all resolve to `CA`; "USA" and "United States" resolve to `US`. Rejecting those outright would have been a worse experience than the bug. What can no longer happen is accepting them and then treating them as not-California.
- **`isCaliforniaSale` resolves through the same module** rather than comparing strings, so an order assembled by any other path cannot dodge the rate either.
- **`src/app/components/address-fields.tsx`** renders both the checkout and profile forms from those same tables, so the options a customer can pick are generated from the list the server checks their answer against. The profile form's country field had been free text too.

**International sales were the reason for the shape of the fix.** A dropdown per country would be wrong: only the US, Canada and Australia have short subdivision lists carriers agree on, so everywhere else keeps free text, and `REQUIRES_SUBDIVISION` records which is which. The form renames itself per country — State, Province, Prefecture, County; ZIP code, Postcode, Eircode — and countries with no postal code system at all (UAE, Hong Kong) are not asked for one. Changing country clears a subdivision picked from the previous country's list, since `CA` means California in the US and nothing in Canada. US territories carry country `US` but are not states, so Puerto Rico correctly pays no California tax.

**Verification.** 46 new tests (605 total, up from 559): the address module's own 36, plus 10 at the checkout route boundary asserting that each spelling of California still produces tax, that an unrecognised state is a 400 rather than an untaxed order, and that a German address with a free-text region is accepted and untaxed. Measured end to end: every California spelling now charges $77.50 on a $1,000 order where four of them charged $0.

### 🟠 High

#### 🟠 H63 — `/api/checkout` is anonymous, unthrottled, and raises real Stripe invoices to any address
`src/app/api/checkout/route.ts:44-90` and `:419-431`; `src/lib/invoicing.ts:329-341`.

The route never calls `rateLimitResponse`, which breaks the CLAUDE.md rule that every mail-sending endpoint calls it first; seven other routes comply. With `paymentMethod: "invoice"` a single unauthenticated POST creates an Order, creates or reuses a Stripe customer found by email, finalizes and sends a real Stripe invoice to an arbitrary `billingContactEmail`, sends a Resend confirmation to an arbitrary `shipping.email`, and leaves the order INVOICED — which `ADMIN_ORDER_TRANSITIONS` treats as shippable and `PURCHASED_ORDER_STATUSES` counts as a purchase.

Three distinct abuses: mail-bombing third parties with genuine invoices in the company's name; naming a real institution's AP address as the billing contact while shipping to the attacker; and ordering goods on Net 30 with no credit limit, address verification, or order-value cap. If the victim's Stripe customer has no address, `customers.update` also overwrites its name with the attacker's.

The no-approval decision was deliberate (`d920cf3`). The abuse surface it opened was not recorded, and `order-status.ts:31-38` still justifies INVOICED-as-purchased with "the credit decision was already made when the account was approved for terms" — a step that no longer exists.

**Status:** ✅ Fixed 2026-12-01 (`26ff1ae`). The route now calls `rateLimitResponse` twice — once per IP, once per customer address — so one IP cannot work through a list of victims and one victim cannot be targeted from many IPs. Both payment paths sit behind an email we can reach: card checkout always establishes an account rather than offering it as a checkbox, and invoicing requires a signed-in session, which in this application can only come from clicking a magic link. The UI disables the invoice option when signed out and says why, rather than failing at submit.

**The limit of this gate, recorded because it is easy to over-read.** Mailbox control is not identity and not creditworthiness; a disposable address passes it. What it stops is an invoice reaching a third party's accounts-payable address, and it gives every terms order a durable account to chase. A value cap on a new account's first invoice order is the next lever if losses ever justify one, and the route comments mark where it goes.

#### 🟠 H64 — Notification emails interpolate customer-controlled text into HTML with no escaping
`src/lib/order-notification.ts:162, 169, 179, 189-191`; `worker/codon-worker.ts:215, 296, 301, 638, 646`.

Probe on the order confirmation with `shippingName` set to an anchor tag and `poNumber` set to a script tag: both survive into the HTML body verbatim. `shippingName`, `shippingAddress1/2`, `shippingCity`, `shippingState`, `shippingZip` and `shippingCountry` come straight from the request body with no character validation. The worker's job emails do the same with `proteinName`, which `sanitizeProteinName` strips only of control characters.

Combined with H63 and H67 this is an unmetered phishing channel: a DKIM-signed message from `noreply@links.biogrammatics.com`, in company branding, carrying an attacker's link, delivered to any address.

`src/lib/quote-notification.ts:41` defines `escapeHtml` and applies it correctly. One of four senders escapes.

**Status:** ✅ Fixed 2026-12-01 (`c730b83`). `src/lib/mailer.ts` owns the client, the from address, `escapeHtml`, and the one place that inspects Resend's returned error. All seven senders go through it. Escaping is applied at the boundary of the order template rather than at each interpolation, so a field added later is safe by default.

**The second half of this finding was the silent failures.** The SDK returns `{ data, error }` and does not throw on a non-2xx or a network error, so every `catch` around a send was dead code for the cases that actually happen, and the magic-link route answered callers with success for mail that was never accepted. Those three auth routes now return 502 when the send is rejected, and the worker no longer stamps `emailSentAt` for a message nobody received.

#### 🟠 H65 — An invoiced order that ships before it is paid never records the payment
`src/app/api/webhooks/stripe/route.ts:182-191`; `src/lib/order-status.ts:71`.

`handleInvoicePaid` matches `status: { in: ["INVOICED", "PAYMENT_FAILED"] }`, but `INVOICED: ["PROCESSING", "SHIPPED", "CANCELLED"]` permits shipping first, which is the designed flow for terms. Pay on day 25 and the update matches zero rows, the event is written to `ProcessedWebhookEvent`, and 200 is returned. The order stays SHIPPED forever. There is no `paidAt` or payment-status column, so a shipped-and-paid order is indistinguishable from a shipped-and-unpaid one.

The same no-op applies to `invoice.payment_failed`, `invoice.voided` and `invoice.marked_uncollectible` once the order has left INVOICED, so a written-off invoice leaves a SHIPPED order still counted in `PURCHASED_ORDER_STATUSES` and in dashboard revenue. `handleInvoicePaid` also stores no payment-intent id, so `charge.refunded` and `charge.dispute.created` can never match an invoice-paid order.

**Status:** ✅ Fixed 2026-12-01 (`13a4f2e`). `Order` gains `paidAt` and `writtenOffAt`, both additive so the pre-deploy `db push` applies them cleanly. `invoice.paid` now does two things instead of one: it records the payment against the invoice alone, matching whatever state fulfilment has reached, then separately advances the lifecycle only from a state that has not moved on. A SHIPPED order stays SHIPPED and is now shipped *and* paid. `invoice.voided` and `invoice.marked_uncollectible` stamp `writtenOffAt`, so a shipped order whose invoice was written off is findable.

The paid handler also records the payment intent, which it never did, so a later refund or dispute on an invoice-paid order can match the row. Stripe 20 moved `payment_intent` off `Invoice` onto its payments list, which is where this now reads it; an invoice paid out of band by cheque has none, so it stays optional. The admin order page shows Paid, Awaiting payment, or Written off unpaid beside the status badge.

#### 🟠 H66 — Unauthenticated requests write unbounded permanent rows to the orders database
`src/proxy.ts:50-65`; `src/lib/request-log-writer.ts:162-185, 203-204`; `prisma/schema.prisma:1416-1430, 1467-1476`.

Only `RequestLog` is pruned, at `REQUEST_LOG_RETENTION_DAYS = 90`. `DailyTraffic` is keyed `@@id([day, channel, botName, path])` on the requester-chosen path, and `UserAgent` is uniquely keyed on the requester-chosen string. Neither is ever deleted. A scanner requesting random paths with random user-agents adds one permanent row to each per novel value, on the same 5 GB instance that serves checkout and sessions, with autoscaling off. Ordinary probe sweeps already leave permanent per-path rows. Each novel user-agent also costs one sequential `await prisma.userAgent.upsert` before any row in the batch is written.

Related, same files: a flush is all-or-nothing with no per-row validation, and two public inputs can produce a row Postgres rejects — `sanitizeBeaconPath("/\u0000")` returns the NUL byte intact (verified), and `method` is `@db.VarChar(8)` while Node accepts five longer HTTP methods. Either drops up to 5 seconds of buffered log.

**Status:** ✅ Fixed 2026-12-01 (`1ee6af1`). Pruning now covers all three tables: `DailyTraffic` past a two-year window and `UserAgent` rows no raw row points at any more. Scanner path cardinality is collapsed to one sentinel key, so how much of the traffic is scanners still counts while the invented paths do not; `/.well-known` stays exempt for ACME renewals. Rows are normalised once by `toRow` before the batch touches the database, clamping every column and stripping control characters, so neither the beacon's NUL byte nor an over-length HTTP method can discard a batch.

#### 🟠 H67 — `clientIp()` trusts the client-supplied `X-Forwarded-For`, defeating every per-IP limit
`src/lib/rate-limit.ts:35-39`: `if (fwd) return fwd.split(",")[0].trim();`

Edge proxies append the observed peer, so a client that sends its own header produces `spoofed, realIp` and the first entry wins. Rotating the header gives every request a fresh bucket. This defeats the per-IP half of every limit in the app, including `check-email` and `codonSubmit`, which have no address-keyed second pass at all. `/api/traffic` and the proxy logger are limited only this way, so traffic figures are forgeable without bound.

**This makes H37's and M54's recorded status overstated**: both lean on "interim per-IP limits" as the mitigation, and that mitigation does not hold against one header.

**Status:** ✅ Fixed 2026-12-01 (`26ff1ae`). `clientIp` now prefers `CF-Connecting-IP`, then `X-Real-IP`, then the **rightmost** forwarded hop, and falls back to a single shared bucket when it cannot identify the caller — a limiter that cannot tell callers apart should throttle everyone rather than no one. A test rotates the header fifty times and asserts one bucket results.

**This restores the mitigation H37 and M54 were leaning on**, which did not hold while the key was client-controlled.

#### 🟠 H68 — The worker's result and failure writes are unguarded, so a stale worker can overwrite a delivered result with a failure
`worker/codon-worker.ts:477-483` (claim, correctly guarded), `:550-556` (success write), `:595-601` (failure write), `:488-508` (stale sweep).

The claim is an atomic `updateMany` on PENDING. Both writes afterwards are plain `update({ where: { id } })` with no claim token, attempt id, or status re-read. Interleaving: worker A claims a job and blocks in `scoreTwist`; a deploy SIGTERMs A, which deliberately lets the in-flight job continue; worker B's startup sweep requeues the job after 30 minutes without clearing `dnaSequence`; B re-runs it, writes COMPLETED and emails the customer; A finally returns and writes COMPLETED again with a second email, or writes FAILED over B's good result and emails a failure notice for a job that succeeded. Last writer wins and the writers are not ordered. `sendNotificationEmail` stamps `emailSentAt` unconditionally too.

**Status:** ❌ Open. M54's description is right but it omits the failure path, which is the worse direction.

#### 🟠 H69 — The unbounded wait is Twist's untimed `fetch`, not the optimizer — H38 is correctly open but wrongly diagnosed
`src/lib/twist.ts` has 8 `fetch(` calls and 0 `AbortSignal`/`signal:` occurrences (verified). Called from `worker/codon-worker.ts:545`, before the result is persisted.

Measured ceilings for the synchronous transform at the 2,500 aa intake maximum, with the real score table and exclusions file:

| Path | Time |
|---|---|
| DP optimizer, 2,500 aa | 376 ms |
| Beam-search fallback, same | 479 ms |
| DP with 50 patterns at the 64-char ceiling | under 1 s extrapolated |

So `MAX_PROTEIN_LENGTH = 2500` and `MAX_EXCLUSION_PATTERNS = 50` already bound the thing H38 describes, and its "10,000 aa with 50 patterns" case is no longer reachable through intake. What is unbounded is `scoreTwist`: no fetch timeout, plus up to six 5-second sleeps. An endpoint that accepts the connection and never responds parks the single worker indefinitely, and because the result write is downstream of that `await`, a job whose optimization already succeeded is never marked COMPLETED and the customer is never told. This is also what makes H68's 30-minute precondition reachable.

**Status:** ❌ Open, superseding H38's diagnosis. The prescribed `worker_threads` + `terminate()` fix addresses the part that is already fast. The actual fix is `AbortSignal.timeout()` on the Twist fetches and a `Promise.race` around `scoreTwist`.

### 🟡 Medium

#### 🟡 M70 — Traffic classification counts scripts as people, and referrer matching is a substring test
`src/lib/request-log.ts:325` and `:373-375`.

Verified by probe. `isPageRequest` admits header-less requests so crawlers get in, but `classifyRequest` never learns that, so anything outside the token tables lands in a human channel: `axios/1.7.2`, `okhttp/4.12.0`, `facebookexternalhit/1.1` and `GoogleOther` all classify as `DIRECT`. Separately `SEARCH_REFERRER_HOSTS.some((h) => from.includes(h))` returns `SEARCH_REFERRAL` for `mail.google.com`, `docs.google.com`, `www.plumbing.com` and `google.evil.example`. The AI referrer list correctly uses `===`/`endsWith`; the search list does not.

The "People" and "Visits from AI" figures on `/admin/traffic` are inflated by exactly this, and a customer clicking a link in a quote email counts as search traffic. The dashboard's purpose is to answer which assistants read the site and whether that becomes visits; it currently cannot.

**Status:** ❌ Open. Pass the header into `classifyRequest` and use one host-matching helper for both referrer lists.

#### 🟡 M71 — The cookie policy does not match the cookies actually set, reopening M57
`src/lib/consent.ts:126-147` against `src/app/api/auth/verify-magic-link/route.ts:129-138` and the globally mounted `AuthSessionProvider` at `src/app/layout.tsx:75`.

Three mismatches on a page that states it "is generated from the same code that does the storing, so it cannot drift out of date":

- Policy names `authjs.session-token`; production sets `__Secure-authjs.session-token`.
- Policy says the lifetime is "Until you sign out"; the cookie carries a 30-day `expires`.
- `<SessionProvider>` fetches `/api/auth/session` on every page mount, and Auth.js answers anonymous visitors with `__Host-authjs.csrf-token` and `__Secure-authjs.callback-url`. Neither is listed.

M57's structural fix is sound and should stand; the registry contents are wrong. The reason it was missed is that a `curl` of the page never triggers the client-side session fetch.

**Status:** 🟡 Partial — M57's mechanism is fixed, its content is not. `/privacy` is still boilerplate describing passwords, password hashing and marketing cookies the site does not have, which Codex 17 already covers.

#### 🟡 M72 — Submitted sequences are kept indefinitely and a guest job link never expires
`src/app/api/codon-optimization/[id]/route.ts:62-78`; no deletion path for `CodonOptimizationJob` or `ServiceQuote` outside an admin's manual one.

The access rule itself is sound: owned jobs require owner-or-admin and correctly exclude team logins, guest jobs fall through to id-as-bearer-token, the id is `@default(uuid())`, and sequences are withheld until COMPLETED. What is missing is a lifetime. There is no expiry column and no pruning, in a codebase that does prune its traffic log. Anyone who later obtains a forwarded email or a browser-history entry has permanent read access to that customer's sequence. The quote acknowledgement email tells customers their sequence is "treated as confidential and used only to prepare your quote".

**Status:** ❌ Open. `WIZARD_REVIEW.md:206-211` raises this as the decision to settle before the first customer pastes a sequence, and it has not been settled. Adjacent to M41 but a different gap.

#### 🟡 M73 — Both public POST routes buffer an unbounded request body before any size check
`src/app/api/path-to-protein/route.ts:66` and `src/app/api/codon-optimization/route.ts:40` both call `await request.json()` before reading `Content-Length`. Route handlers have no equivalent of the Server Action `bodySizeLimit`, and `next.config.ts` sets none. Every cap that exists runs after the whole payload is in memory. M54 records this for the codon route; the wizard route is newer and reproduced the pattern.

**Status:** ✅ Fixed 2026-12-03. `src/lib/request-body.ts` reads a body under a cap and answers 413 over it, in two gates: the declared `Content-Length` first, refused without touching the stream, then the stream itself counted as it arrives and abandoned the moment it passes the cap. The second gate is the one that matters — `Content-Length` is absent under chunked encoding and is a claim by the sender either way — and the unit tests cover a body that declares no length, one that lies about its length, an endless stream, and a multi-byte character split across a chunk boundary.

Applied to every route a caller can reach without an admin session: the two named here plus `/api/traffic`, `/api/auth/check-email`, `/api/auth/send-magic-link`, `/api/checkout`, `/api/shipping/rates`, `/api/webhooks/stripe` (raw text, since the signature is verified over the exact bytes and cannot be checked until the body is in hand) and the three `/api/account/*` routes — an account costs one magic link, so a signed-in route is as reachable as a public one.

Proved against a running server rather than only in tests: 256 MB to `/api/path-to-protein` is refused in under 0.1 s both with a declared length and chunked without one, a 2,400 aa submission still succeeds, and an 8 KB beacon is refused against the 4 KB cap while a real beacon still returns 204.

**Remaining:** the `/api/admin/*` writes still call `request.json()` unguarded. They are behind `requireAdmin()`, so the caller is trusted, but the pattern is now inconsistent with the rest of the tree — see L80.

#### 🟡 M74 — `/api/account/profile` bypasses `requireUser()`, skips the team-login check, and returns the whole User row
`src/app/api/account/profile/route.ts:7, 35, 48-53`. Both handlers use bare `auth()`. The PUT has no `isTeamLogin` rejection, so a colleague signed in through an owner's authorized email can rewrite the owner's name, phone and shipping address — the address used for orders. It then returns the result of `prisma.user.update` unselected, so `role`, `stripeCustomerId` and every other column go to the client.

The nine `/account` pages also use bare `auth()`; `requireUserPage` has zero callers.

**Status:** ❌ Open. Convention violation with a real consequence; see L80.

#### 🟡 M75 — Cancelling an order voids nothing at Stripe
`src/app/api/admin/orders/[id]/route.ts:93-96` writes `data: { status: next }` and nothing else. `voidInvoice` appears once in the tree, on an internal race path; `checkout.sessions.expire` appears nowhere. Cancel an INVOICED order and the invoice stays open, so AP can pay it weeks later; `invoice.paid` then matches nothing, is recorded in the ledger, and returns 200. Money is collected against a cancelled order with no flag. The same holds for a PENDING order with a live session for up to 24 hours. Conversely, voiding an invoice in the Stripe dashboard to reissue a corrected one auto-cancels the order, and CANCELLED is terminal.

**Status:** ❌ Open.

#### 🟡 M76 — The invoice goes to the stored Stripe customer's address, not the one resolved for this order
`src/lib/invoicing.ts:304-308, 327-350`. `billingContactEmail` is used only when a customer is created or looked up. Once `User.stripeCustomerId` is set it is ignored, so a second order's AP address has no effect and invoices keep going to the first one, while the confirmation says an invoice "has been emailed to you separately". `Order.billingContactEmail` is stored and displayed but inert for returning customers, and `User.billingContactEmail` is read but never written.

**Status:** ❌ Open.

#### 🟡 M77 — Recording shipping after invoicing rewrites `Order.total` above what Stripe billed
`src/app/api/checkout/route.ts:419-421` issues the invoice unconditionally, including when `shippingPending` is set, so the shipping line is omitted. `src/app/api/admin/orders/[id]/shipping/route.ts:100-106` then recomputes `total = subtotal + cost + taxAmount` on any status, including INVOICED, PAID, CANCELLED and REFUNDED. That contradicts the webhook's "the charge wins" rule, inflates dashboard revenue, and shows the customer a total nobody billed.

**Status:** ❌ Open. This is the remainder of H52: the hold itself works, but the order is invoiced before the hold is resolved.

#### 🟡 M81 — `/api/shipping/rates` is public, unauthenticated and not rate limited, and every call costs a ShipStation request
`src/app/api/shipping/rates/route.ts`. No session check and no `rateLimitResponse`, while the handler calls `getQuotedRates`, which hits ShipStation's API. CLAUDE.md's own rule is that any endpoint which sends mail, reveals account existence or enqueues CPU work limits first; spending a metered third-party quota on behalf of an anonymous caller belongs in that family. A loop against this URL burns the ShipStation allowance and, once it is exhausted, every real checkout falls back to the `SHIPPING_PENDING_QUOTE` path — so the damage shows up as orders that quietly ship unpriced rather than as an error.

**Status:** ✅ Fixed 2026-12-03. Three parts, because the limit alone would have made checkout worse.

`RATE_LIMITS.shippingRates` is 60 per hour per IP — generous, since the page re-quotes on every address field and an institution can share one address behind NAT. Measured against a running server: the 60th call succeeds, the 61st is 429, another IP is unaffected.

`getQuotedRates` now serves repeat destinations from a bounded 10-minute cache. It depends on nothing but the destination — ship-from, package and carrier are constants in that module — so the same place quoted twice was two identical calls on a metered allowance, and the debounced re-quote on city, state, zip and country meant one shopper spent several. The key includes the ship date, failures are not cached, and entries are copied in and out so one caller cannot edit another's quote. This is the part that actually lowers volume; the limit only bounds abuse.

The checkout page now treats any non-OK response as a fallback. It did not, and the consequence was measured rather than reasoned: on a 429 the old client parsed `{error}`, matched no branch, left `ratesFallback` false, and so told the customer "No shipping rates available for this destination" — untrue — while leaving Continue disabled, because that button requires either a selected rate or an acknowledged fallback. A throttled customer was stuck on a false message. It now shows the "invoiced separately" notice and lets the order through.

### 🟢 Low

#### 🟢 L78 — The production worker is excluded from both the typecheck and the test run
`tsconfig.json:33` is `"exclude": ["node_modules", "worker"]` and `vitest.config.ts:7` is `include: ["src/**/*.test.ts"]`. The 755-line `worker/codon-worker.ts` is therefore never type-checked and has no tests, while `src/` is clean on both. Codex recommendation 19 asked for worker typechecking in September. H68 and H69 both live in that file.

**Status:** ❌ Open. Give the worker its own `tsconfig.worker.json` in the lint/typecheck script; add the queue lifecycle to the test run.

#### 🟢 L79 — Documentation has drifted far enough to mislead, and four files claim ownership of the same facts
Both READMEs were last edited 2026-09-13 and are substantially wrong. Root `README.md`: "Next.js 16.1.1" against 16.3.5; "Node.js 20+" against `engines.node >=24`; a mangled Deployment section with a leftover bullet duplicating the line above it; a structure tree missing roughly 15 directories; features described as existing that do not, including subscriptions, quote generation and a six-step service funnel; and a To-Do listing rate limiting, tests and order-confirmation email as outstanding when all three shipped. `company-site/README.md`: a "Commerce Architecture (Building)" section describing a quote-PDF system that does not exist while the invoicing that does exist works differently; a webhook list naming 5 events against 11 handled; "44 Prisma models" against 47; a To-Do listing the cart, ShipStation, Stripe Checkout and `stripeCustomerId` as pending when all are built.

Three separate To-Do lists plus this roadmap disagree on the same items. `CODEX_ACTIONS.md` is 42 commits behind and contradicts this file on tax, sitemap/robots, legal dates and the test count.

**Status:** ❌ Open. Proposed ownership: root README becomes a short pointer; `company-site/README.md` owns setup, architecture and deployment; `.env.example` and `render.yaml` are the only env inventories; this file owns defects and the roadmap; `TODO.md` owns the feature backlog; `CODEX_ACTIONS.md` gets a "historical, superseded by AUDIT.md" banner rather than an update; `MIGRATION_PLAN.md` and `SECURITY_README.md` get the same banner or deletion.


### December 29 review — Opus 5.6, full source read

Five parallel reviewers over all 31k lines of non-generated source plus the
worker, every finding re-checked in the files. Fifteen findings; the six below
are the ones fixed on 2026-12-29. **This pass reached the codon pipeline and
the optimizers, which the December 1 review could not** — its finder was
terminated by a safety classifier on a `[bio]` hit while reading TypeScript
string substitution, and C86 was found there.

#### 🔴 C82 — A signed-in buyer could have a real Stripe invoice emailed to any address they typed

`billingContactEmail` arrived in the checkout body, was format-checked only,
and `resolveInvoiceEmail` preferred it over the verified session address. A
Net-30 order with `billingContactEmail: ap@victim.edu` sent a finalized,
DKIM-signed BioGrammatics invoice to a third party while the goods shipped to
the buyer. Worse, the customer search then ran on that address, so an existing
Stripe customer for the victim was found and its id written **permanently**
onto the buyer's `User.stripeCustomerId`, cross-linking two unrelated parties.

The sign-in gate added for H63 did not prevent this, despite a comment
claiming it did: signing in proves control of the *ordering* mailbox and says
nothing about the billing one. The same wrong assumption was in the comment
above `resolveInvoiceEmail`.

✅ Fixed 2026-12-29. `lib/account-emails.ts` defines the only two addresses an
account has proved it controls — its own, and an ACTIVE `AuthorizedEmail`.
Checkout refuses anything else with 403 `BILLING_EMAIL_NOT_ON_ACCOUNT` rather
than ignoring it silently, because a customer who asked for the bill to go to
purchasing needs to know it will not. Both misleading comments corrected.

#### 🟠 H83 — `/api/account/profile` PUT let a colleague rewrite the owner's shipping address

The route used `auth()` directly and checked only that someone was signed in,
skipping both `requireUser()` and the team-login rejection its two siblings
(`change-email`, `team`) perform. A colleague signed in through an owner's
`AuthorizedEmail` could rewrite the owner's name, phone and address — and
`checkout/page.tsx` pre-fills from that row, so the owner's next order would
have shipped to the colleague.

✅ Fixed 2026-12-29. GET still serves a team login deliberately — a colleague
placing an order needs the address — and PUT returns 403.

#### 🟠 H84 — The invoice delivery address was computed and then never applied

When the Stripe customer was already known, only the address was patched; the
resolved email was discarded. A repeat buyer entering `ap@uni.edu` had the
bill sent silently to the `lab@uni.edu` their first order created, while the
order row and the admin screen both said accounts payable.

✅ Fixed 2026-12-29, necessarily together with C82: identity (who owes) is now
resolved from the account's own address, delivery (where it goes) is applied
explicitly to the customer record. Pinning identity without applying delivery
would have silently disabled the accounts-payable feature instead.

#### 🟠 H85 — A failed send left a collectible invoice the database could not name, and the retry billed twice

`finalizeInvoice` and `sendInvoice` both ran before `stripeInvoiceId` was
persisted. A send that threw on a request Stripe had processed left a
finalized, collectible invoice with no row pointing at it; the order stayed
INVOICE_REQUESTED, and the documented retry raised a **second** invoice
because the duplicate guard could not see the first. The `count === 0` path
voided; the throw path did not.

✅ Fixed 2026-12-29. The id is written as soon as the draft exists, under a
conditional write. An order that already carries an id is now resolved by
asking Stripe: a `draft` is resumed (and its items are not re-added), anything
`open` or later is refused as already billed. Retry works and cannot double-bill.

#### 🟠 H86 — The delivered coding sequence had no stop codon

`validateProteinSequence` strips the customer's trailing `*` on the explicit
promise that "the worker adds its own terminator". The only `TAA` added was on
a local copy passed to Twist for scoring; the persisted `dnaSequence` — the
one the customer downloads — was unterminated and read through into vector
sequence. The "buildable" verdict had also been computed on a different,
3 bp longer sequence than the one delivered.

✅ Fixed 2026-12-29. `terminateOrf` now lives in `lib/codon-optimization.ts`
beside the promise that creates the obligation, is idempotent across all three
stop codons, and is applied once so that one sequence is scored, stored and
delivered.

#### 🟠 H87 — A confirmed payment on a non-PENDING order vanished without trace

`updateMany` matched zero rows, the handler returned null, and the event was
ledgered and 200'd with no log and no `stripePaymentIntentId` stored — so the
later `charge.refunded` and `charge.dispute.created` handlers, which match on
that field, also found nothing. `ADMIN_ORDER_TRANSITIONS` permits
PENDING→CANCELLED, so an admin cancelling a stale-looking order while the
customer was on the Stripe page left a captured charge with no record anywhere
in the application.

✅ Fixed 2026-12-29. The case is logged with the payment-intent id, and the
payment is recorded against the order regardless of its status — guarded on
the field being empty so a replay overwrites nothing. `paidAt` is stamped
because the money did arrive; that is a fact about the payment, not about
whether the order is being fulfilled.

#### Still open from this review

Nine findings not yet fixed, in rough severity order: the lot edit page acts
across vectors (no `lot.vectorId === id` check); `protein-analysis.ts` counts a
FASTA header as residues and invents a glycosylation sequon; the construct
preview in `path-to-protein-client.tsx:470` is a **second** FASTA path, so
fixing `cleanSequence` alone will not fix it; the consent sweep has no `ready`
guard and wipes analytics cookies on every page load; empty `category` loses
the admin's whole vector edit; the user-agent cache clear drops legitimate rows
during exactly the traffic it exists to survive; `/auth/signin` ignores
`pendingInvite` and permanently blocks the invitation; the vector image upload
deletes the old file before the new one exists; and `/api/traffic` allows
172,800 rows a day from one IP against ~6,600 real requests, so "Visits from
AI" is forgeable.

Two landmines with no production caller yet: `fasta-parser.ts:225` silently
strips characters and auto-prepends `M`, which the project conventions forbid,
and `protein-analysis.ts:137` computes the all-cystines extinction bound at
**double** the Gill & von Hippel value, with its own test enshrining the error.

### December 29 review — admin surface, Opus 5.6

A second pass targeted at `src/app/admin` alone, after the full-source read
gave every reviewer only shallow coverage of it. Twenty findings. Three were
already recorded (**M75**, **M77**, and the lot/category pair already noted as
open above); the nineteen below are new.

The admin surface is where money is reported and corrected, and most of these
are about it telling an admin something untrue.

#### 🟠 H88 — An invoice stranded mid-send cannot be retried from the admin page

`invoice-panel.tsx:95` returns the finished "Invoice" record whenever
`stripeInvoiceId` is set, before testing status. **This is a regression
introduced by the H85 fix on 2026-12-29 and shipped the same day.** H85 made
`issueInvoiceForOrder` persist the id as soon as the draft exists so a stranded
invoice could be named and resumed — but the panel still reads any id as "sent".
So an order whose itemisation or finalize failed sits at INVOICE_REQUESTED
showing "Sent —", "Due —" and "moves to Paid on its own", with no button. The
server can resume the draft; nothing in the UI can ask it to, and the order's
only remaining transition is CANCELLED. Before H85 the id was absent in this
case and the retry form appeared correctly.

**Fix:** branch on `status === "INVOICE_REQUESTED"` first and show the retry
form — noting that a draft already exists — even when `stripeInvoiceId` is set.

#### 🟠 H89 — "Total Revenue" counts money that has not arrived and money that never will

`admin/page.tsx:28` sums `PURCHASED_ORDER_STATUSES`, which deliberately
includes unpaid INVOICED orders because it is an *entitlement* list, and
ignores both `paidAt` and `writtenOffAt`. A $10,000 invoice marked
uncollectible leaves the order SHIPPED, so the dashboard counts it as revenue
indefinitely. **Fix:** sum on `paidAt` once older card orders are backfilled
(see M95), and show outstanding invoices separately.

#### 🟠 H90 — Marking a strain "Out of Stock" does not stop anyone buying it

`strains/[id]/edit/page.tsx:230` writes `availability`, which only the public
pages display. Checkout uses `isStrainPurchasable`, which reads `isPublic`, the
product status and the price. The strain page shows "Out of Stock" while
checkout takes the money for something that cannot ship. `strains/new:177`
offers the same option. **Fix:** make `isStrainPurchasable` reject it, or say
plainly in the form that Status is what stops sales.

#### 🟠 H91 — Deleting a file, lot or vector leaves the object in S3, while the page says it is deleted

`vectors/[id]/edit/page.tsx:159` and `:147`, and the lot page's `deleteFile`
and `deleteLot`, delete only database rows. `deleteFromS3` exists and is called
by the image route alone. The page tells the admin that associated files are
deleted and that this cannot be undone. A customer's confidential sequence
uploaded to the wrong vector and then "deleted" stays in the bucket with its
key recorded nowhere, and any download URL issued in the last hour still works.
**Fix:** collect `s3Key` values before deleting rows, delete the objects, log
failures.

#### 🟠 H92 — The invoice retry form can bill an order whose shipping was never priced

`invoice-panel.tsx:183` keeps "Send invoice now" enabled for an
INVOICE_REQUESTED order carrying `PENDING_QUOTE`, and `buildInvoiceLines` adds
a shipping line only when `shippingCost > 0`. The customer is billed for goods
only and carriage has to be chased or absorbed. This defeats the H52 hold from
the far side: H52 stops such an order *shipping*, nothing stops it being
*billed*. **Fix:** pass the shipping-pending flag to the panel, block sending,
and enforce it in the invoice route too — the route is the authority.

#### 🟡 M93 — A stray selection cancels an order outright, with no confirmation

`order-status-form.tsx:83` PATCHes on `onChange`. CANCELLED is terminal, so an
admin aiming for "Shipped" who hits "Cancelled" gets "No further changes
allowed" and no way back. The money half of this is **M75** (the invoice is not
voided, so the customer can still pay weeks later). **Fix:** require an explicit
confirm for CANCELLED that states what happens to the invoice or charge.

#### 🟡 M94 — Saving a vector with no category throws away the whole form

`vectors/new/page.tsx:24` and `vectors/[id]/edit/page.tsx:90` cast the empty
`"Select category"` value to the enum and hand it to Prisma, which rejects it.
Editing any vector whose category is null fails the same way, even for a price
change. **Fix:** `(formData.get("category") as string) || null`, as the
neighbouring optional fields already do. (Noted as open in the source review;
given an ID here.)

#### 🟡 M95 — Card orders paid before `paidAt` existed read as "Awaiting payment"

`orders/[id]/page.tsx:53` treats `paidAt === null` as unpaid for most statuses,
but the column arrived on 2026-12-01 with no backfill. A PAID order from
October shows an amber "Awaiting payment" badge beside its green "Paid" status.
**Fix:** backfill `paidAt` for historical card orders, or limit the badge to
orders carrying a `stripeInvoiceId`.

#### 🟡 M96 — "This lot will be automatically assigned to new orders" is not true

`vectors/[id]/lots/new/page.tsx:142` promises it; the action only sets
`Vector.currentShippingLotId`, and nothing in `src` or `worker` reads that when
creating an order or writes `VectorOrderItem.shippedLotId`. Customers never see
the QC documentation for the lot they received, and there is no record of which
lot shipped. **Fix:** stamp `shippedLotId` at checkout or despatch, or remove
the claim until that exists.

#### 🟡 M97 — Two admins editing one quote silently erase each other

`quotes/[id]/quote-admin-form.tsx:70` sends the whole notes field but only
sends `expectedStatus` when the status changes, so the API updates by id alone.
The later save wins with no warning. **Fix:** send the notes (or `updatedAt`)
the screen was showing and return 409 on mismatch — the same conditional-write
shape the order routes already use.

#### 🟡 M98 — The admin order totals do not add up on taxed orders

`orders/[id]/page.tsx:284` lists Subtotal, Shipping and Total while
`order.total` includes `taxAmount`. An admin cannot tell from this screen
whether tax was collected or how much. **Fix:** add a "Sales tax" row when
`taxAmount > 0`, as the customer's confirmation email already does.

#### 🟡 M99 — A customer's "Total Spent" drops when their paid order moves to Processing

`users/[id]/page.tsx:78` hard-codes PAID, SHIPPED and DELIVERED, omitting
PROCESSING, and keeps a local `statusColors` map missing the newer statuses.
**Fix:** use `src/lib/order-status.ts` for the list, labels and colours — this
is exactly the drift that shared module exists to prevent (**L80**) — and decide
explicitly how unpaid invoiced orders count.

#### 🟡 M100 — The lot edit page will edit one vector's lot under another vector

`vectors/[id]/lots/[lotId]/edit/page.tsx:42` loads vector and lot separately
and never checks `lot.vectorId === id`; the update and delete actions share the
gap. The sibling lot-files API route does check it. **Fix:** look the lot up
with `{ id: lotId, vectorId: id }`, `notFound()` otherwise, same condition in
every action. (Noted as open in the source review; given an ID here.)

#### 🟡 M101 — Uploads over 10 MB fail with "Failed to upload file" and no reason

`src/proxy.ts` matches the upload API routes, so Next 16 buffers the body and
cuts it at the default 10 MB `proxyClientMaxBodySize`; `request.formData()`
then parses a truncated body. Affects
`lots/[lotId]/files/new/upload-lot-file-form.tsx:25` and
`vectors/[id]/files/new/upload-vector-file-form.tsx:24`. A 25 MB sequencing
zip — a format the form lists as supported — fails every time. **Fix:** exclude
the upload routes from the proxy matcher or raise the limit, and check size in
the form with a real message.

#### 🟡 M102 — A new vector image goes live only halfway

`vectors/[id]/edit/page.tsx:104`: the upload route replaces the full-size image
immediately but never stores the thumbnail, which sits in a hidden field only
the "Save Changes" action writes. An admin who uploads a corrected map and
leaves sees the new map on the detail page and the old one in the catalogue and
cart. **Fix:** send and save the thumbnail in the same request as the image.

#### 🟡 M103 — The suggested lot number collides after any lot is deleted

`vectors/[id]/lots/new/page.tsx:58` suggests count + 1, `[vectorId, lotNumber]`
is unique, and the action does not catch the duplicate. Submitting the
prefilled value throws and loses the dates and notes entered. **Fix:** derive
from the highest existing number and return a readable message on collision.

#### 🟢 L104 — Every vector and strain name in an order links to a 404

`orders/[id]/page.tsx:22` builds `/admin/vectors/{id}` and
`/admin/strains/{id}`; only the `/edit` routes exist. **Fix:** append `/edit`.

#### 🟢 L105 — The Twilio test page crashes on any validation error

`twilio-test/twilio-test-client.tsx:244` renders `details` directly, but for
validation failures the API returns an array of `{field, message}`, which React
refuses to render. Typing `555.123.4567` replaces the page with an error
screen. **Fix:** format an array `details` as text, and add `maxLength={1600}`.

#### 🟢 L106 — The strain "Manage Lots" sidebar link is a 404

`components/admin/admin-sidebar.tsx:72` points at `/admin/strains/{id}/lots`;
`admin/strains/[id]` contains only `edit`. **Fix:** remove the link until strain
lot pages exist, or build them as the vector ones are.


#### 🟢 L80 — Shared modules are written and then not adopted
The pattern behind M74, H64 and much of L44.

| Helper | Intended scope | Actual |
|---|---|---|
| `lib/money.ts` | all currency formatting | 2 importers; `formatPrice` still declared 21 times, `formatDate` 17 times |
| `requireUserPage` | account page guards | 0 callers; 9 account pages use bare `auth()` |
| `order-status.ts` labels/colours | one status vocabulary | 5 copied colour maps elsewhere; `admin/users/[id]/page.tsx:78` hard-codes a 3-status array |
| `quote-notification.ts` `escapeHtml` | email escaping | private to that module; 3 other senders escape nothing |

`auth-guards.ts` is the counterexample and it held: every admin page, handler and Server Action goes through it with no drift. Copy that pattern — a convention entry in CLAUDE.md plus a test that asserts the helper is the only implementation.

Also still true and unchanged from L44: the genetic code table exists in 7 copies across `src/lib` and `worker/`, `parseExclusionPatterns` in 3 that have already diverged on whether they skip FASTA header lines, `translateDna` in 3, `new Resend(` in 7 with the same from-address fallback repeated each time, and 6 library modules with zero importers totalling roughly 1,850 lines.

---

## What's genuinely solid (keep it this way)

- **Server-authoritative pricing.** Product prices come from the DB and persisted totals are asserted against Stripe line items. *Shipping: the server-side quote and the hold are correct in code but have never executed — `SHIPSTATION_API_KEY` was never set, so every order to date took the carrier-unavailable branch (C61).*
- **Webhook integrity, as written.** Signature verification on the raw body, `payment_status` gate, processed-event table, conditional state transitions, refund/dispute/async-failure handling, and five `invoice.*` events — all inside one transaction. *Never exercised in production: `STRIPE_WEBHOOK_SECRET` was never set, so every delivery was rejected at the signature check (C61). H65 is a real gap in the logic itself.*
- **One authorization vocabulary, and it held.** `auth-guards.ts` is called by every admin action, page and handler, with no drift across 20 new admin pages; team sessions can never be admin; tests cover anonymous / user / admin / super-admin / team-login. *The single exception is `/api/account/profile` (M74).* This is the pattern the other shared modules failed to achieve (L80).
- **One identity vocabulary.** `normalizeEmail` on every create/match path; case-insensitive re-linking for legacy rows.
- **One visibility vocabulary.** `visibility.ts` predicates and `PURCHASED_ORDER_STATUSES` replace copied literals.
- **Bounded intake on the job queue.** Length cap, pattern grammar that cannot backtrack catastrophically, validated notification email, unguessable job ids, and a genuinely atomic claim. *The transform is fast — 376 ms at the maximum input (H69). But the patterns accepted are not the patterns enforced (H49), the writes after the claim are unguarded (H68), and "sanitized names" means control characters only, not HTML (H64).*
- **Deploy no longer silently destroys data**, and `npm run build` cannot touch a database.
- **Test suite exists and is fast:** 559 tests in 37 files, 0.66 s, with fixtures and a documented mocking pattern. *Blind spots: the worker is excluded from the run and the typecheck (L78), 22 of 38 API routes have no test, and `lib/path-to-protein.ts` has none despite being pure.*
- Unchanged from June: integer-cents money, private S3 with short-lived presigned URLs, strong random tokens, no raw SQL, strict TypeScript, clean secret hygiene, good security headers.

---

## Remediation roadmap

**Phase 0 — Make commerce work at all (do first; C61 gates the rest)**
- [x] C61 — `STRIPE_WEBHOOK_SECRET` and `SHIPSTATION_API_KEY` (web) and all four `TWIST_*` (worker) set 2026-12-01, and the worker's four now declared in `render.yaml` rather than dashboard-only
- [ ] C61 verification — place a live test order and confirm it reaches PAID on its own with a real shipping line. Nothing downstream of the webhook or the carrier is proven until this passes
- [ ] M42 remainder — decide whether production scoring moves off the Twist staging account; `env` is now explicit at every call site, so this is a one-line change plus the four unset `TWIST_PROD_*` values
- [x] C62 — `lib/address.ts` validates and normalises every address server-side; both forms render from the same tables; `isCaliforniaSale` resolves rather than string-matches — done 2026-12-01
- [ ] C62 follow-on — the invoice path reuses the stored order address, so it inherits the fix, but confirm against a live invoice once C61's verification order goes through
- [x] H63 — rate-limited per IP and per address; terms require a signed-in account, card checkout always establishes one — done 2026-12-01
- [x] H64 — `lib/mailer.ts` escapes at the boundary and checks the returned error; all seven senders migrated — done 2026-12-01
- [x] H65 — `paidAt`/`writtenOffAt` added and the `invoice.*` handlers widened; payment intent now recorded for invoice payments — done 2026-12-01
- [x] H67 — `clientIp` trusts only our own edge — done 2026-12-01
- [x] H66 — all three tables pruned, probe paths collapsed, rows normalised by `toRow` — done 2026-12-01

**Phase A — Finish production safety (blockers)**
- [ ] C4 — (recipe corrected per Astra A6) `pg_dump` and prove a restore; inspect the live schema and `_prisma_migrations`; generate the **baseline** as a diff **from an empty database to the verified production schema** (`prisma migrate diff --from-empty --to-url $PROD --script` → `migrations/<ts>_baseline/migration.sql`), reconcile or discard the three January files, `prisma migrate resolve --applied <baseline>`; any remaining difference between production and `schema.prisma` becomes a separate, reviewed migration; prove empty-DB replay and upgrade of a restored copy; only then `preDeployCommand` → `npx prisma migrate deploy`. Use backward-compatible schema changes across overlapping releases — a failed deploy does not roll the schema back.
- [ ] H37 — rate limiting + uniform `check-email`
- [ ] H39 — declare all env vars in `render.yaml`; add fail-fast `lib/env.ts` (closes L27)
- [ ] ~~H38 — optimizer in a `worker_threads` Worker with a deadline~~ Superseded by **H69**: add `AbortSignal.timeout()` to the eight `fetch` calls in `lib/twist.ts` and a `Promise.race` around `scoreTwist`. The optimizer itself is already bounded.
- [ ] H68 — give the worker a claim token; make the result and failure writes conditional on it
- [x] H58 — close the database's `0.0.0.0/0` inbound rule (Postgres-specific rule, not the workspace one); services already use the internal hostname — done 2026-12-01, declared as `ipAllowList` in `render.yaml`; verify with a StartupMessage probe, never `nc`
- [ ] ~~`src/proxy.ts` matcher on `/admin`, `/api/admin`, `/api/twist`~~ Demoted (Astra): authorization stays next to data access via the guard helpers; a blanket admin matcher would break the deliberately public file routes under `/api/admin/files`. Revisit only after those move to a public path.

**Phase B — Correctness and robustness**
- [ ] M44 — create the Stripe session first, or delete the order on failure; clear the cart on `/checkout/success`, not before redirect
- [ ] M19 — POST + confirmation for accept-invite and verify-email-change
- [ ] H15 — upload size limits and magic-byte checks; thumbnails to S3
- [ ] M40 — JSON-array storage for exclusion patterns
- [ ] L45 — validate cart storage
- [ ] ~~M17 — Stripe Tax~~ Superseded: `sales-tax.ts` documents why Stripe Tax was deliberately not used. The live defect is **C62**.
- [ ] M75 / M76 / M77 — void the invoice on cancel; honour the order's billing contact; stop rewriting `Order.total` after billing

**Phase C — Public site honesty (before any marketing push)**
- [ ] Codex 11 — implement or remove `/subscriptions`, `/services`, `/path-to-protein`
- [ ] Codex 12 — wire strain add-to-cart (persistence already exists) or show "Request availability"
- [ ] Codex 17 — ~~fixed legal revision dates~~ (done 2026-11-30: all three pages read `LEGAL_DOCUMENT_DATE` from `lib/site.ts`, set to the 1 Jan 2027 launch; `/privacy` had been computing it with `new Date()`); remove unverifiable claims; counsel review
- [ ] M24 remainder — `error.tsx`, `not-found.tsx`, `loading.tsx` (`sitemap.ts` and `robots.ts` done 2026-11-24); Codex 14/15
- [ ] M71 — correct the cookie registry's contents: real cookie name, real lifetime, and the two Auth.js cookies anonymous visitors receive
- [ ] M72 — decide and document sequence retention before the first customer paste

**Phase D — Cleanup**
- [ ] M41 — delete or relabel `SECURITY_README.md`
- [ ] M42 — gate debug tooling; required `env` in `lib/twist.ts`
- [ ] M43 — `select` on list pages, pagination, `Promise.all`, `maxPatternLength`, `revalidate`
- [ ] L44 / L80 — adopt `lib/money.ts` and `requireUserPage`; add `lib/genetic-code.ts` and one shared motif parser; delete the 6 zero-importer modules; move root scripts out of the compiled tree
- [ ] L78 — typecheck and test the worker
- [ ] L79 — collapse the four overlapping status documents to one owner each
- [ ] L25, L26, L28, M23

---

## Notes on scope

**Amended 2026-12-01.** The December pass queried no database, made no Stripe or ShipStation call, and drove no browser; claims about live production state, real Stripe event ordering and Render's `X-Forwarded-For` handling are reasoned from code and are flagged in place. One structural limitation is worth recording for whoever reviews this next: **the finder assigned to the job queue and the optimizers was terminated by Fable 5.2's safeguards on a `[bio]` classifier hit**, and the session's own turn was stopped at the same moment. H68, H69 and the H49 measurement exist only because the session switched to Opus. Treat the worker, the optimizers, `lib/path-to-protein.ts` and `lib/codon-optimization.ts` as unreviewable under that model, and a terminated finder as a coverage gap rather than a clean pass — a blocked agent fails loudly, but a model that quietly avoids a biology-adjacent file returns a report that looks complete.

This audit covers `company-site/` and the repo-root deploy configuration. It does not cover the scientific correctness of the optimizers beyond the input/validation seam (one offline-only discrepancy was noted in passing: `repeat-breaker.ts:528` counts never-active pairs as "fixed"). The public-site content findings are carried from the Codex review rather than re-derived. Severities assume the site is moving toward taking real payments.
