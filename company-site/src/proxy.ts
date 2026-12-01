import { NextResponse, type NextRequest } from "next/server";
import {
  classifyRequest,
  isLoggablePath,
  isPageRequest,
  normalizePath,
  referrerHost,
} from "@/lib/request-log";
import { recordRequest } from "@/lib/request-log-writer";

/**
 * The first proxy (formerly middleware) file in this project. Two things about
 * that are worth knowing before anything is added here.
 *
 * **This does not switch on the `authorized` callback.** `auth.config.ts`
 * defines one that gates `/admin` and `/account`, and it has always been dead
 * code because there was no proxy file for NextAuth to run it from. It stays
 * dead: this file is a plain function and never wraps NextAuth's handler. If
 * anyone ever writes `export { auth as proxy }` here, that callback springs to
 * life and starts making authorization decisions alongside the real guards in
 * `lib/auth-guards.ts` — two mechanisms disagreeing about the same thing.
 * Authorization belongs next to data access; keep it there.
 *
 * **It is the one hook that sees every request uniformly.** That is why the
 * traffic log lives here rather than in a layout or a page. Today every route
 * in this app builds as dynamic, so a hook inside the render would also run —
 * but it would have to be wired into each entry point, it would miss
 * `robots.txt` and `sitemap.xml` (which are often the first thing a crawler
 * fetches, and a strong signal on their own), and it would quietly stop
 * counting the day any page becomes statically rendered, since a prerendered
 * page runs no server component code when a crawler asks for it. The proxy
 * runs before the route is resolved and does not care either way.
 *
 * Nothing here blocks, rewrites or redirects. If that changes, the logging
 * call should stay first, so a bug in new logic cannot silently stop the
 * measurement.
 */
export function proxy(request: NextRequest): NextResponse {
  try {
    const path = normalizePath(request.nextUrl.pathname);

    // Public pages only. `isLoggablePath` reuses PRIVATE_PATH_PREFIXES, the
    // same list robots.ts and sitemap.ts use, so the log can only ever contain
    // pages a stranger could read: no /admin, /account, /auth, /cart or
    // /checkout. That is what removes the personal-data question outright
    // rather than mitigating it.
    // A page someone asked for, not data fetched behind one. Without this,
    // a single home-page view recorded eleven rows: the page, then ten
    // same-origin RSC fetches as Next prefetched every link in the nav.
    if (isLoggablePath(path) && isPageRequest(request.headers.get("sec-fetch-dest"))) {
      const userAgent = request.headers.get("user-agent");
      const referrer = request.headers.get("referer");
      const host = request.headers.get("host");
      const { channel, botName } = classifyRequest({ userAgent, referrer, host, path });

      recordRequest({
        at: new Date(),
        method: request.method,
        path,
        // Host only — never the referrer URL, which can carry search terms.
        referrerHost: referrerHost(referrer),
        userAgent,
        channel,
        botName,
      });
    }
  } catch {
    // Measurement must never cost a page view. Anything unexpected here is
    // swallowed and the request carries on untouched.
  }

  return NextResponse.next();
}

export const config = {
  /**
   * Everything except build output and binary assets.
   *
   * `robots.txt` and `sitemap.xml` are deliberately NOT excluded: a crawler
   * fetching them is one of the clearest signals that it is interested in the
   * site at all, and often arrives before it reads a single page.
   */
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|video/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico|mp4|webm|woff|woff2|ttf|otf)$).*)",
  ],
};
