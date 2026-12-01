"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { PRIVATE_PATH_PREFIXES } from "@/lib/site";

/**
 * Reports an onward click to `/api/traffic`.
 *
 * The proxy records the page the browser asked for, which is every crawler
 * and every arrival. It cannot record what happens next: a click on an
 * in-site link is an RSC fetch indistinguishable from the prefetch Next fires
 * for every link in the viewport. This component is the only thing in the
 * system that knows the difference, because it runs when the route actually
 * changes and a prefetch runs no client code at all.
 *
 * It stores nothing — no cookie, no localStorage, no identifier — and sends
 * only the path and `document.referrer`, which the server reduces to a host.
 * That is the same shape as a server-observed row, which is why the traffic
 * log still needs no consent banner.
 */
export function TrafficBeacon() {
  const pathname = usePathname();
  const reported = useRef<string | null>(null);

  useEffect(() => {
    // The first render is the page the proxy already logged as a document
    // request. Reporting it too would double-count every arrival — including
    // the landing page of every AI referral, the number most worth trusting.
    if (reported.current === null) {
      reported.current = pathname;
      return;
    }
    if (reported.current === pathname) return;
    reported.current = pathname;

    if (PRIVATE_PATH_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
      return;
    }

    const body = JSON.stringify({ path: pathname, referrer: document.referrer });

    // keepalive so the report survives the viewer navigating away immediately;
    // sendBeacon would do the same but cannot set a JSON content type, and the
    // route parses JSON. Failure is silently ignored: a lost count is a shrug,
    // and an unhandled rejection in a public page is not.
    void fetch("/api/traffic", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      keepalive: true,
    }).catch(() => {});
  }, [pathname]);

  return null;
}
