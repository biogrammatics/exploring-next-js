import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import { AuthSessionProvider } from "@/app/components/auth/session-provider";
import { UserMenu } from "@/app/components/auth/user-menu";
import { CartProvider } from "@/app/components/cart/cart-context";
import { CartIcon } from "@/app/components/cart/cart-icon";
import { BackgroundVideo } from "@/app/components/background-video";
import { MobileNav } from "@/app/components/mobile-nav";
import { Analytics } from "@/app/components/consent/analytics";
import { ConsentBanner } from "@/app/components/consent/consent-banner";
import { ConsentProvider } from "@/app/components/consent/consent-context";
import { NAV_LINKS } from "@/lib/nav";
import { isIndexable, SITE_NAME, siteUrl } from "@/lib/site";
import { TrafficBeacon } from "@/app/components/traffic-beacon";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  // Lets child pages use relative canonical URLs and relative OG images.
  metadataBase: new URL(siteUrl()),
  title: {
    // Leads with what a customer searches for rather than the company name.
    // Competitors rank on this vocabulary; "Expression in the Language of
    // Life" is a tagline, not a title.
    default: "Pichia Protein Expression CRO, Vectors & Strains | BioGrammatics",
    // Child pages set a bare title ("pGAB1") and inherit the suffix.
    template: `%s | ${SITE_NAME}`,
  },
  description:
    "Contract research in Pichia pastoris (Komagataella phaffii): custom strain development, expression feasibility studies, plus Pichia vectors and strains.",
  // Belt and braces with robots.txt while the beta is a staging copy of the
  // live Wix site. Removed automatically once SITE_INDEXABLE=true.
  robots: isIndexable() ? undefined : { index: false, follow: false },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        {/*
          Background stack. The gradients stay mounted underneath the video
          as its fallback — see the comment above `.gradient-bg` in
          globals.css for the layering and when each one paints.
        */}
        <div className="gradient-bg">
          <div className="g1" />
          <div className="g2" />
          <div className="g3" />
          <div className="g4" />
          <div className="g5" />
        </div>
        <BackgroundVideo />
        {/*
          Outside the auth and cart providers because consent is the thing
          that gates third-party scripts, and must be resolvable regardless of
          whether anyone is signed in or has a cart. <Analytics /> is the only
          route by which any third-party script enters this site; it renders
          nothing without an explicit yes.
        */}
        <ConsentProvider>
          <AuthSessionProvider>
            <CartProvider>
              <header className="glass-nav sticky top-0 z-50">
                <nav className="container mx-auto flex items-center justify-between gap-3 px-4 py-4">
                  <div className="flex items-center gap-6">
                    <Link href="/" className="text-xl font-bold text-gray-800">
                      BioGrammatics
                    </Link>
                    {/*
                      The section links and the account block are the phone
                      menu's contents below md; see components/mobile-nav.tsx
                      for why the row could not simply stay as it was.

                      "Subscriptions" linked to /subscriptions, which does not
                      exist and 404'd. The Subscription model is real but has no
                      public UI at all, so there is nothing to link to yet.

                      "Services" linked to /services, which also 404'd — from
                      the primary nav, for the business that is ~90% of revenue.
                      It pointed at the strain design wizard as an interim entry
                      point; now that the CRO services page exists it points
                      there, which is what the nav label has always promised.
                    */}
                    <div className="hidden items-center gap-6 lg:flex">
                      {NAV_LINKS.map((link) => (
                        <Link
                          key={link.href}
                          href={link.href}
                          className="text-sm font-medium text-gray-700 hover:text-gray-900"
                        >
                          {link.label}
                        </Link>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center gap-4">
                    <CartIcon />
                    <div className="hidden lg:block">
                      <UserMenu />
                    </div>
                    {/*
                      Rendered on the server here and handed to the client
                      component as a slot: it reads the session and carries the
                      sign-out Server Action.
                    */}
                    <MobileNav account={<UserMenu variant="stacked" />} />
                  </div>
                </nav>
              </header>
              {children}
            </CartProvider>
          </AuthSessionProvider>
          <ConsentBanner />
          <Analytics />
        </ConsentProvider>
        {/*
          Outside ConsentProvider on purpose. This is not a consent-gated
          tracker: it stores nothing in the browser and carries no identifier,
          so it sits beside the server-side log rather than beside Analytics,
          which renders nothing without an explicit yes. Putting it inside
          would imply a category exists for it, and `lib/consent.ts` is the
          only thing allowed to say what the site stores.
        */}
        <TrafficBeacon />
      </body>
    </html>
  );
}
