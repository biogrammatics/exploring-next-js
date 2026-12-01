import Link from "next/link";
import { DismissToReturn } from "@/app/components/dismiss-to-return";
import { CookiePreferencesButton } from "@/app/components/consent/cookie-preferences-button";
import {
  CONSENT_CATEGORIES,
  ESSENTIAL_STORAGE,
  THIRD_PARTIES,
  availableCategories,
} from "@/lib/consent";
import { LEGAL_DOCUMENT_DATE } from "@/lib/site";

export const metadata = {
  // Bare title: the root layout's template appends "| BioGrammatics".
  title: "Cookie Policy",
  description:
    "Exactly what BioGrammatics stores in your browser, and how to change it. No advertising or cross-site tracking.",
};

/**
 * This page renders from lib/consent.ts, which is also what drives the consent
 * banner and the script gate. That is deliberate.
 *
 * What was here before was unmodified create-next-app boilerplate describing a
 * different website: Google Analytics cookies (_ga, _gid, _gat), a Marketing
 * Cookies category for "ad targeting and campaign measurement", and the
 * promises "Accept or reject non-essential cookies when you first visit" and
 * "Change your cookie preferences at any time". None of it was true. There was
 * no analytics, no ad tag, no banner and no preferences UI anywhere on the
 * site. Overstating what you collect is merely odd; promising a control that
 * does not exist is a representation you cannot honour, and it is the first
 * thing a pharmaceutical customer's procurement review looks for.
 *
 * Generating the page from the same constants as the gate means the two cannot
 * disagree again. Add a tracker to CONSENT_CATEGORIES and it appears here, in
 * the banner, and in the toggle together.
 */

export default function CookiePolicyPage() {
  const optional = availableCategories();

  return (
    <DismissToReturn>
      <div className="bg-white rounded-xl border border-gray-200 p-8">
        <h1 className="text-3xl font-bold text-gray-900 mb-2">Cookie Policy</h1>
        <p className="text-gray-500 mb-8">Last updated: {LEGAL_DOCUMENT_DATE}</p>

        <div className="space-y-8 text-gray-700">
          <section>
            <p className="text-lg">
              This page lists everything this website stores in your browser. It is a short
              list, and it is generated from the same code that does the storing, so it cannot
              drift out of date.
            </p>
          </section>

          {/* Essential */}
          <section>
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-xl font-semibold text-gray-900">
                Essential &mdash; always on
              </h2>
              <span className="text-xs bg-green-100 text-green-800 px-2 py-1 rounded">
                No consent needed
              </span>
            </div>
            <p className="mb-4">
              These are what make the site work at all. We do not ask permission for them,
              because without them you could not sign in, keep a cart, or record an answer to
              the question on this page. None of them track you anywhere else.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="text-left border-b border-gray-200">
                    <th className="py-2 pr-4 font-semibold text-gray-900">Name</th>
                    <th className="py-2 pr-4 font-semibold text-gray-900">Type</th>
                    <th className="py-2 pr-4 font-semibold text-gray-900">What it does</th>
                    <th className="py-2 font-semibold text-gray-900">How long</th>
                  </tr>
                </thead>
                <tbody>
                  {ESSENTIAL_STORAGE.map((item) => (
                    <tr key={item.name} className="border-b border-gray-100 align-top">
                      <td className="py-3 pr-4 font-mono text-xs text-gray-900">{item.name}</td>
                      <td className="py-3 pr-4 whitespace-nowrap">{item.kind}</td>
                      <td className="py-3 pr-4">{item.purpose}</td>
                      <td className="py-3 whitespace-nowrap">{item.lifetime}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Optional */}
          <section>
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-xl font-semibold text-gray-900">Optional &mdash; your choice</h2>
              <span className="text-xs bg-blue-100 text-blue-800 px-2 py-1 rounded">
                {optional.length > 0 ? "Off until you say yes" : "None in use"}
              </span>
            </div>

            {optional.length > 0 ? (
              <>
                <p className="mb-4">
                  Nothing in this section runs until you choose it, and switching it off takes
                  effect immediately.
                </p>
                <div className="space-y-4">
                  {optional.map((category) => (
                    <div key={category.id} className="bg-gray-50 rounded-lg p-4">
                      <h3 className="font-semibold text-gray-900 mb-1">{category.label}</h3>
                      <p className="text-sm mb-2">{category.summary}</p>
                      <div className="text-xs text-gray-500">
                        <strong>Stores:</strong> {category.stores} &middot;{" "}
                        <strong>Lifetime:</strong> {category.lifetime}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <p>
                There are currently none. This site runs no analytics, no advertising tags, no
                social media buttons and no third-party scripts of any kind on its own pages, so
                there is nothing optional to consent to and no banner to dismiss. If that ever
                changes, the options will be listed here and you will be asked before anything
                is set.
              </p>
            )}
          </section>

          {/* Your choices */}
          {optional.length > 0 && (
            <section>
              <h2 className="text-xl font-semibold text-gray-900 mb-3">Your choices</h2>
              <p className="mb-4">
                You can say no, and you can change your mind later just as easily. We keep your
                answer for six months and then ask again.
              </p>
              <CookiePreferencesButton />
            </section>
          )}

          {/* What we don't do */}
          <section>
            <h2 className="text-xl font-semibold text-gray-900 mb-3">What we do not do</h2>
            <ul className="list-disc list-inside space-y-1 ml-4">
              <li>We do not display advertising on this website.</li>
              <li>
                We do not use advertising or retargeting cookies, and we set nothing that
                follows you to other websites.
              </li>
              <li>We do not sell or share your personal information with advertisers.</li>
              <li>
                We do not load social media widgets, embedded video players, chat widgets or
                comment systems, all of which commonly track visitors.
              </li>
            </ul>
            {CONSENT_CATEGORIES.length > 0 && optional.length === 0 && (
              <p className="mt-3 text-sm text-gray-500">
                Analytics is built into this site but switched off in this deployment. If it is
                ever enabled, it will appear in the Optional section above and you will be asked
                first.
              </p>
            )}
          </section>

          {/*
            Counting visits is not a cookie, but it is measurement, and leaving
            it unsaid is how a cookie policy becomes untrue (AUDIT M57). It is
            described here rather than offered as a consent category because
            there is nothing to consent to: it stores nothing in the browser
            and keeps no identifier, so `lib/consent.ts` has no entry for it.
          */}
          <section>
            <h2 className="text-xl font-semibold text-gray-900 mb-3">
              How we count visits
            </h2>
            <p className="mb-3">
              We count how often each public page is read, so that we can tell which
              pages are useful and which search engines and AI assistants are reading
              the site. Most of this happens on our own server as it answers each
              request. A small script in the page also tells us when you move from one
              page to another, because that part is invisible to the server.
            </p>
            <p className="mb-3">
              What is recorded is the page address, the time, the kind of browser or
              robot that asked for it, and the website you came from &mdash; the site
              name only, never the full link or anything you typed into a search box.
              Nothing is stored in your browser, nothing identifies you, and nothing
              links one page view to another or to any order or account. There is no
              consent choice for this because there is nothing to consent to: we are
              not storing anything on your device.
            </p>
            <p>
              Pages behind sign-in, your cart and the checkout are never counted.
            </p>
          </section>

          {/* Third parties */}
          <section>
            <h2 className="text-xl font-semibold text-gray-900 mb-3">Other companies</h2>
            <ul className="space-y-3">
              {THIRD_PARTIES.map((party) => (
                <li key={party.name}>
                  <strong className="text-gray-900">{party.name}.</strong> {party.when}{" "}
                  <a
                    href={party.policyUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-blue-600 hover:underline"
                  >
                    Their privacy policy
                  </a>
                  .
                </li>
              ))}
            </ul>
          </section>

          {/* Browser controls */}
          <section>
            <h2 className="text-xl font-semibold text-gray-900 mb-3">
              Controlling cookies in your browser
            </h2>
            <p className="mb-3">
              Whatever we do, your browser has the final say. Clearing cookies for this site
              will sign you out and will reset your answer above; clearing local storage will
              empty your cart.
            </p>
            <ul className="list-disc list-inside space-y-1 ml-4">
              <li>
                <a
                  href="https://support.google.com/chrome/answer/95647"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-600 hover:underline"
                >
                  Google Chrome
                </a>
              </li>
              <li>
                <a
                  href="https://support.mozilla.org/en-US/kb/cookies-information-websites-store-on-your-computer"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-600 hover:underline"
                >
                  Mozilla Firefox
                </a>
              </li>
              <li>
                <a
                  href="https://support.apple.com/guide/safari/manage-cookies-sfri11471/mac"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-600 hover:underline"
                >
                  Safari
                </a>
              </li>
              <li>
                <a
                  href="https://support.microsoft.com/en-us/windows/delete-and-manage-cookies-168dab11-0753-043d-7c16-ede5947fc64d"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-600 hover:underline"
                >
                  Microsoft Edge
                </a>
              </li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-gray-900 mb-3">Changes to this policy</h2>
            <p>
              If we add anything that stores data in your browser, this page changes in the same
              release, and anything optional is switched off until you say otherwise.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-gray-900 mb-3">Contact</h2>
            <p>
              Questions about any of this:{" "}
              <a
                href="mailto:privacy@biogrammatics.com"
                className="text-blue-600 hover:underline"
              >
                privacy@biogrammatics.com
              </a>
            </p>
          </section>

          <div className="flex flex-wrap gap-4 pt-4 border-t">
            <Link href="/privacy" className="text-blue-600 hover:underline">
              View Privacy Policy
            </Link>
          </div>
        </div>
      </div>
    </DismissToReturn>
  );
}
