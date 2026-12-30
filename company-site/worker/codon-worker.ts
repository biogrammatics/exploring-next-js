/**
 * Codon Optimization Background Worker
 *
 * This worker polls the database for pending codon optimization jobs
 * and processes them using DP optimization (primary) with beam search fallback.
 * It runs as a separate service on Render.
 *
 * Usage: npx tsx worker/codon-worker.ts
 */

import * as fs from "fs";
import * as path from "path";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PrismaClient } = require("../src/generated/prisma/client");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PrismaPg } = require("@prisma/adapter-pg");

// Import both optimizers (DP primary, beam search fallback)
import {
  DPCodonOptimizer,
  type NinemerScores,
  type DPOptimizationResult,
} from "../src/lib/dp-optimizer";
import {
  NinemerBeamSearchOptimizer,
  type OptimizationResult,
} from "../src/lib/beam-search-optimizer";

// Twist API for synthesizability scoring
import {
  createClonedConstruct,
  describeConstruct,
  type TwistEnv,
} from "../src/lib/twist";
import { escapeHtml, sendEmail } from "../src/lib/mailer";
import { terminateOrf } from "../src/lib/codon-optimization";

/**
 * Which Twist account production scoring runs against.
 *
 * Stated here rather than inherited: until 2026-12-01 every exported function
 * in lib/twist.ts defaulted to "staging", so the worker scored real customer
 * jobs against the sandbox because nothing said otherwise (AUDIT M42). That
 * is still the behaviour — this constant preserves it — but it is now a
 * visible, reviewable line rather than a default parameter written for the
 * admin debug pages.
 *
 * To move production scoring to the real account: change this to
 * "production" AND set TWIST_PROD_AUTH_TOKEN and TWIST_PROD_END_USER_TOKEN on
 * the worker service, which are declared in render.yaml but currently unset.
 * getHeaders() throws if they are missing, so a half-done switch fails loudly
 * on the first job rather than scoring against the wrong account.
 */
const TWIST_ENV: TwistEnv = "staging";

// pTwist PIC9 vector — hardcoded for Twist scoring
const TWIST_VECTOR_MES_UID = "VEC_62fbf2c33348020007daf7e2"; // pJAN
const TWIST_INSERTION_POINT_MES_UID = "494e5353-62fb-f312-26e7-7b000a794384"; // Bsa I


// Initialize clients
const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter });

// Configuration
const POLL_INTERVAL_MS = 5000; // 5 seconds
const BEAM_WIDTH = 100;
// A PROCESSING job older than this is assumed orphaned (worker crashed or was
// killed mid-job) and is returned to the queue.
const STALE_JOB_MS = 30 * 60 * 1000; // 30 minutes
const STALE_SWEEP_EVERY_POLLS = 60; // ~5 minutes at the default poll interval
const SHUTDOWN_GRACE_MS = 60 * 1000;

// Set by SIGTERM/SIGINT; the main loop exits after the current job finishes.
let shuttingDown = false;

// Global optimizer instances (loaded once at startup)
let dpOptimizer: DPCodonOptimizer | null = null;
let beamOptimizer: NinemerBeamSearchOptimizer | null = null;

// ============================================================================
// DATA LOADING
// ============================================================================

function loadOptimizers(): void {
  const dataDir = path.join(__dirname, "..", "data", "codon-optimization");

  // Load 9-mer scoring matrix
  console.log(`[${new Date().toISOString()}] Loading 9-mer scoring matrix...`);
  const scoresPath = path.join(dataDir, "ninemer_scores.json");
  const scoresData = JSON.parse(fs.readFileSync(scoresPath, "utf-8"));
  const ninemerScores: NinemerScores = scoresData.ninemer_scores;
  console.log(
    `[${new Date().toISOString()}] Loaded ${Object.keys(ninemerScores).length} amino acid triplets`
  );

  // Load universal exclusion patterns
  const exclusionsPath = path.join(dataDir, "exclusions.txt");
  const exclusionPatterns = fs.readFileSync(exclusionsPath, "utf-8");

  // Initialize DP optimizer (primary)
  dpOptimizer = new DPCodonOptimizer(ninemerScores, {
    beamWidth: BEAM_WIDTH,
    exclusionPatterns,
    enforceUniqueSixmers: true,
    enforceHomopolymerDiversity: true,
  });

  // Initialize beam search optimizer (fallback)
  beamOptimizer = new NinemerBeamSearchOptimizer(ninemerScores, {
    beamWidth: BEAM_WIDTH,
    exclusionPatterns,
    enforceUniqueSixmers: true,
    enforceHomopolymerDiversity: true,
  });
}

// ============================================================================
// PROTEIN SEQUENCE PREPROCESSING
// ============================================================================

/**
 * Preprocess protein sequence: handle ambiguous amino acids and validate
 */
function preprocessProteinSequence(sequence: string): {
  success: boolean;
  processedSequence?: string;
  error?: string;
} {
  // Remove whitespace and convert to uppercase
  let processed = sequence.replace(/\s/g, "").toUpperCase();

  // The API strips a single trailing stop codon before storing, but jobs
  // queued before that change may still carry one. Tolerate it here too.
  if (processed.endsWith("*")) {
    processed = processed.slice(0, -1);
  }

  // Strict alphabet: the 20 standard amino acids only. The API already
  // enforces this; here it is a last line of defence for jobs queued before
  // that rule existed. We never substitute or randomise a residue — that
  // would change the protein the customer asked for.
  const STANDARD = "ACDEFGHIKLMNPQRSTVWY";
  for (let i = 0; i < processed.length; i++) {
    const aa = processed[i];
    if (!STANDARD.includes(aa)) {
      return {
        success: false,
        error: `Unsupported character "${aa}" at position ${i + 1}. Only the 20 standard amino acids (${STANDARD}) and an optional final * are accepted; ambiguity codes (B, Z, J, X) and U/O must be resolved by the submitter.`,
      };
    }
  }

  return {
    success: true,
    processedSequence: processed,
  };
}

/**
 * Perform codon optimization using DP (primary) with beam search fallback.
 * Accepts optional per-job exclusion patterns for restriction enzyme sites.
 */
function optimizeCodon(
  proteinSequence: string,
  additionalExclusionPatterns?: string
): DPOptimizationResult | OptimizationResult {
  if (!dpOptimizer || !beamOptimizer) {
    return { success: false, error: "Optimizers not initialized" };
  }

  // Preprocess the sequence
  const preprocessed = preprocessProteinSequence(proteinSequence);
  if (!preprocessed.success || !preprocessed.processedSequence) {
    return { success: false, error: preprocessed.error };
  }

  // Try DP optimizer first (primary)
  const dpResult = dpOptimizer.optimize(
    preprocessed.processedSequence,
    additionalExclusionPatterns
  );

  if (dpResult.success) {
    return dpResult;
  }

  // Fallback to beam search if DP fails
  console.log(
    `[${new Date().toISOString()}] DP optimizer failed, falling back to beam search: ${dpResult.error}`
  );
  return beamOptimizer.optimize(
    preprocessed.processedSequence,
    additionalExclusionPatterns
  );
}

// ============================================================================
// EMAIL TEMPLATES
// ============================================================================

function getCompletionEmailHtml(
  jobId: string,
  proteinName: string | null,
  baseUrl: string,
  score?: number,
  elapsedMs?: number
): string {
  const jobUrl = `${baseUrl}/codon-optimization?job=${jobId}`;
  const scoreInfo =
    score !== undefined ? `<p style="color: #6b7280; font-size: 14px;">Optimization score: ${score.toLocaleString()}</p>` : "";
  const timeInfo =
    elapsedMs !== undefined
      ? `<p style="color: #6b7280; font-size: 14px;">Processing time: ${(elapsedMs / 1000).toFixed(1)}s</p>`
      : "";

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background: linear-gradient(135deg, #1e40af 0%, #3b82f6 100%); padding: 30px; border-radius: 10px 10px 0 0; text-align: center;">
    <h1 style="color: white; margin: 0; font-size: 24px;">BioGrammatics</h1>
  </div>

  <div style="background: #ffffff; padding: 30px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 10px 10px;">
    <h2 style="color: #1f2937; margin-top: 0;">Codon Optimization Complete!</h2>

    <p style="color: #4b5563;">
      Your codon optimization job${proteinName ? ` for <strong>${escapeHtml(proteinName)}</strong>` : ""} has been completed successfully.
    </p>

    ${scoreInfo}
    ${timeInfo}

    <div style="text-align: center; margin: 30px 0;">
      <a href="${jobUrl}" style="display: inline-block; background: #16a34a; color: white; text-decoration: none; padding: 14px 30px; border-radius: 6px; font-weight: 600; font-size: 16px;">
        View Results
      </a>
    </div>

    <p style="color: #6b7280; font-size: 14px;">
      Click the button above to view and download your optimized DNA sequence.
    </p>

    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 25px 0;">

    <p style="color: #9ca3af; font-size: 12px;">
      If the button doesn't work, copy and paste this link into your browser:<br>
      <a href="${jobUrl}" style="color: #6b7280; word-break: break-all;">${jobUrl}</a>
    </p>
  </div>

  <div style="text-align: center; padding: 20px; color: #9ca3af; font-size: 12px;">
    <p style="margin: 0;">
      BioGrammatics, Inc.<br>
      Protein Expression Experts
    </p>
  </div>
</body>
</html>
`;
}

function getCompletionEmailText(
  jobId: string,
  proteinName: string | null,
  baseUrl: string
): string {
  const jobUrl = `${baseUrl}/codon-optimization?job=${jobId}`;

  return `Codon Optimization Complete - BioGrammatics

Your codon optimization job${proteinName ? ` for ${proteinName}` : ""} has been completed successfully.

View your results: ${jobUrl}

Click the link above to view and download your optimized DNA sequence.

---

BioGrammatics, Inc.
Protein Expression Experts
`;
}

function getFailureEmailHtml(
  jobId: string,
  proteinName: string | null,
  errorMessage: string,
  baseUrl: string
): string {
  const jobUrl = `${baseUrl}/codon-optimization?job=${jobId}`;

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background: linear-gradient(135deg, #dc2626 0%, #ef4444 100%); padding: 30px; border-radius: 10px 10px 0 0; text-align: center;">
    <h1 style="color: white; margin: 0; font-size: 24px;">BioGrammatics</h1>
  </div>

  <div style="background: #ffffff; padding: 30px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 10px 10px;">
    <h2 style="color: #1f2937; margin-top: 0;">Codon Optimization Failed</h2>

    <p style="color: #4b5563;">
      Unfortunately, your codon optimization job${proteinName ? ` for <strong>${escapeHtml(proteinName)}</strong>` : ""} encountered an error.
    </p>

    <div style="background: #fef2f2; border: 1px solid #fecaca; border-radius: 6px; padding: 15px; margin: 20px 0;">
      <p style="color: #991b1b; margin: 0; font-size: 14px;">
        <strong>Error:</strong> ${escapeHtml(errorMessage)}
      </p>
    </div>

    <p style="color: #6b7280; font-size: 14px;">
      Please check your protein sequence and try again. If the problem persists, contact support.
    </p>

    <div style="text-align: center; margin: 30px 0;">
      <a href="${jobUrl}" style="display: inline-block; background: #6b7280; color: white; text-decoration: none; padding: 14px 30px; border-radius: 6px; font-weight: 600; font-size: 16px;">
        View Job Details
      </a>
    </div>
  </div>

  <div style="text-align: center; padding: 20px; color: #9ca3af; font-size: 12px;">
    <p style="margin: 0;">
      BioGrammatics, Inc.<br>
      Protein Expression Experts
    </p>
  </div>
</body>
</html>
`;
}

function getFailureEmailText(
  jobId: string,
  proteinName: string | null,
  errorMessage: string,
  baseUrl: string
): string {
  const jobUrl = `${baseUrl}/codon-optimization?job=${jobId}`;

  return `Codon Optimization Failed - BioGrammatics

Unfortunately, your codon optimization job${proteinName ? ` for ${proteinName}` : ""} encountered an error.

Error: ${errorMessage}

Please check your protein sequence and try again. If the problem persists, contact support.

View job details: ${jobUrl}

---

BioGrammatics, Inc.
Protein Expression Experts
`;
}

// ============================================================================
// TWIST SYNTHESIZABILITY SCORING
// ============================================================================

/**
 * Score a DNA sequence on Twist Bioscience for synthesizability.
 *
 * Takes the sequence ALREADY TERMINATED — the same bases that will be stored
 * and delivered. It used to append its own TAA to a local copy, so the
 * "buildable" verdict was computed on a sequence 3 bp longer than the one the
 * customer received, and the delivered CDS had no terminator at all.
 * Returns null fields if the Twist API is unavailable — non-fatal.
 */
async function scoreTwist(
  dnaSequence: string,
  jobId: string,
  proteinName: string | null
): Promise<{
  twistScore: string | null;
  twistDifficulty: string | null;
  twistErrors: string | null;
}> {
  try {
    const constructName = proteinName || `opt_${jobId.slice(-8)}`;

    console.log(
      `[${new Date().toISOString()}] Scoring job ${jobId} on Twist (${dnaSequence.length}bp, terminated)`
    );

    // Create a cloned gene construct into pTwist PIC9 vector
    const createResult = await createClonedConstruct(
      {
        sequences: [dnaSequence],
        name: constructName,
        vector_mes_uid: TWIST_VECTOR_MES_UID,
        insertion_point_mes_uid: TWIST_INSERTION_POINT_MES_UID,
      },
      TWIST_ENV
    );

    if (createResult.status < 200 || createResult.status >= 300) {
      console.log(
        `[${new Date().toISOString()}] Twist construct creation failed for job ${jobId}: HTTP ${createResult.status}`
      );
      return { twistScore: null, twistDifficulty: null, twistErrors: null };
    }

    // Twist returns a single object, not a results array
    const constructId = createResult.data?.id;
    if (!constructId) {
      console.log(
        `[${new Date().toISOString()}] No construct ID returned from Twist for job ${jobId}: ${JSON.stringify(createResult.data).slice(0, 500)}`
      );
      return { twistScore: null, twistDifficulty: null, twistErrors: null };
    }

    console.log(
      `[${new Date().toISOString()}] Twist construct created for job ${jobId}: ${constructId}`
    );

    // Poll describe endpoint until Twist finishes scoring (up to 30s)
    // Describe both triggers and returns scoring — but may need multiple calls
    const MAX_POLL_ATTEMPTS = 6;
    const POLL_INTERVAL = 5000; // 5 seconds between polls
    let scoredData = null;

    for (let attempt = 1; attempt <= MAX_POLL_ATTEMPTS; attempt++) {
      const describeResult = await describeConstruct(
        String(constructId),
        TWIST_ENV
      );

      if (describeResult.status < 200 || describeResult.status >= 300) {
        console.log(
          `[${new Date().toISOString()}] Twist describe failed for job ${jobId}: HTTP ${describeResult.status}`
        );
        return { twistScore: null, twistDifficulty: null, twistErrors: null };
      }

      const describeData = Array.isArray(describeResult.data)
        ? describeResult.data[0]
        : describeResult.data;

      console.log(
        `[${new Date().toISOString()}] Twist describe ${attempt}/${MAX_POLL_ATTEMPTS} for job ${jobId}: scored=${describeData?.scored}, score=${describeData?.score}, difficulty=${describeData?.score_data?.difficulty}`
      );

      if (describeData?.scored === true && describeData?.score !== "NOT_SCORED") {
        scoredData = describeData;
        break;
      }

      // Wait before next attempt
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL));
    }

    if (!scoredData) {
      console.log(
        `[${new Date().toISOString()}] Twist scoring timed out for job ${jobId} after ${MAX_POLL_ATTEMPTS} attempts`
      );
      return { twistScore: null, twistDifficulty: null, twistErrors: null };
    }

    const issues = scoredData?.score_data?.issues || [];
    const twistScore = scoredData?.score || null;
    const twistDifficulty = scoredData?.score_data?.difficulty || null;

    console.log(
      `[${new Date().toISOString()}] Twist score for job ${jobId}: ${twistScore} (${twistDifficulty}), ${issues.length} issue(s)`
    );

    return {
      twistScore,
      twistDifficulty,
      twistErrors: issues.length > 0 ? JSON.stringify(issues) : null,
    };
  } catch (err) {
    console.log(
      `[${new Date().toISOString()}] Twist scoring error for job ${jobId}:`,
      err instanceof Error ? err.message : err
    );
    return { twistScore: null, twistDifficulty: null, twistErrors: null };
  }
}

// ============================================================================
// WORKER LOGIC
// ============================================================================

/**
 * Atomically claim a PENDING job. Returns false if another worker got there
 * first (the conditional updateMany matched zero rows).
 */
async function claimJob(jobId: string): Promise<boolean> {
  const { count } = await prisma.codonOptimizationJob.updateMany({
    where: { id: jobId, status: "PENDING" },
    data: { status: "PROCESSING", startedAt: new Date() },
  });
  return count === 1;
}

/**
 * Return orphaned PROCESSING jobs (worker died mid-job) to the queue.
 */
async function requeueStaleJobs(): Promise<void> {
  try {
    const { count } = await prisma.codonOptimizationJob.updateMany({
      where: {
        status: "PROCESSING",
        startedAt: { lt: new Date(Date.now() - STALE_JOB_MS) },
      },
      data: { status: "PENDING", startedAt: null },
    });
    if (count > 0) {
      console.log(
        `[${new Date().toISOString()}] Requeued ${count} stale PROCESSING job(s) older than ${STALE_JOB_MS / 60000} min`
      );
    }
  } catch (error) {
    console.error(
      `[${new Date().toISOString()}] Error sweeping stale jobs:`,
      error
    );
  }
}

async function processJob(jobId: string): Promise<void> {
  // Claim first; if another worker instance won the race, skip silently.
  if (!(await claimJob(jobId))) {
    console.log(
      `[${new Date().toISOString()}] Job ${jobId} already claimed by another worker, skipping`
    );
    return;
  }

  console.log(`[${new Date().toISOString()}] Processing job: ${jobId}`);

  try {
    const job = await prisma.codonOptimizationJob.findUniqueOrThrow({
      where: { id: jobId },
    });

    // Build per-job exclusion patterns from stored patterns
    // excludedEnzymeNames now contains raw DNA patterns (e.g., "GGTCTC,GAGACC")
    let additionalExclusionPatterns: string | undefined;
    if (job.excludedEnzymeNames) {
      const patterns = job.excludedEnzymeNames.split(",");
      additionalExclusionPatterns = patterns
        .map((p) => p.trim())
        .filter((p) => p.length > 0)
        .join("\n");
    }

    // Perform codon optimization
    const result = optimizeCodon(
      job.proteinSequence,
      additionalExclusionPatterns
    );

    if (result.success && result.dnaSequence) {
      // Terminate the ORF here, once, so one sequence is scored, stored and
      // delivered.
      //
      // `validateProteinSequence` strips the customer's own trailing `*` on
      // the explicit promise that "the worker adds its own terminator"
      // (lib/codon-optimization.ts). That terminator only ever existed on a
      // local copy inside scoreTwist, so the sequence persisted below — the
      // one the customer downloads — had no stop codon and read through into
      // whatever followed it in the vector.
      const deliveredSequence = terminateOrf(result.dnaSequence);

      // Score on Twist for synthesizability (non-fatal if Twist is unavailable)
      const { twistScore, twistDifficulty, twistErrors } = await scoreTwist(
        deliveredSequence,
        jobId,
        job.proteinName
      );

      // Update job with results
      await prisma.codonOptimizationJob.update({
        where: { id: jobId },
        data: {
          status: "COMPLETED",
          dnaSequence: deliveredSequence,
          twistScore,
          twistDifficulty,
          twistErrors,
          completedAt: new Date(),
        },
      });

      console.log(
        `[${new Date().toISOString()}] Job ${jobId} completed successfully (score: ${result.score}, time: ${result.elapsedMs}ms)`
      );

      // Send notification email if requested
      if (job.notificationEmail) {
        await sendNotificationEmail(
          jobId,
          job.proteinName,
          job.notificationEmail,
          true,
          undefined,
          result.score,
          result.elapsedMs
        );
      }
    } else {
      throw new Error(result.error || "Unknown optimization error");
    }
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : "Unknown error";
    console.error(
      `[${new Date().toISOString()}] Job ${jobId} failed:`,
      errorMessage
    );

    // Get job for notification email
    const job = await prisma.codonOptimizationJob.findUnique({
      where: { id: jobId },
    });

    // Update job with error
    await prisma.codonOptimizationJob.update({
      where: { id: jobId },
      data: {
        status: "FAILED",
        errorMessage,
        completedAt: new Date(),
      },
    });

    // Send failure notification if email was provided
    if (job?.notificationEmail) {
      await sendNotificationEmail(
        jobId,
        job.proteinName,
        job.notificationEmail,
        false,
        errorMessage
      );
    }
  }
}

async function sendNotificationEmail(
  jobId: string,
  proteinName: string | null,
  email: string,
  success: boolean,
  errorMessage?: string,
  score?: number,
  elapsedMs?: number
): Promise<void> {
  const baseUrl =
    process.env.NEXTAUTH_URL || "https://beta.biogrammatics.com";
  try {
    // proteinName comes from the public submission and reaches both the
    // subject and the body. The HTML builders escape it (AUDIT H64); a
    // subject line is not markup, so it goes through as typed.
    const result = success
      ? await sendEmail({
          to: email,
          subject: `Codon Optimization Complete${proteinName ? `: ${proteinName}` : ""}`,
          html: getCompletionEmailHtml(jobId, proteinName, baseUrl, score, elapsedMs),
          text: getCompletionEmailText(jobId, proteinName, baseUrl),
          context: `job ${jobId}`,
        })
      : await sendEmail({
          to: email,
          subject: `Codon Optimization Failed${proteinName ? `: ${proteinName}` : ""}`,
          html: getFailureEmailHtml(
            jobId,
            proteinName,
            errorMessage || "Unknown error",
            baseUrl
          ),
          text: getFailureEmailText(
            jobId,
            proteinName,
            errorMessage || "Unknown error",
            baseUrl
          ),
          context: `job ${jobId}`,
        });

    // Do not claim a notification that did not go out. sendEmail reports a
    // rejected send rather than letting it pass as success, so stamping
    // emailSentAt here would otherwise record a message nobody received.
    if (!result.sent) return;

    // Mark email as sent
    await prisma.codonOptimizationJob.update({
      where: { id: jobId },
      data: { emailSentAt: new Date() },
    });

    console.log(
      `[${new Date().toISOString()}] Notification email sent for job ${jobId}`
    );
  } catch (error) {
    console.error(
      `[${new Date().toISOString()}] Failed to send notification email for job ${jobId}:`,
      error
    );
  }
}

async function pollForJobs(): Promise<void> {
  try {
    // Find the next pending job
    const pendingJob = await prisma.codonOptimizationJob.findFirst({
      where: { status: "PENDING" },
      orderBy: { createdAt: "asc" },
    });

    if (pendingJob) {
      await processJob(pendingJob.id);
    }
  } catch (error) {
    console.error(
      `[${new Date().toISOString()}] Error polling for jobs:`,
      error
    );
  }
}

async function main(): Promise<void> {
  console.log(`[${new Date().toISOString()}] Codon optimization worker started`);
  console.log(`[${new Date().toISOString()}] Poll interval: ${POLL_INTERVAL_MS}ms`);
  console.log(`[${new Date().toISOString()}] Beam width: ${BEAM_WIDTH}`);

  // Load both optimizers on startup
  loadOptimizers();
  console.log(`[${new Date().toISOString()}] Optimizers initialized (DP primary, beam search fallback)`);

  // Recover anything a previous instance left half-finished
  await requeueStaleJobs();

  // Main loop
  let polls = 0;
  while (!shuttingDown) {
    await pollForJobs();
    if (shuttingDown) break;
    polls += 1;
    if (polls % STALE_SWEEP_EVERY_POLLS === 0) {
      await requeueStaleJobs();
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  console.log(`[${new Date().toISOString()}] Worker loop exited, disconnecting`);
  await prisma.$disconnect();
  process.exit(0);
}

// Handle graceful shutdown: let the in-flight job finish (the main loop checks
// the flag), but hard-exit if it does not wrap up within the grace period.
function requestShutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(
    `[${new Date().toISOString()}] Received ${signal}, finishing current job then shutting down (hard exit in ${SHUTDOWN_GRACE_MS / 1000}s)...`
  );
  const timer = setTimeout(async () => {
    console.error(
      `[${new Date().toISOString()}] Shutdown grace period elapsed, exiting now`
    );
    try {
      await prisma.$disconnect();
    } finally {
      process.exit(1);
    }
  }, SHUTDOWN_GRACE_MS);
  timer.unref();
}

process.on("SIGTERM", () => requestShutdown("SIGTERM"));
process.on("SIGINT", () => requestShutdown("SIGINT"));

// Start the worker
main().catch((error) => {
  console.error("Worker failed:", error);
  process.exit(1);
});
