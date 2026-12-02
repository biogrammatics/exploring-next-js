/** Twist scoring error codes — returned in score_data.issues[].code */
export const TWIST_ERROR_CODES: Record<number, { message: string; category: string; fixable: boolean }> = {
  // General
  4000: { message: "General error", category: "general", fixable: false },
  4001: { message: "Problematic sequence", category: "general", fixable: false },
  4002: { message: "Repeats or extreme GC in highlighted region", category: "general", fixable: true },
  4003: { message: "Invalid sequence", category: "validation", fixable: false },
  4004: { message: "Sequence contains invalid character(s)", category: "validation", fixable: false },
  // Length
  4100: { message: "Invalid sequence length", category: "length", fixable: false },
  4101: { message: "Sequence is too short", category: "length", fixable: false },
  4102: { message: "Sequence is too long", category: "length", fixable: false },
  4103: { message: "Sequences >1,700bp elevate risk marginally — consider splitting", category: "length", fixable: false },
  4104: { message: "Sequences >3,100bp elevate risk — consider splitting", category: "length", fixable: false },
  // GC content
  4200: { message: "Invalid GC content", category: "gc", fixable: true },
  4201: { message: "Overall GC must be under 65% (under 60% optimal)", category: "gc", fixable: true },
  4202: { message: "Overall GC must be over 25%", category: "gc", fixable: true },
  4203: { message: "GC difference between highest/lowest 50bp windows exceeds 52%", category: "gc", fixable: true },
  // Secondary structure / repeats
  4300: { message: "Secondary structure issue", category: "repeats", fixable: true },
  4301: { message: "Hairpin detected", category: "repeats", fixable: true },
  4303: { message: "Long direct repeat (≥20bp) detected", category: "repeats", fixable: true },
  4304: { message: "Direct repeat with high Tm (>60°C) detected", category: "repeats", fixable: true },
  4305: { message: ">45% of sequence is small repeats (≥9bp) — vary codon usage", category: "repeats", fixable: true },
  4306: { message: "Long low-homology repeat region detected", category: "repeats", fixable: true },
  // Design / manufacturing
  4401: { message: "Cannot find acceptable split point for hierarchical design", category: "design", fixable: false },
  4402: { message: "Unable to synthesize as-is — try codon optimization or splitting", category: "design", fixable: true },
  4403: { message: "Cannot find acceptable split point for hierarchical design", category: "design", fixable: false },
  4404: { message: "Fragment sizes <300bp — retry with fewer fragments", category: "design", fixable: false },
  4405: { message: "Fragment sizes >1,800bp — retry with more fragments", category: "design", fixable: false },
  // Sequence content
  4501: { message: "His tag with ≥5 identical codons — vary codons (e.g. CAT CAC CAT)", category: "codons", fixable: true },
  4502: { message: "CpG multimeric segment ≥14bp — break up low-complexity region", category: "codons", fixable: true },
  4503: { message: "Long homopolymer stretch — break up", category: "codons", fixable: true },
  4504: { message: "Contains Gateway cloning att site(s)", category: "forbidden", fixable: false },
  4505: { message: "Contains impermissible sequences (manufacturing/QC)", category: "forbidden", fixable: false },
  4506: { message: "Clonal gene has high homology to CCDB", category: "forbidden", fixable: false },
  4507: { message: "Restriction site of methylation-sensitive enzyme overlaps methylation site", category: "forbidden", fixable: false },
  4508: { message: "Unable to design primers — increase GC in first/last 60bp", category: "design", fixable: true },
  // Fragment design
  5001: { message: "Unable to split fragment for synthesis", category: "design", fixable: false },
  5002: { message: "Fragment design exception", category: "design", fixable: false },
};

const TWIST_API_BASE_URL =
  process.env.TWIST_API_BASE_URL ||
  "https://twist-api.twistbioscience-staging.com";
const TWIST_API_EMAIL =
  process.env.TWIST_API_EMAIL || "twist.sandbox@biogrammatics.com";

/**
 * Which Twist account to talk to.
 *
 * The sandbox has never placed an order, so /orders/ correctly returns an
 * empty array there. Reaching real order history means production
 * credentials, which are a separate set of env vars.
 */
export type TwistEnv = "staging" | "production";

/**
 * Which Twist account a call goes to.
 *
 * `env` is deliberately REQUIRED on every exported function here. It used to
 * default to "staging", so the production worker scored every customer job
 * against the staging account by inheriting a default written for the admin
 * debug pages — a production behaviour that no call site stated and no diff
 * would reveal (AUDIT M42, C61). Callers must now name the account.
 */
export function envConfig(env: TwistEnv) {
  if (env === "production") {
    return {
      baseUrl:
        process.env.TWIST_PROD_API_BASE_URL ||
        "https://twist-api.twistbioscience.com",
      email:
        process.env.TWIST_PROD_API_EMAIL || "twist.production@biogrammatics.com",
      authToken: process.env.TWIST_PROD_AUTH_TOKEN,
      endUserToken: process.env.TWIST_PROD_END_USER_TOKEN,
    };
  }
  return {
    baseUrl: TWIST_API_BASE_URL,
    email: TWIST_API_EMAIL,
    authToken: process.env.TWIST_AUTH_TOKEN,
    endUserToken: process.env.TWIST_END_USER_TOKEN,
  };
}

function getHeaders(env: TwistEnv): Record<string, string> {
  const { authToken, endUserToken } = envConfig(env);

  if (!authToken || !endUserToken) {
    throw new Error(
      env === "production"
        ? "TWIST_PROD_AUTH_TOKEN and TWIST_PROD_END_USER_TOKEN must be set"
        : "TWIST_AUTH_TOKEN and TWIST_END_USER_TOKEN must be set"
    );
  }

  return {
    Authorization: authToken,
    "X-End-User-Token": endUserToken,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
}

/**
 * Orders are scoped to the user in the path. Custom vectors were shared
 * across accounts, but historical orders were placed under
 * twist@biogrammatics.com through the web UI -- so whether they are visible
 * to the API account is an open question, and the email is overridable to
 * find out.
 */
function userPath(
  path: string,
  env: TwistEnv,
  emailOverride?: string
): string {
  const { baseUrl, email } = envConfig(env);
  return `${baseUrl}/v1/users/${encodeURIComponent(emailOverride || email)}${path}`;
}

async function parseResponse(res: Response) {
  const text = await res.text();
  try {
    return { status: res.status, data: JSON.parse(text) };
  } catch {
    return { status: res.status, data: { rawBody: text || "(empty response)" } };
  }
}

/** Step 0: Test connectivity — GET user profile */
export async function testConnection(env: TwistEnv) {
  const res = await fetch(userPath("/", env), { headers: getHeaders(env) });
  const parsed = await parseResponse(res);
  return {
    ...parsed,
    config: {
      email: TWIST_API_EMAIL,
      baseUrl: TWIST_API_BASE_URL,
      emailSource: process.env.TWIST_API_EMAIL ? "env" : "fallback",
    },
  };
}

/**
 * Probe for order-related endpoints.
 *
 * The documented integration covers design-time scoring only (vectors,
 * constructs, describe). Whether the API also exposes order history,
 * quotes or shipments is undocumented -- Twist's marketing describes the
 * API as design + order placement, and does not mention retrieval.
 *
 * Every known endpoint follows /v1/users/{email}/<resource>/, so probing is
 * cheap: read-only GETs against candidate resource names. 404 means the
 * resource does not exist; 200 means it does; 401/403 means the credentials
 * or IP whitelist are the problem rather than the path.
 *
 * Run from Render -- Twist whitelists Render's IPs, not a local machine.
 */
export async function probeOrderEndpoints(
  env: TwistEnv,
  emailOverride?: string
) {
  const candidates = [
    "/orders/",
    "/quotes/",
    "/shipments/",
    "/order_items/",
    "/carts/",
    "/invoices/",
    "/constructs/",
  ];

  const results = await Promise.all(
    candidates.map(async (path) => {
      try {
        const res = await fetch(userPath(path, env, emailOverride), {
          headers: getHeaders(env),
        });
        const text = await res.text();
        let shape: string;
        try {
          const parsed = JSON.parse(text);
          shape = Array.isArray(parsed)
            ? `array[${parsed.length}] keys=${Object.keys(parsed[0] ?? {}).slice(0, 12).join(",")}`
            : `object keys=${Object.keys(parsed).slice(0, 12).join(",")}`;
        } catch {
          shape = text.slice(0, 120) || "(empty)";
        }
        return { path, status: res.status, shape };
      } catch (error) {
        return {
          path,
          status: 0,
          shape: error instanceof Error ? error.message : "fetch failed",
        };
      }
    })
  );

  const { baseUrl, email } = envConfig(env);
  return {
    probedAt: new Date().toISOString(),
    baseUrl,
    email: emailOverride || email,
    env,
    results,
  };
}

/**
 * Fetch any resource under /v1/users/{email}/.
 *
 * Order retrieval is undocumented, so the resource name is a parameter rather
 * than hard-coded: probeOrderEndpoints() finds what exists, this fetches it,
 * and neither needs a redeploy to try a different guess.
 *
 * The path is constrained to a plain resource path -- no scheme, host, dot
 * segments or query string -- so it cannot be pointed at another origin.
 */
export async function getUserResource(
  resourcePath: string,
  env: TwistEnv,
  query?: string,
  emailOverride?: string
) {
  const clean = resourcePath.replace(/^\/+/, "");
  if (!/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\/?$/.test(clean)) {
    return {
      status: 400,
      data: { error: `Invalid resource path: ${resourcePath}` },
    };
  }
  const suffix = query ? `?${new URLSearchParams(query).toString()}` : "";
  const res = await fetch(userPath(`/${clean}${suffix}`, env, emailOverride), {
    headers: getHeaders(env),
  });
  const parsed = await parseResponse(res);
  const { baseUrl, email } = envConfig(env);
  return {
    ...parsed,
    config: { email: emailOverride || email, baseUrl, emailSource: env },
  };
}

/** Step 1: Get available vectors and insertion points */
export async function getVectors(env: TwistEnv) {
  const res = await fetch(userPath("/vectors/", env), {
    headers: getHeaders(env),
  });
  return parseResponse(res);
}

/** Step 2a: Create a cloned gene construct (into a vector) */
export async function createClonedConstruct(
  body: {
    sequences: string[];
    name: string;
    insertion_point_mes_uid: string;
    vector_mes_uid: string;
  },
  env: TwistEnv
) {
  const res = await fetch(userPath("/constructs/", env), {
    method: "POST",
    headers: getHeaders(env),
    body: JSON.stringify({
      type: "CLONED_GENE",
      adapters_on: true,
      ...body,
    }),
  });
  return parseResponse(res);
}

/** Step 2b: Create a fragment construct (no vector) */
export async function createFragmentConstruct(
  body: {
    sequences: string[];
    name: string;
  },
  env: TwistEnv
) {
  const res = await fetch(userPath("/constructs/", env), {
    method: "POST",
    headers: getHeaders(env),
    body: JSON.stringify({
      type: "NON_CLONED_GENE",
      adapters_on: true,
      ...body,
    }),
  });
  return parseResponse(res);
}

/** Step 2: Create a construct — dispatches to cloned or fragment */
export async function createConstruct(
  body: {
    sequences: string[];
    name: string;
    type?: string;
    insertion_point_mes_uid?: string;
    vector_mes_uid?: string;
  },
  env: TwistEnv
) {
  if (body.type === "NON_CLONED_GENE") {
    return createFragmentConstruct(
      { sequences: body.sequences, name: body.name },
      env
    );
  }
  return createClonedConstruct(
    {
      sequences: body.sequences,
      name: body.name,
      insertion_point_mes_uid: body.insertion_point_mes_uid || "",
      vector_mes_uid: body.vector_mes_uid || "",
    },
    env
  );
}

/** Step 3: Score/describe a construct by ID (triggers scoring) */
export async function describeConstruct(constructId: string, env: TwistEnv) {
  const res = await fetch(
    userPath(
      `/constructs/describe/?id__in=${encodeURIComponent(constructId)}`,
      env
    ),
    { headers: getHeaders(env) }
  );
  return parseResponse(res);
}

/** Step 4: Get a construct by ID (to read updated score after describe) */
export async function getConstruct(constructId: string, env: TwistEnv) {
  const res = await fetch(
    userPath(`/constructs/?id__in=${encodeURIComponent(constructId)}`, env),
    { headers: getHeaders(env) }
  );
  return parseResponse(res);
}
