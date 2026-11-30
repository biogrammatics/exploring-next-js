"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  CONSENT_COOKIE,
  CONSENT_MAX_AGE_SECONDS,
  type Consent,
  type ConsentCategory,
  availableCategories,
  denyAll,
  parseConsent,
  serializeConsent,
} from "@/lib/consent";

interface ConsentContextValue {
  /** null when nothing has been decided yet, and during the hydration render. */
  consent: Consent | null;
  /** False until the browser's stored decision is readable. See `useConsent`. */
  ready: boolean;
  categories: ConsentCategory[];
  save: (consent: Consent) => void;
  /** Opens the preferences panel from anywhere — the cookie policy page uses it. */
  openPreferences: () => void;
  closePreferences: () => void;
  preferencesOpen: boolean;
}

const ConsentContext = createContext<ConsentContextValue | null>(null);

function readCookie(name: string): string | null {
  // document.cookie is a single string of "a=1; b=2"; a value may itself be
  // empty, which is exactly what a recorded refusal looks like, so this has to
  // distinguish "present and empty" from "absent".
  for (const pair of document.cookie.split(";")) {
    const separator = pair.indexOf("=");
    if (separator === -1) continue;
    if (pair.slice(0, separator).trim() !== name) continue;
    return decodeURIComponent(pair.slice(separator + 1));
  }
  return null;
}

function writeCookie(name: string, value: string) {
  const attributes = [
    `${name}=${encodeURIComponent(value)}`,
    "path=/",
    `max-age=${CONSENT_MAX_AGE_SECONDS}`,
    // Lax, not Strict: a visitor arriving from a search result or a paper's
    // reference list should not be re-prompted because the navigation was
    // cross-site.
    "samesite=lax",
  ];
  if (window.location.protocol === "https:") attributes.push("secure");
  document.cookie = attributes.join("; ");
}

/**
 * The cookie is the state. Rather than copying it into React state on mount,
 * the component tree subscribes to it, so there is exactly one copy of the
 * decision and no effect that could leave the two out of step.
 *
 * `getSnapshot` must return something stable between renders or React loops
 * forever, which is why it yields the raw cookie string and the parsing
 * happens in a memo downstream.
 */
const listeners = new Set<() => void>();

function subscribe(onStoreChange: () => void) {
  listeners.add(onStoreChange);
  return () => listeners.delete(onStoreChange);
}

function notify() {
  for (const listener of listeners) listener();
}

const readStoredConsent = () => readCookie(CONSENT_COOKIE);
/**
 * Server-rendered and hydrating markup cannot know the decision, so it renders
 * as though none exists — which is also why `ready` is false until the client
 * snapshot takes over. The banner renders nothing while `ready` is false, so a
 * visitor who already answered never sees the question flash past.
 *
 * Deliberately not read from the server's cookie store: that would opt the
 * entire site out of static rendering — every catalogue page re-rendered per
 * request — to save a banner from appearing one frame later.
 */
const noStoredConsent = () => null;

const onClient = () => true;
const onServer = () => false;

export function ConsentProvider({ children }: { children: React.ReactNode }) {
  const raw = useSyncExternalStore(subscribe, readStoredConsent, noStoredConsent);
  const ready = useSyncExternalStore(subscribe, onClient, onServer);
  const [preferencesOpen, setPreferencesOpen] = useState(false);

  const consent = useMemo(() => parseConsent(raw), [raw]);
  const categories = useMemo(() => availableCategories(), []);

  // One invariant, enforced in one place: a category that is not granted has
  // no cookies. Running it off `consent` rather than inside `save` covers both
  // directions — the withdrawal that just happened, and anything a previous
  // visit left behind before the decision was changed in another tab.
  useEffect(() => {
    for (const category of categories) {
      if (consent?.[category.id]) continue;
      category.onRevoke?.();
      clearCookies(category.cookiePrefixes);
    }
  }, [consent, categories]);

  const save = useCallback((next: Consent) => {
    writeCookie(CONSENT_COOKIE, serializeConsent(next));
    setPreferencesOpen(false);
    notify();
  }, []);

  const value = useMemo(
    () => ({
      consent,
      ready,
      categories,
      save,
      preferencesOpen,
      openPreferences: () => setPreferencesOpen(true),
      closePreferences: () => setPreferencesOpen(false),
    }),
    [consent, ready, categories, save, preferencesOpen],
  );

  return <ConsentContext.Provider value={value}>{children}</ConsentContext.Provider>;
}

/**
 * Best-effort removal of cookies belonging to a category that has just been
 * switched off.
 *
 * Best-effort because a cookie can only be deleted by a write that matches its
 * own domain and path, and third-party scripts are not obliged to tell us what
 * they used. Analytics vendors conventionally set host-wide cookies on the
 * registrable domain, so both that and the exact host are swept. What makes
 * withdrawal actually stick is the gate: the script does not load again, so
 * nothing re-creates these on the next page load.
 */
function clearCookies(prefixes: readonly string[]) {
  const host = window.location.hostname;
  const domains = [host, `.${host}`];
  // One level up covers the usual `.example.com` from a visit to `www.example.com`.
  const parts = host.split(".");
  if (parts.length > 2) domains.push(`.${parts.slice(-2).join(".")}`);

  for (const pair of document.cookie.split(";")) {
    const separator = pair.indexOf("=");
    if (separator === -1) continue;
    const name = pair.slice(0, separator).trim();
    if (!prefixes.some((prefix) => name.startsWith(prefix))) continue;

    const expired = `${name}=; path=/; max-age=0`;
    document.cookie = expired;
    for (const domain of domains) document.cookie = `${expired}; domain=${domain}`;
  }
}

export function useConsent(): ConsentContextValue {
  const value = useContext(ConsentContext);
  if (!value) throw new Error("useConsent must be used within a ConsentProvider");
  return value;
}

/**
 * What a visitor has agreed to, with "not yet asked" collapsed into "no".
 * Anything that gates a script should use this rather than reading `consent`
 * directly, so that an unanswered question never counts as a yes.
 */
export function useConsentGranted(): Consent {
  const { consent } = useConsent();
  return consent ?? denyAll();
}
