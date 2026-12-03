/**
 * The primary navigation, in one place.
 *
 * The phone layout and the desktop layout render the same links from this
 * list rather than each holding its own copy. The nav has drifted before —
 * two entries pointed at pages that did not exist — and a second hand-written
 * copy for phones is how that happens again.
 */
export interface NavLink {
  href: string;
  label: string;
}

export const NAV_LINKS: readonly NavLink[] = [
  { href: "/vectors", label: "Vectors" },
  { href: "/strains", label: "Strains" },
  { href: "/pichia-protein-expression-services", label: "Services" },
];
