import { describe, expect, it } from "vitest";
import {
  CONSENT_CATEGORIES,
  CONSENT_VERSION,
  denyAll,
  grantAll,
  parseConsent,
  serializeConsent,
} from "./consent";

describe("serializeConsent / parseConsent", () => {
  it("round-trips a full grant", () => {
    expect(parseConsent(serializeConsent(grantAll()))).toEqual(grantAll());
  });

  it("round-trips a full refusal", () => {
    const refusal = serializeConsent(denyAll());
    // A recorded "no" is not the same as an unanswered question: it has to
    // parse to a decision, or the banner would reappear on every page.
    expect(refusal).toBe(`${CONSENT_VERSION}:`);
    expect(parseConsent(refusal)).toEqual(denyAll());
  });

  it("treats a missing cookie as no decision", () => {
    expect(parseConsent(undefined)).toBeNull();
    expect(parseConsent(null)).toBeNull();
    expect(parseConsent("")).toBeNull();
  });

  it("treats a decision from another version as no decision", () => {
    expect(parseConsent(`${CONSENT_VERSION + 1}:analytics`)).toBeNull();
    expect(parseConsent(`${CONSENT_VERSION - 1}:analytics`)).toBeNull();
  });

  it("rejects malformed values rather than guessing", () => {
    expect(parseConsent("analytics")).toBeNull();
    expect(parseConsent("yes")).toBeNull();
    expect(parseConsent("v1:analytics")).toBeNull();
  });

  it("denies categories the stored decision does not name", () => {
    // The safe direction. A category added to the code but absent from an old
    // cookie must read as off; granting by omission is how trackers end up
    // running without consent.
    const consent = parseConsent(`${CONSENT_VERSION}:`);
    expect(consent).not.toBeNull();
    for (const category of CONSENT_CATEGORIES) {
      expect(consent?.[category.id]).toBe(false);
    }
  });

  it("ignores categories that no longer exist", () => {
    const consent = parseConsent(`${CONSENT_VERSION}:analytics,telepathy`);
    expect(consent).toEqual(parseConsent(`${CONSENT_VERSION}:analytics`));
  });

  it("tolerates whitespace and empty entries", () => {
    expect(parseConsent(`${CONSENT_VERSION}: analytics , `)).toEqual(
      parseConsent(`${CONSENT_VERSION}:analytics`),
    );
  });
});

describe("category definitions", () => {
  it("gives every category a cookie prefix to sweep on withdrawal", () => {
    // Withdrawal has to actually remove something. A category with no
    // prefixes would switch off silently and leave its cookies in place.
    for (const category of CONSENT_CATEGORIES) {
      expect(category.cookiePrefixes.length).toBeGreaterThan(0);
    }
  });

  it("uses ids that survive the cookie format", () => {
    // Ids go into a comma-separated cookie value; a comma or colon in one
    // would corrupt every decision written after it.
    for (const category of CONSENT_CATEGORIES) {
      expect(category.id).toMatch(/^[a-z][a-z0-9-]*$/);
    }
  });
});
