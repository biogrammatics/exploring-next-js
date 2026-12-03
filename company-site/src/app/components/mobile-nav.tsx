"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { NAV_LINKS } from "@/lib/nav";

/**
 * The phone navigation.
 *
 * The header used to be a single flex row with no responsive handling at all:
 * brand, three section links, cart and the whole account block. On a 375px
 * screen that row is roughly twice the viewport wide, so everything on the
 * right — Sign In when signed out, and the email, Account, Admin and Sign Out
 * when signed in — was pushed off the edge. There was no way to sign in or
 * out from a phone.
 *
 * `account` is the slot for the server-rendered account block. It has to
 * arrive as a child rather than be imported here: it reads the session and
 * carries the sign-out Server Action, neither of which can live in a client
 * component. The layout renders it and passes it down.
 */
export function MobileNav({ account }: { account: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const panelRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  // Navigating away must close the menu. The header is sticky and survives
  // client-side navigation, so without this a tapped link leaves the menu
  // sitting open over the page it just opened. Adjusted during render rather
  // than in an effect: an effect here renders the open menu over the new page
  // for a frame and then closes it, which is the cascade the lint rule is
  // about. Closing on the link's own click instead would unmount the sign-out
  // form while its Server Action was still in flight.
  const [renderedPath, setRenderedPath] = useState(pathname);
  if (pathname !== renderedPath) {
    setRenderedPath(pathname);
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return;

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    }

    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (panelRef.current?.contains(target)) return;
      if (buttonRef.current?.contains(target)) return;
      setOpen(false);
    }

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  return (
    <div className="lg:hidden">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls="mobile-nav-panel"
        aria-label={open ? "Close menu" : "Open menu"}
        className="-mr-2 flex h-10 w-10 items-center justify-center rounded-md text-gray-700 hover:bg-black/5 hover:text-gray-900"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          viewBox="0 0 24 24"
          strokeWidth={1.75}
          stroke="currentColor"
          className="h-6 w-6"
          aria-hidden="true"
        >
          {open ? (
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
          ) : (
            <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5M3.75 17.25h16.5" />
          )}
        </svg>
      </button>

      {open && (
        <div
          ref={panelRef}
          id="mobile-nav-panel"
          /*
            Positioned against the sticky <header>, so the panel hangs below
            the bar across the full width rather than against this button.

            Opaque rather than the bar's .glass-nav: the bar sits over a dark
            video background and 95% white reads as solid there, but the panel
            hangs over the hero, whose white display type showed straight
            through it.
          */
          className="absolute left-0 right-0 top-full border-t border-black/5 bg-white shadow-lg"
        >
          <div className="container mx-auto flex flex-col px-4 py-2">
            {NAV_LINKS.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="rounded-md px-2 py-3 text-base font-medium text-gray-800 hover:bg-black/5"
              >
                {link.label}
              </Link>
            ))}
            <div className="my-2 border-t border-black/10" />
            {account}
          </div>
        </div>
      )}
    </div>
  );
}
