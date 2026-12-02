import type { RequestChannel } from "@/generated/prisma/client";
import { PRIVATE_PATH_PREFIXES } from "@/lib/site";

/**
 * Classifying a request into a traffic channel.
 *
 * Pure, and separate from the writer, because this is the part with judgment
 * in it — the part worth testing and worth arguing about. The writer is
 * plumbing.
 *
 * Two ordering rules below are load-bearing rather than stylistic, and both
 * are easy to break by tidying the lists:
 *
 *   - AI crawlers are matched before search crawlers, because "applebot" is a
 *     substring of "Applebot-Extended". Reverse them and Apple's AI crawler is
 *     silently counted as a search crawler.
 *   - AI referrers are matched before search referrers, because
 *     gemini.google.com and bard.google.com are Google hosts. Reverse them and
 *     every Gemini referral is filed under search.
 */

export interface RequestFacts {
  /** Raw User-Agent header, or null when absent. */
  userAgent: string | null;
  /** Raw Referer header, or null. Parsed here; only the host is ever kept. */
  referrer: string | null;
  /** The host this site was reached on, for same-origin detection. */
  host: string | null;
  /**
   * The normalized path, for probe detection. Optional because the channel of
   * an ordinary request does not depend on which page was asked for — only
   * scanners are identified this way.
   */
  path?: string | null;
}

export interface Classification {
  channel: RequestChannel;
  /** Canonical bot name, or null for human channels. */
  botName: string | null;
}

/** Postgres column widths. Truncating here keeps the writer free of DB trivia. */
export const MAX_USER_AGENT = 512;
export const MAX_PATH = 512;
export const MAX_REFERRER_HOST = 255;
export const MAX_BOT_NAME = 64;
/** Matches `RequestLog.method @db.VarChar(8)`. Node accepts longer methods. */
export const MAX_METHOD = 8;

/**
 * How long the permanent daily rollup is kept.
 *
 * `RequestLog` was the only table being pruned. `DailyTraffic` is keyed on
 * the requester-chosen path and `UserAgent` on the requester-chosen string,
 * and neither was ever deleted — so a scanner sweeping random paths with
 * random agents added permanent rows on the same small instance that serves
 * checkout (AUDIT H66). Two years keeps year-on-year comparison and bounds
 * the table.
 */
export const DAILY_TRAFFIC_RETENTION_DAYS = 730;

/**
 * The path recorded for a request that matched the scanner heuristics.
 *
 * Probe traffic is the main source of unbounded path cardinality: every sweep
 * invents paths that will never be requested again, and each one became a
 * permanent row. The count still matters — knowing how much of the traffic is
 * scanners is useful — but which fake path each one guessed is not, so they
 * all roll up under one key. Chosen to be impossible as a real request path.
 */
export const PROBE_PATH_SENTINEL = "(probe)";

/**
 * Strip characters a database column cannot hold and a log should not carry.
 *
 * Postgres rejects NUL in text outright, and the writer's flush is
 * all-or-nothing, so a single `/\u0000` from the public beacon endpoint
 * discarded the whole batch — including the crawler rows the feature exists
 * to collect. Control characters are removed rather than escaped: none of
 * them belongs in a path, a host or an agent string.
 */
export function stripControlChars(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, "");
}

/**
 * How long raw rows are kept. The permanent record is DailyTraffic; this is
 * the window for questions the rollup did not anticipate.
 *
 * 90 days rather than a fortnight because the measured headroom allows it: the
 * Render database was provisioned at 5 GB with ~103 MB in use (2026-11-30), and
 * 90 days at 200k public page requests a month is roughly 600k rows — about
 * 150 MB, some 3% of the disk. A quarter also happens to be the shortest
 * window that lets you compare like with like across a sales cycle.
 */
export const REQUEST_LOG_RETENTION_DAYS = 90;

/**
 * Tokens are matched lower-cased against the UA. The canonical name is what
 * gets stored and shown, so renaming one re-labels history — prefer adding a
 * new entry to editing an old one.
 */
const AI_CRAWLERS: ReadonlyArray<readonly [token: string, name: string]> = [
  ["gptbot", "GPTBot"],
  ["oai-searchbot", "OAI-SearchBot"],
  ["chatgpt-user", "ChatGPT-User"],
  ["claudebot", "ClaudeBot"],
  ["claude-user", "Claude-User"],
  ["claude-searchbot", "Claude-SearchBot"],
  ["claude-web", "Claude-Web"],
  ["anthropic-ai", "anthropic-ai"],
  // Seen on this site 2026-12-01 fetching /robots.txt, self-identifying as
  // +https://reflection.ai/bot. It was filed as generic OTHER_BOT because it
  // merely contains "bot" — the first AI crawler to visit, counted as a
  // script. Added from an observation rather than from a list, which is the
  // standard this table holds to: published crawler inventories are mostly
  // SEO blogs, and a measurable share of AI user-agents are spoofed, so a
  // name goes in here when something actually arrives wearing it.
  ["reflectionbot", "Reflectionbot"],
  ["perplexitybot", "PerplexityBot"],
  ["perplexity-user", "Perplexity-User"],
  ["applebot-extended", "Applebot-Extended"],
  ["google-extended", "Google-Extended"],
  ["bytespider", "Bytespider"],
  ["ccbot", "CCBot"],
  ["amazonbot", "Amazonbot"],
  ["meta-externalagent", "Meta-ExternalAgent"],
  ["meta-externalfetcher", "Meta-ExternalFetcher"],
  ["cohere-ai", "cohere-ai"],
  ["youbot", "YouBot"],
  ["duckassistbot", "DuckAssistBot"],
  ["mistralai-user", "MistralAI-User"],
  ["diffbot", "Diffbot"],
  ["timpibot", "TimpiBot"],
];

const SEARCH_CRAWLERS: ReadonlyArray<readonly [token: string, name: string]> = [
  ["googlebot", "Googlebot"],
  ["bingbot", "bingbot"],
  ["duckduckbot", "DuckDuckBot"],
  ["baiduspider", "Baiduspider"],
  ["yandexbot", "YandexBot"],
  ["applebot", "Applebot"],
  ["slurp", "Slurp"],
];

/**
 * Everything else automated. Deliberately last: these tokens are broad enough
 * to swallow the named crawlers above if they were checked first.
 */
const GENERIC_BOT_TOKENS: readonly string[] = [
  "bot",
  "crawler",
  "spider",
  "scraper",
  "curl/",
  "wget",
  "python-requests",
  "python-httpx",
  "go-http-client",
  "java/",
  "headlesschrome",
  "monitor",
  "uptime",
  "pingdom",
  "semrush",
  "ahrefs",
  "dotbot",
  "mj12",
];

/** Hosts whose referrals mean "a person acted on an AI assistant's answer". */
const AI_REFERRER_HOSTS: readonly string[] = [
  "chatgpt.com",
  "chat.openai.com",
  "openai.com",
  "perplexity.ai",
  "claude.ai",
  "copilot.microsoft.com",
  "gemini.google.com",
  "bard.google.com",
  "meta.ai",
  "you.com",
  "poe.com",
  "grok.com",
  "x.ai",
  "mistral.ai",
  "deepseek.com",
  "phind.com",
  "t3.chat",
];

const SEARCH_REFERRER_HOSTS: readonly string[] = [
  "google.",
  "bing.com",
  "duckduckgo.com",
  "search.yahoo.com",
  "baidu.com",
  "yandex.",
  "ecosia.org",
  "startpage.com",
  "search.brave.com",
  "kagi.com",
  "mojeek.com",
];

/**
 * True when a path should never reach the log. Reuses the robots/sitemap
 * definition of "not public" rather than restating it, so the log can only
 * ever cover pages a stranger could read anyway — which is what removes the
 * personal-data question rather than merely mitigating it.
 */
export function isLoggablePath(path: string): boolean {
  if (!path.startsWith("/")) return false;
  return !PRIVATE_PATH_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

/** Trailing slashes collapsed so "/vectors" and "/vectors/" are one row. */
export function normalizePath(path: string): string {
  const withoutQuery = path.split("?")[0].split("#")[0];
  const trimmed =
    withoutQuery.length > 1 ? withoutQuery.replace(/\/+$/, "") : withoutQuery;
  return (trimmed || "/").slice(0, MAX_PATH);
}

/**
 * Host only, lower-cased. Referrers are attacker-controlled and routinely
 * malformed, so a parse failure is "no referrer" rather than an exception on
 * the request path.
 */
export function referrerHost(referrer: string | null): string | null {
  if (!referrer) return null;
  try {
    const host = new URL(referrer).hostname.toLowerCase();
    return host ? host.slice(0, MAX_REFERRER_HOST) : null;
  } catch {
    return null;
  }
}

/**
 * Strips the port from a Host header, leaving something directly comparable
 * with `URL.hostname`.
 *
 * IPv6 literals are bracketed ("[::1]:3000"), so a naive split on ":" mangles
 * them. The brackets are *kept*, because URL.hostname keeps them too — strip
 * them and the comparison fails in the other direction.
 */
export function hostWithoutPort(host: string): string {
  const lower = host.trim().toLowerCase();
  if (lower.startsWith("[")) {
    const close = lower.indexOf("]");
    return close === -1 ? lower : lower.slice(0, close + 1);
  }
  const colon = lower.lastIndexOf(":");
  return colon === -1 ? lower : lower.slice(0, colon);
}

/**
 * Paths that only a vulnerability scanner asks for.
 *
 * Added after a sweep on 2026-12-01 fetched about twenty of these in one
 * minute — `.env`, `.aws/config`, `.npmrc`, `.netrc`, `.kube/config`,
 * `phpinfo.php`, `/actuator/env` — and every one was filed as DIRECT, which
 * HUMAN_CHANNELS counts as a person. The scanner sends a browser user-agent,
 * so no amount of user-agent matching catches it. The path is the tell: there
 * is no referrer, no session and no human who types `/.env`.
 *
 * Judgement is by path rather than by response status on purpose. The proxy
 * runs before the route resolves and never learns the status — which is why
 * `RequestLog` has no status column — so "it 404ed" is not available here.
 */
const PROBE_PATH_PREFIXES: readonly string[] = [
  "/actuator",
  "/cgi-bin",
  "/debug",
  "/phpmyadmin",
  "/server-info",
  "/server-status",
  "/solr",
  "/vendor",
  "/wordpress",
  "/wp-admin",
  "/wp-content",
  "/wp-includes",
];

export function looksLikeProbe(path: string): boolean {
  const lower = path.toLowerCase();

  // Percent-encoded dot or slash. "/%2f%2eenv" is only ever an attempt to slip
  // a traversal past a filter; nothing this site links to contains one.
  if (lower.includes("%2e") || lower.includes("%2f")) return true;

  // PHP on a Next.js site. There has never been an interpreter to hit.
  if (lower.endsWith(".php")) return true;

  // A dot-file or dot-directory in any position: /.env, /app/.env,
  // /.aws/config, /.git/config. `.well-known` is the one real exception —
  // security.txt and ACME challenges genuinely live under it, and treating a
  // certificate renewal as an attack would be its own small disaster.
  const segments = lower.split("/").filter(Boolean);
  if (segments.some((s) => s.startsWith(".") && s !== ".well-known")) return true;

  return PROBE_PATH_PREFIXES.some((p) => lower === p || lower.startsWith(`${p}/`));
}

function matchCrawler(
  userAgent: string,
  table: ReadonlyArray<readonly [string, string]>,
): string | null {
  for (const [token, name] of table) {
    if (userAgent.includes(token)) return name;
  }
  return null;
}

export function classifyRequest(facts: RequestFacts): Classification {
  const ua = facts.userAgent?.toLowerCase() ?? "";

  // A request with no User-Agent at all is a script. Browsers always send one.
  if (!ua.trim()) return { channel: "OTHER_BOT", botName: null };

  const aiBot = matchCrawler(ua, AI_CRAWLERS);
  if (aiBot) return { channel: "AI_CRAWLER", botName: aiBot };

  const searchBot = matchCrawler(ua, SEARCH_CRAWLERS);
  if (searchBot) {
    return { channel: "SEARCH_CRAWLER", botName: searchBot };
  }

  // Before the generic-bot tokens so that a probe gets a name rather than a
  // null, and before the human branch because that is where these were
  // landing: scanners send a convincing browser user-agent, so DIRECT was
  // swallowing them and counting each one as a visitor.
  if (facts.path && looksLikeProbe(facts.path)) {
    return { channel: "OTHER_BOT", botName: "probe" };
  }

  if (GENERIC_BOT_TOKENS.some((token) => ua.includes(token))) {
    return { channel: "OTHER_BOT", botName: null };
  }

  // Past here we are treating the request as a person with a browser.
  const from = referrerHost(facts.referrer);
  if (!from) return { channel: "DIRECT", botName: null };

  // The Host header carries a port ("localhost:3000", "example.test:8443")
  // where URL.hostname never does, so comparing them raw files every
  // same-site navigation as an inbound REFERRAL. Invisible in production,
  // where the port is implicit — which is exactly why it would have survived.
  if (facts.host && from === hostWithoutPort(facts.host)) {
    return { channel: "INTERNAL", botName: null };
  }

  if (AI_REFERRER_HOSTS.some((h) => from === h || from.endsWith(`.${h}`))) {
    return { channel: "AI_REFERRAL", botName: null };
  }

  if (SEARCH_REFERRER_HOSTS.some((h) => from.includes(h))) {
    return { channel: "SEARCH_REFERRAL", botName: null };
  }

  return { channel: "REFERRAL", botName: null };
}

/**
 * Whether this request is a page someone asked for, rather than data fetched
 * behind one.
 *
 * Measured against a production build on 2026-12-01, because the obvious
 * discriminators do not survive contact. One view of the home page reached
 * the proxy eleven times: the document, then ten same-origin fetches as Next
 * prefetched every link in the nav and the hero. All ten were recorded as
 * visits, and `INTERNAL` counts as a person, so one person reading one page
 * inflated the only number on the page that matters by a factor of ten.
 *
 * What does NOT work, both checked rather than assumed:
 *
 *   - `RSC` / `Next-Router-Prefetch` headers. Next 16 sends these prefetches
 *     with a `?_rsc=` query parameter and no such header, so a filter on them
 *     matches nothing at all.
 *   - The `_rsc` parameter itself. Next strips it before the proxy runs;
 *     `nextUrl.searchParams.has("_rsc")` is false on every one of them.
 *
 * `Sec-Fetch-Dest` is set by the browser, cannot be spoofed by page script,
 * and separates the three populations cleanly:
 *
 *   absent      a non-browser client — every crawler we exist to count, plus
 *               curl and API tools. Kept: this is the whole point of the log.
 *   "document"  a real navigation, the thing a person would call a page view.
 *   anything    a subresource or an RSC fetch. Dropped.
 *   else
 *
 * The cost, and it is a real one: a click on an in-site link is an RSC fetch
 * carrying exactly the same headers as a prefetch (`empty`/`cors`/
 * `same-origin`), so the two cannot be told apart and both are dropped. The
 * log therefore counts arrivals, not onward browsing, and `INTERNAL` now only
 * appears on a full reload. That is the right trade for the question this
 * exists to answer — which assistants read the site, and whether that becomes
 * visits — since a crawler read and an inbound visit are both documents.
 * Anyone wanting in-site journeys needs a different instrument.
 *
 * Absent is deliberately treated as a page: a browser too old to send the
 * header over-counts by a little, which is far better than silently dropping
 * a crawler.
 */
export function isPageRequest(secFetchDest: string | null): boolean {
  if (!secFetchDest) return true;
  return secFetchDest.trim().toLowerCase() === "document";
}

/** Human-readable labels for the admin page. */
export const CHANNEL_LABELS: Record<RequestChannel, string> = {
  ["AI_CRAWLER"]: "AI crawler",
  ["AI_REFERRAL"]: "From an AI assistant",
  ["SEARCH_CRAWLER"]: "Search crawler",
  ["SEARCH_REFERRAL"]: "From search",
  ["OTHER_BOT"]: "Other automated",
  ["REFERRAL"]: "From another site",
  ["DIRECT"]: "Direct",
  ["INTERNAL"]: "Within the site",
};

/**
 * Validate a path reported by the in-page beacon, or reject it.
 *
 * Everything the beacon sends is attacker-controlled: it arrives on a public,
 * unauthenticated POST that anyone can call with anything. The rules are
 * therefore the same ones the proxy applies to a path it observed itself, plus
 * the two the proxy got for free by being handed a real URL — it has to be a
 * string, and it has to be a site-relative path rather than an absolute URL
 * pointing somewhere else.
 *
 * Returns the normalized path, or null if it must not be recorded.
 */
export function sanitizeBeaconPath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  // A leading "//" is protocol-relative — "//evil.test/x" is another origin,
  // not a path on this site, and it starts with "/" so a naive check passes.
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  if (trimmed.length > MAX_PATH) return null;
  const path = normalizePath(trimmed);
  return isLoggablePath(path) ? path : null;
}

/** The channels that represent a person, for "real visits" totals. */
export const HUMAN_CHANNELS: readonly RequestChannel[] = [
  "AI_REFERRAL",
  "SEARCH_REFERRAL",
  "REFERRAL",
  "DIRECT",
  "INTERNAL",
];

/**
 * Whether a classification may come from the beacon.
 *
 * The beacon only runs where JavaScript runs, so a crawler can never be the
 * true source of one of these. A request that classifies as a crawler is
 * therefore someone posting to the endpoint with a forged user-agent, and
 * accepting it would let anyone write whatever they liked into the one number
 * this whole log exists to report. Crawler counts stay server-observed.
 */
export function isBeaconChannel(channel: RequestChannel): boolean {
  return HUMAN_CHANNELS.includes(channel);
}
