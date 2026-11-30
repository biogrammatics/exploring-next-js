"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { Consent } from "@/lib/consent";
import { denyAll, grantAll } from "@/lib/consent";
import { useConsent } from "./consent-context";

/**
 * The consent bar, and the preferences panel it expands into.
 *
 * Three things here are requirements rather than taste.
 *
 * It is a bar, not a modal: the site stays readable and usable behind it, and
 * nothing is withheld from someone who ignores it. Making access conditional
 * on agreeing would not be freely given consent.
 *
 * Reject carries exactly the same visual weight as Accept — same size, same
 * contrast, same row, neither one greyed or demoted to a text link. Nudging
 * through styling is the single most commonly enforced failure in this area,
 * and it is also simply dishonest.
 *
 * Nothing is pre-ticked. The toggles start from the stored decision, and from
 * all-off when there is none.
 */
export function ConsentBanner() {
  const { consent, ready, categories, save, preferencesOpen, openPreferences, closePreferences } =
    useConsent();
  const [draft, setDraft] = useState<Consent>(denyAll);
  const [wasOpen, setWasOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  // Open the panel from the stored decision, so a visitor revisiting their
  // choices sees what they actually chose rather than a reset form.
  //
  // Adjusted during render rather than in an effect: an effect would paint the
  // previous draft for a frame first, and React re-runs this before anything
  // reaches the screen. See "You Might Not Need an Effect" — resetting state
  // when a prop changes.
  if (preferencesOpen !== wasOpen) {
    setWasOpen(preferencesOpen);
    if (preferencesOpen) setDraft(consent ?? denyAll());
  }

  useEffect(() => {
    if (!preferencesOpen) return;
    // Opened from the cookie policy page the panel is off-screen below, so
    // move focus to it; it is the thing the reader just asked for.
    panelRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closePreferences();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [preferencesOpen, closePreferences]);

  // Nothing optional is configured in this deployment, so there is nothing to
  // ask about. See hasOptionalStorage in lib/consent.ts.
  if (categories.length === 0) return null;

  // Render nothing until the stored decision has been read, so that someone
  // who already answered never sees the question flash past.
  if (!ready) return null;

  if (consent !== null && !preferencesOpen) return null;

  const asked = consent !== null;

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-[60] px-4 pb-4"
      style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom, 0px))" }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="region"
        aria-label="Cookie choices"
        className="glass-panel container mx-auto max-w-3xl p-5 outline-none"
      >
        {preferencesOpen ? (
          <>
            <h2 className="text-lg font-semibold text-gray-900 mb-1">Cookie preferences</h2>
            <p className="text-sm text-gray-600 mb-4">
              Essential cookies keep you signed in and remember this choice. They cannot be
              switched off. Everything else is up to you.
            </p>

            <ul className="space-y-3 mb-5">
              {categories.map((category) => (
                <li
                  key={category.id}
                  className="flex items-start justify-between gap-4 rounded-lg bg-white/60 border border-gray-200 p-3"
                >
                  <div className="min-w-0">
                    <label
                      htmlFor={`consent-${category.id}`}
                      className="font-medium text-gray-900 cursor-pointer"
                    >
                      {category.label}
                    </label>
                    <p className="text-sm text-gray-600">{category.summary}</p>
                  </div>
                  <input
                    id={`consent-${category.id}`}
                    type="checkbox"
                    checked={draft[category.id]}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        [category.id]: event.target.checked,
                      }))
                    }
                    className="mt-1 h-5 w-5 shrink-0 cursor-pointer accent-blue-600"
                  />
                </li>
              ))}
            </ul>

            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => save(draft)}
                className="flex-1 min-w-[10rem] bg-blue-600 text-white px-5 py-2.5 rounded-lg font-medium hover:bg-blue-700 transition-colors"
              >
                Save choices
              </button>
              <button
                type="button"
                onClick={() => (asked ? closePreferences() : save(denyAll()))}
                className="px-5 py-2.5 rounded-lg font-medium text-gray-700 border border-gray-300 bg-white hover:bg-gray-50 transition-colors"
              >
                {asked ? "Cancel" : "Reject all"}
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="text-sm text-gray-700 mb-4">
              We use essential cookies to keep you signed in and to remember this choice. With
              your permission we would also like to count visits, so we can see which pages are
              worth expanding. No advertising, and nothing shared with advertisers — our{" "}
              <Link href="/cookies" className="text-blue-600 hover:underline">
                cookie policy
              </Link>{" "}
              lists every single thing we store.
            </p>

            <div className="flex flex-wrap gap-3">
              {/* Equal weight, deliberately. See the note at the top. */}
              <button
                type="button"
                onClick={() => save(grantAll())}
                className="flex-1 min-w-[9rem] bg-blue-600 text-white px-5 py-2.5 rounded-lg font-medium hover:bg-blue-700 transition-colors"
              >
                Accept
              </button>
              <button
                type="button"
                onClick={() => save(denyAll())}
                className="flex-1 min-w-[9rem] bg-blue-600 text-white px-5 py-2.5 rounded-lg font-medium hover:bg-blue-700 transition-colors"
              >
                Reject
              </button>
              <button
                type="button"
                onClick={openPreferences}
                className="px-5 py-2.5 rounded-lg font-medium text-gray-700 border border-gray-300 bg-white hover:bg-gray-50 transition-colors"
              >
                Choose
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
