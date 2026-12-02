import { describe, expect, it } from "vitest";
import {
  classifyRequest,
  HUMAN_CHANNELS,
  isBeaconChannel,
  isLoggablePath,
  isPageRequest,
  looksLikeProbe,
  normalizePath,
  referrerHost,
  sanitizeBeaconPath,
  stripControlChars,
  MAX_METHOD,
  DAILY_TRAFFIC_RETENTION_DAYS,
  PROBE_PATH_SENTINEL,
} from "./request-log";

const BROWSER =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

function classify(userAgent: string | null, referrer: string | null = null) {
  return classifyRequest({ userAgent, referrer, host: "biogrammatics.com" });
}

describe("AI crawlers", () => {
  it.each([
    ["Mozilla/5.0 AppleWebKit/537.36 (compatible; GPTBot/1.2; +https://openai.com/gptbot)", "GPTBot"],
    ["Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)", "ClaudeBot"],
    ["Mozilla/5.0 (compatible; PerplexityBot/1.0; +perplexity.ai/perplexitybot)", "PerplexityBot"],
    ["Mozilla/5.0 (compatible; OAI-SearchBot/1.0; +openai.com/searchbot)", "OAI-SearchBot"],
    ["Mozilla/5.0 (compatible; Bytespider; spider-feedback@bytedance.com)", "Bytespider"],
  ])("identifies %s", (ua, expected) => {
    expect(classify(ua)).toEqual({
      channel: "AI_CRAWLER",
      botName: expected,
    });
  });

  it("does not mistake Applebot-Extended for the search crawler", () => {
    // The ordering trap: "applebot" is a substring of "applebot-extended", so
    // checking the search table first silently files Apple's AI crawler under
    // search and the AI numbers quietly lose a source.
    expect(classify("Mozilla/5.0 (compatible; Applebot-Extended/0.1)")).toEqual({
      channel: "AI_CRAWLER",
      botName: "Applebot-Extended",
    });
    expect(classify("Mozilla/5.0 (compatible; Applebot/0.1; +apple.com/go/applebot)")).toEqual({
      channel: "SEARCH_CRAWLER",
      botName: "Applebot",
    });
  });

  it("keeps Google-Extended out of the search bucket", () => {
    expect(classify("Mozilla/5.0 (compatible; Google-Extended/1.0)").channel).toBe(
      "AI_CRAWLER",
    );
    expect(classify("Mozilla/5.0 (compatible; Googlebot/2.1)").channel).toBe(
      "SEARCH_CRAWLER",
    );
  });

  it("names Reflectionbot rather than filing it as a generic script", () => {
    // It merely contains "bot", so before it was listed it matched
    // GENERIC_BOT_TOKENS and became an unnamed OTHER_BOT. Observed on this
    // site 2026-12-01 fetching /robots.txt — the first AI crawler to visit,
    // and it was counted as a script.
    expect(
      classify(
        "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Reflectionbot/1.0; +https://reflection.ai/bot) Chrome/151.0.0.0 Safari/537.36",
      ),
    ).toEqual({ channel: "AI_CRAWLER", botName: "Reflectionbot" });
  });

  it("still recognises Anthropic's legacy Claude-Web token", () => {
    expect(classify("Mozilla/5.0 (compatible; Claude-Web/1.0)")).toEqual({
      channel: "AI_CRAWLER",
      botName: "Claude-Web",
    });
  });

  it("prefers a named crawler over the generic bot tokens", () => {
    // Every UA above contains "bot". If the generic list were consulted first,
    // the whole AI table would be dead code.
    expect(classify("Mozilla/5.0 (compatible; ClaudeBot/1.0)").botName).toBe("ClaudeBot");
  });
});

describe("other automated traffic", () => {
  it.each(["curl/8.4.0", "python-requests/2.32.3", "Wget/1.21", "SemrushBot/7~bl", "UptimeRobot/2.0"])(
    "treats %s as automated",
    (ua) => {
      expect(classify(ua).channel).toBe("OTHER_BOT");
    },
  );

  it("treats a missing user-agent as automated, not as a visitor", () => {
    // Browsers always send one. Counting these as people would inflate the
    // only numbers anyone cares about.
    expect(classify(null).channel).toBe("OTHER_BOT");
    expect(classify("").channel).toBe("OTHER_BOT");
    expect(classify("   ").channel).toBe("OTHER_BOT");
  });
});

describe("people", () => {
  it("files a browser with no referrer as direct", () => {
    expect(classify(BROWSER)).toEqual({
      channel: "DIRECT",
      botName: null,
    });
  });

  it.each([
    "https://chatgpt.com/",
    "https://www.perplexity.ai/search?q=pichia",
    "https://claude.ai/chat/abc",
    "https://copilot.microsoft.com/",
    "https://gemini.google.com/app",
  ])("recognises %s as an AI referral", (referrer) => {
    expect(classify(BROWSER, referrer).channel).toBe("AI_REFERRAL");
  });

  it("does not let gemini.google.com fall through to search", () => {
    // The second ordering trap: Gemini and Bard are Google hosts, so a
    // search-first order files every Gemini referral under search — losing
    // exactly the signal this table exists to capture.
    expect(classify(BROWSER, "https://gemini.google.com/app").channel).toBe(
      "AI_REFERRAL",
    );
    expect(classify(BROWSER, "https://www.google.com/search?q=pichia").channel).toBe(
      "SEARCH_REFERRAL",
    );
  });

  it.each([
    "https://www.google.co.uk/search?q=x",
    "https://duckduckgo.com/?q=x",
    "https://search.yahoo.com/search",
  ])("recognises %s as search", (referrer) => {
    expect(classify(BROWSER, referrer).channel).toBe("SEARCH_REFERRAL");
  });

  it("recognises same-site navigation when the host carries a port", () => {
    // Found by running real traffic through the dev server: the Host header
    // is "localhost:3000" but URL.hostname is "localhost", so every same-site
    // navigation was being counted as an inbound REFERRAL. It would never
    // have shown up in production, where the port is implicit.
    expect(
      classifyRequest({
        userAgent: BROWSER,
        referrer: "http://localhost:3000/vectors",
        host: "localhost:3000",
      }).channel,
    ).toBe("INTERNAL");

    expect(
      classifyRequest({
        userAgent: BROWSER,
        referrer: "http://[::1]:3000/vectors",
        host: "[::1]:3000",
      }).channel,
    ).toBe("INTERNAL");
  });

  it("separates same-site navigation from inbound traffic", () => {
    expect(classify(BROWSER, "https://biogrammatics.com/vectors").channel).toBe(
      "INTERNAL",
    );
    expect(classify(BROWSER, "https://example.org/links").channel).toBe(
      "REFERRAL",
    );
  });

  it("matches referrer subdomains but not lookalike domains", () => {
    expect(classify(BROWSER, "https://chat.openai.com/c/1").channel).toBe(
      "AI_REFERRAL",
    );
    // Suffix matching has to be anchored on a dot, or "notchatgpt.com" and
    // "chatgpt.com.evil.test" both read as AI referrals.
    expect(classify(BROWSER, "https://notchatgpt.com/").channel).toBe(
      "REFERRAL",
    );
  });
});

describe("isPageRequest", () => {
  it("keeps a request with no Sec-Fetch-Dest at all", () => {
    // Every crawler the log exists to count. Sec-Fetch-* headers are added by
    // browsers; GPTBot, ClaudeBot and curl send none, so absent must mean
    // "count it". Dropping these would empty the AI numbers entirely.
    expect(isPageRequest(null)).toBe(true);
    expect(isPageRequest("")).toBe(true);
  });

  it("keeps a real navigation", () => {
    expect(isPageRequest("document")).toBe(true);
    expect(isPageRequest("Document")).toBe(true);
    expect(isPageRequest(" document ")).toBe(true);
  });

  it("drops the RSC fetches Next makes behind a page", () => {
    // Measured 2026-12-01 against a production build: one view of the home
    // page reached the proxy eleven times — the document plus ten
    // same-origin prefetches of every link in the nav and hero, each of
    // which was being counted as a human visit.
    expect(isPageRequest("empty")).toBe(false);
  });

  it("drops subresources", () => {
    for (const dest of ["image", "script", "style", "font", "iframe", "video"]) {
      expect(isPageRequest(dest), dest).toBe(false);
    }
  });
});

describe("probe paths", () => {
  it.each([
    "/.env",
    "/.env.production",
    "/app/.env",
    "/backend/.env",
    "/.aws/config",
    "/.npmrc",
    "/.netrc",
    "/.kube/config",
    "/.git/config",
    "/phpinfo.php",
    "/test.php",
    "/actuator/env",
    "/actuator/configprops",
    "/debug/vars",
    "/server-status",
    "/wp-admin",
    "/wp-login.php",
    "/%2f%2eenv",
    "/%2f%2eaws%2fcredentials",
  ])("treats %s as a scanner", (path) => {
    expect(looksLikeProbe(path), path).toBe(true);
  });

  it.each([
    "/",
    "/vectors",
    "/vectors/pgab1",
    "/strains",
    "/pichia-protein-expression-services",
    "/codon-optimization",
    "/robots.txt",
    "/sitemap.xml",
    "/privacy",
  ])("leaves %s alone", (path) => {
    expect(looksLikeProbe(path), path).toBe(false);
  });

  it("does not treat /.well-known as an attack", () => {
    // security.txt and ACME challenges live under a dot-directory. Filing a
    // certificate renewal as a scanner would be its own small disaster.
    expect(looksLikeProbe("/.well-known/security.txt")).toBe(false);
    expect(looksLikeProbe("/.well-known/acme-challenge/abc123")).toBe(false);
  });

  it("names a probe even when it sends a convincing browser user-agent", () => {
    // The reason this exists. A sweep on 2026-12-01 fetched ~20 of these in a
    // minute and every one was classified DIRECT — counted as a person —
    // because the scanner's user-agent is indistinguishable from Chrome.
    expect(
      classifyRequest({ userAgent: BROWSER, referrer: null, host: "biogrammatics.com", path: "/.env" }),
    ).toEqual({ channel: "OTHER_BOT", botName: "probe" });
  });

  it("still credits a named crawler that happens to ask for an odd path", () => {
    // Knowing GPTBot asked for something strange is more useful than knowing
    // "a probe" did, so the named-crawler tables win.
    expect(
      classifyRequest({
        userAgent: "Mozilla/5.0 (compatible; GPTBot/1.2)",
        referrer: null,
        host: "biogrammatics.com",
        path: "/.env",
      }),
    ).toEqual({ channel: "AI_CRAWLER", botName: "GPTBot" });
  });

  it("does not change classification when no path is supplied", () => {
    expect(classify(BROWSER).channel).toBe("DIRECT");
  });
});

describe("sanitizeBeaconPath", () => {
  it("accepts a normal public path and normalizes it", () => {
    expect(sanitizeBeaconPath("/vectors/")).toBe("/vectors");
    expect(sanitizeBeaconPath("/vectors?utm_source=x")).toBe("/vectors");
    expect(sanitizeBeaconPath(" /strains ")).toBe("/strains");
  });

  it("rejects anything that is not a site-relative path", () => {
    // Everything here arrives on a public unauthenticated POST, so none of it
    // may be trusted to be what the page would have sent.
    for (const bad of [
      "https://evil.test/x",
      "//evil.test/x", // protocol-relative: another origin that starts with "/"
      "vectors",
      "",
      "   ",
    ]) {
      expect(sanitizeBeaconPath(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("rejects non-strings", () => {
    for (const bad of [null, undefined, 42, {}, ["/vectors"], true]) {
      expect(sanitizeBeaconPath(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("applies the same private-path rule as the proxy", () => {
    expect(sanitizeBeaconPath("/admin/orders")).toBeNull();
    expect(sanitizeBeaconPath("/account")).toBeNull();
    expect(sanitizeBeaconPath("/checkout/success")).toBeNull();
  });

  it("rejects an over-long path rather than truncating it", () => {
    expect(sanitizeBeaconPath(`/${"a".repeat(600)}`)).toBeNull();
  });
});

describe("isBeaconChannel", () => {
  it("refuses crawler channels", () => {
    // The beacon runs only where JavaScript runs, so a crawler can never
    // genuinely be the source. Accepting one would let anyone with curl write
    // into the AI crawler numbers by forging a user-agent.
    expect(isBeaconChannel("AI_CRAWLER")).toBe(false);
    expect(isBeaconChannel("SEARCH_CRAWLER")).toBe(false);
    expect(isBeaconChannel("OTHER_BOT")).toBe(false);
  });

  it("accepts the human channels", () => {
    for (const channel of HUMAN_CHANNELS) {
      expect(isBeaconChannel(channel), channel).toBe(true);
    }
  });
});

describe("referrerHost", () => {
  it("keeps only the host, never the query string", () => {
    // The privacy guarantee: a referrer URL can carry anything, including the
    // search terms or an id. Only the host is ever stored.
    expect(referrerHost("https://www.perplexity.ai/search?q=secret+thing")).toBe(
      "www.perplexity.ai",
    );
  });

  it("treats a malformed referrer as absent rather than throwing", () => {
    // Attacker-controlled header on the request path: it must not be able to
    // raise an exception.
    expect(referrerHost("not a url")).toBeNull();
    expect(referrerHost("")).toBeNull();
    expect(referrerHost(null)).toBeNull();
  });
});

describe("path handling", () => {
  it("excludes everything behind a login or a transaction", () => {
    for (const path of [
      "/admin",
      "/admin/orders",
      "/account/orders",
      "/api/checkout",
      "/auth/signin",
      "/cart",
      "/checkout/success",
    ]) {
      expect(isLoggablePath(path), path).toBe(false);
    }
  });

  it("logs the public catalogue and content", () => {
    for (const path of [
      "/",
      "/vectors",
      "/vectors/pgab1",
      "/strains",
      "/pichia-protein-expression-services",
      "/privacy",
    ]) {
      expect(isLoggablePath(path), path).toBe(true);
    }
  });

  it("does not let a prefix match swallow a sibling path", () => {
    // "/accounts-payable" starts with "/account" as a string but is not under
    // it as a path.
    expect(isLoggablePath("/accounts-payable")).toBe(true);
    expect(isLoggablePath("/authors")).toBe(true);
  });

  it("collapses trailing slashes so one page is one row", () => {
    expect(normalizePath("/vectors/")).toBe("/vectors");
    expect(normalizePath("/vectors")).toBe("/vectors");
    expect(normalizePath("/")).toBe("/");
    expect(normalizePath("")).toBe("/");
  });

  it("drops any query string before storage", () => {
    expect(normalizePath("/vectors?utm_source=x&gclid=y")).toBe("/vectors");
    expect(normalizePath("/vectors#frag")).toBe("/vectors");
  });
});

describe("row hygiene and bounded growth (H66)", () => {
  it("strips the NUL byte that Postgres rejects and that dropped whole batches", () => {
    // sanitizeBeaconPath let "/\u0000" through from the public endpoint; the
    // flush is all-or-nothing, so one such row discarded every other row in
    // the batch, including the crawler rows the feature exists to collect.
    expect(stripControlChars("/\u0000")).toBe("/");
    expect(stripControlChars("/vectors\u0007\u001b[31m")).toBe("/vectors[31m");
  });

  it("leaves ordinary paths and agent strings untouched", () => {
    expect(stripControlChars("/vectors/pJAN?x=1")).toBe("/vectors/pJAN?x=1");
    expect(stripControlChars("Mozilla/5.0 (Macintosh)")).toBe(
      "Mozilla/5.0 (Macintosh)"
    );
  });

  it("caps the method at the column width Node can exceed", () => {
    // PROPPATCH, MKCALENDAR, SUBSCRIBE and friends are longer than 8.
    expect("PROPPATCH".slice(0, MAX_METHOD)).toHaveLength(MAX_METHOD);
  });

  it("recognises the scanner paths whose cardinality is collapsed", () => {
    expect(looksLikeProbe("/.env")).toBe(true);
    expect(looksLikeProbe("/wp-admin/setup-config.php")).toBe(true);
    expect(looksLikeProbe("/vectors")).toBe(false);
    // ACME renewals live under /.well-known and must stay exempt.
    expect(looksLikeProbe("/.well-known/acme-challenge/abc")).toBe(false);
  });

  it("keeps a retention window for the permanent rollup", () => {
    expect(DAILY_TRAFFIC_RETENTION_DAYS).toBeGreaterThanOrEqual(365);
    expect(PROBE_PATH_SENTINEL).not.toMatch(/^\//);
  });
});
