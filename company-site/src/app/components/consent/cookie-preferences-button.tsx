"use client";

import { useConsent } from "./consent-context";

/**
 * The "change your mind" control, for the cookie policy page.
 *
 * Withdrawing has to be as easy as agreeing, which in practice means a control
 * that is always reachable rather than a banner that is gone for good once
 * answered. It renders nothing when there is nothing optional to choose,
 * because a preferences button that opens an empty panel is worse than no
 * button at all.
 */
export function CookiePreferencesButton() {
  const { categories, consent, ready, openPreferences } = useConsent();

  if (categories.length === 0) return null;

  return (
    <div className="rounded-lg bg-blue-50 border border-blue-200 p-4">
      <p className="text-sm text-gray-700 mb-3">
        {ready && consent
          ? "You have already answered. You can change your answer at any time, and it takes effect immediately."
          : "You have not answered yet. Nothing optional is running until you do."}
      </p>
      <button
        type="button"
        onClick={openPreferences}
        className="bg-blue-600 text-white px-5 py-2.5 rounded-lg font-medium hover:bg-blue-700 transition-colors"
      >
        Manage cookie preferences
      </button>
    </div>
  );
}
