"use client";

import Script from "next/script";
import { useConsentGranted } from "./consent-context";

const MEASUREMENT_ID = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID;

/**
 * The gate. Analytics exists on this site only through this component, and
 * this component renders nothing until someone has actively said yes.
 *
 * It is a hard gate, not Google's Consent Mode: when consent is absent or
 * withdrawn, gtag.js is never requested at all, so there is no third-party
 * connection, no cookieless ping, and nothing to explain. Consent Mode's
 * denied state is a defensible position for a site that already depends on
 * Google's tooling; starting from nothing, refusing to load is simpler to
 * reason about and simpler to honour.
 *
 * If Google Ads is ever added, that changes: Google requires Consent Mode v2
 * signals for EEA traffic. The upgrade is to load gtag unconditionally with
 * `gtag('consent', 'default', { ad_storage: 'denied', analytics_storage:
 * 'denied', ad_user_data: 'denied', ad_personalization: 'denied' })` and send
 * an `update` from the provider's `save`. Do not make that change until the
 * ads actually exist, and add the matching category to lib/consent.ts in the
 * same commit — the policy page renders from it.
 *
 * Withdrawal cannot unload a script already running in this tab, so it takes
 * all three of: the category's `onRevoke` telling the live tag to stop, the
 * provider sweeping the `_ga*` cookies, and this gate refusing to load it
 * again. Without the first, the running tag simply re-writes its cookies a
 * second after the sweep.
 */
export function Analytics() {
  const consent = useConsentGranted();

  if (!MEASUREMENT_ID) return null;
  if (!consent.analytics) return null;

  return (
    <>
      <Script
        src={`https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`}
        strategy="afterInteractive"
      />
      <Script id="ga-init" strategy="afterInteractive">
        {`
          window.dataLayer = window.dataLayer || [];
          function gtag(){dataLayer.push(arguments);}
          gtag('js', new Date());
          gtag('config', '${MEASUREMENT_ID}');
        `}
      </Script>
    </>
  );
}
