"use client";

import { useState, useEffect, useCallback } from "react";
import { useSession } from "next-auth/react";
import { CA_SALES_TAX_PERCENT, salesTaxCents } from "@/lib/sales-tax";
import Link from "next/link";
import { useCart } from "@/app/components/cart/cart-context";

interface ShippingAddress {
  name: string;
  email: string;
  phone: string;
  address1: string;
  address2: string;
  city: string;
  state: string;
  zip: string;
  country: string;
}

interface ShippingRate {
  serviceName: string;
  serviceCode: string;
  carrierCode: string;
  shipmentCost: number;
  otherCost: number;
  totalCost: number;
}

export default function CheckoutPage() {
  const { data: session, status } = useSession();
  const { items, total, clearCart } = useCart();
  const [loading, setLoading] = useState(false);
  const [createAccount, setCreateAccount] = useState(false);
  const [smsOptIn, setSmsOptIn] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<"card" | "invoice">("card");
  // Optional: send the invoice somewhere other than the ordering address,
  // which for an institutional buyer is usually accounts payable.
  const [billingContactEmail, setBillingContactEmail] = useState("");

  const [address, setAddress] = useState<ShippingAddress>({
    name: "",
    email: "",
    phone: "",
    address1: "",
    address2: "",
    city: "",
    state: "",
    zip: "",
    country: "US",
  });

  // Shipping rates
  const [shippingRates, setShippingRates] = useState<ShippingRate[]>([]);
  const [selectedRate, setSelectedRate] = useState<ShippingRate | null>(null);
  const [ratesLoading, setRatesLoading] = useState(false);
  const [ratesFallback, setRatesFallback] = useState(false);

  // Fetch user profile if logged in
  useEffect(() => {
    if (session?.user) {
      fetch("/api/account/profile")
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data) {
            setAddress({
              name: data.name || "",
              email: session.user.email || "",
              phone: data.phone || "",
              address1: data.address1 || "",
              address2: data.address2 || "",
              city: data.city || "",
              state: data.state || "",
              zip: data.zip || "",
              country: data.country || "US",
            });
          }
        })
        .catch(() => {});
    }
  }, [session]);

  // Fetch shipping rates when zip + country are filled
  const fetchShippingRates = useCallback(async () => {
    if (!address.zip || !address.country) return;

    setRatesLoading(true);
    setRatesFallback(false);

    try {
      const response = await fetch("/api/shipping/rates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          postalCode: address.zip,
          country: address.country,
          state: address.state,
          city: address.city,
        }),
      });

      const data = await response.json();

      if (data.fallback) {
        setRatesFallback(true);
        setShippingRates([]);
        setSelectedRate(null);
      } else if (data.rates && data.rates.length > 0) {
        setShippingRates(data.rates);
        // Auto-select cheapest rate
        setSelectedRate(data.rates[0]);
      } else {
        setShippingRates([]);
        setSelectedRate(null);
      }
    } catch {
      setRatesFallback(true);
      setShippingRates([]);
      setSelectedRate(null);
    } finally {
      setRatesLoading(false);
    }
  }, [address.zip, address.country, address.state, address.city]);

  // Debounce shipping rate fetch
  useEffect(() => {
    if (address.zip && address.zip.length >= 3 && address.country) {
      const timer = setTimeout(fetchShippingRates, 800);
      return () => clearTimeout(timer);
    }
  }, [address.zip, address.country, address.state, address.city, fetchShippingRates]);

  const formatPrice = (cents: number) => {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
    }).format(cents / 100);
  };

  const formatDollars = (dollars: number) => {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
    }).format(dollars);
  };

  const shippingCostCents = selectedRate
    ? Math.round(selectedRate.totalCost * 100)
    : 0;
  // Shown so the customer sees the real amount before committing. Display
  // only — checkout recomputes it server-side from the submitted address, the
  // same way it recomputes shipping, so nothing here decides what is charged.
  // Goods only: California does not tax separately stated delivery.
  const taxCents = salesTaxCents(total, {
    country: address.country,
    state: address.state,
  });

  const grandTotal = total + shippingCostCents + taxCents;

  const handleChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>
  ) => {
    setAddress({ ...address, [e.target.name]: e.target.value });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);

    try {
      const response = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: items.map((item) => ({
            productId: item.id,
            productType: item.type,
            quantity: item.quantity,
          })),
          shipping: address,
          shippingRate: selectedRate
            ? {
                serviceCode: selectedRate.serviceCode,
                serviceName: selectedRate.serviceName,
                costCents: shippingCostCents,
              }
            : null,
          createAccount: !session && createAccount,
          smsOptIn,
          paymentMethod,
          billingContactEmail:
            paymentMethod === "invoice" ? billingContactEmail : null,
        }),
      });

      const data = await response.json();

      if (data.url) {
        clearCart();
        window.location.href = data.url;
      } else {
        throw new Error(data.error || "Checkout failed");
      }
    } catch (error) {
      console.error("Checkout error:", error);
      // Surface the server's reason (e.g. "Please select a shipping method")
      // instead of a generic message.
      alert(
        error instanceof Error && error.message
          ? error.message
          : "Failed to start checkout. Please try again."
      );
    } finally {
      setLoading(false);
    }
  };

  const cartEmpty = items.length === 0;

  return (
    <main className="container mx-auto px-4 py-8">
      <h1 className="text-3xl font-bold mb-8 text-white drop-shadow-lg">
        Checkout
      </h1>

      <form onSubmit={handleSubmit}>
        <div className="grid gap-8 lg:grid-cols-3">
          <div className="lg:col-span-2 space-y-6">
            {/* Account Section */}
            {!session && status !== "loading" && (
              <div className="glass-panel p-6">
                <h2 className="text-xl font-semibold mb-4 text-gray-800">
                  Account
                </h2>
                <p className="text-gray-600 mb-4">
                  Already have an account?{" "}
                  <Link
                    href="/auth/signin?callbackUrl=/checkout"
                    className="text-blue-600 hover:underline"
                  >
                    Sign in
                  </Link>{" "}
                  for faster checkout.
                </p>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={createAccount}
                    onChange={(e) => setCreateAccount(e.target.checked)}
                    className="rounded"
                  />
                  <span className="text-gray-700">
                    Create an account for future purchases
                  </span>
                </label>
              </div>
            )}

            {session && (
              <div className="glass-panel p-6 bg-green-50/80">
                <p className="text-green-800">
                  Signed in as <strong>{session.user.email}</strong>
                </p>
              </div>
            )}

            {/* Contact Information */}
            <div className="glass-panel p-6">
              <h2 className="text-xl font-semibold mb-4 text-gray-800">
                Contact Information
              </h2>
              <div className="grid gap-4 md:grid-cols-2">
                <div className="md:col-span-2">
                  <label
                    htmlFor="email"
                    className="block text-sm font-medium text-gray-700 mb-1"
                  >
                    Email *
                  </label>
                  <input
                    type="email"
                    id="email"
                    name="email"
                    value={address.email}
                    onChange={handleChange}
                    required
                    disabled={!!session}
                    className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 disabled:bg-gray-50"
                  />
                </div>
                <div>
                  <label
                    htmlFor="name"
                    className="block text-sm font-medium text-gray-700 mb-1"
                  >
                    Full Name *
                  </label>
                  <input
                    type="text"
                    id="name"
                    name="name"
                    value={address.name}
                    onChange={handleChange}
                    required
                    className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="phone"
                    className="block text-sm font-medium text-gray-700 mb-1"
                  >
                    Phone *
                  </label>
                  <input
                    type="tel"
                    id="phone"
                    name="phone"
                    value={address.phone}
                    onChange={handleChange}
                    required
                    className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  />
                  <p className="text-xs text-gray-500 mt-1">
                    Required for FedEx shipping.
                  </p>
                </div>
              </div>
              <label className="flex items-start gap-3 mt-4 cursor-pointer">
                <input
                  type="checkbox"
                  checked={smsOptIn}
                  onChange={(e) => setSmsOptIn(e.target.checked)}
                  className="mt-0.5 h-4 w-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                />
                <span className="text-sm text-gray-700">
                  I agree to receive order confirmation and shipping notification messages via SMS. Msg &amp; data rates may apply. Reply STOP to opt out at any time. See our{" "}
                  <Link href="/terms" className="text-blue-600 hover:underline">Terms</Link> and{" "}
                  <Link href="/privacy" className="text-blue-600 hover:underline">Privacy Policy</Link>.
                </span>
              </label>
            </div>

            {/* Shipping Address */}
            <div className="glass-panel p-6">
              <h2 className="text-xl font-semibold mb-4 text-gray-800">
                Shipping Address
              </h2>
              <div className="grid gap-4 md:grid-cols-2">
                <div className="md:col-span-2">
                  <label
                    htmlFor="address1"
                    className="block text-sm font-medium text-gray-700 mb-1"
                  >
                    Address Line 1 *
                  </label>
                  <input
                    type="text"
                    id="address1"
                    name="address1"
                    value={address.address1}
                    onChange={handleChange}
                    required
                    className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  />
                </div>
                <div className="md:col-span-2">
                  <label
                    htmlFor="address2"
                    className="block text-sm font-medium text-gray-700 mb-1"
                  >
                    Address Line 2
                  </label>
                  <input
                    type="text"
                    id="address2"
                    name="address2"
                    value={address.address2}
                    onChange={handleChange}
                    placeholder="Apt, suite, unit, etc. (optional)"
                    className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="city"
                    className="block text-sm font-medium text-gray-700 mb-1"
                  >
                    City *
                  </label>
                  <input
                    type="text"
                    id="city"
                    name="city"
                    value={address.city}
                    onChange={handleChange}
                    required
                    className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="state"
                    className="block text-sm font-medium text-gray-700 mb-1"
                  >
                    State / Province *
                  </label>
                  <input
                    type="text"
                    id="state"
                    name="state"
                    value={address.state}
                    onChange={handleChange}
                    required
                    className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="zip"
                    className="block text-sm font-medium text-gray-700 mb-1"
                  >
                    ZIP / Postal Code *
                  </label>
                  <input
                    type="text"
                    id="zip"
                    name="zip"
                    value={address.zip}
                    onChange={handleChange}
                    required
                    className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="country"
                    className="block text-sm font-medium text-gray-700 mb-1"
                  >
                    Country *
                  </label>
                  <select
                    id="country"
                    name="country"
                    value={address.country}
                    onChange={handleChange}
                    required
                    className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  >
                    <option value="US">United States</option>
                    <option value="CA">Canada</option>
                    <option value="GB">United Kingdom</option>
                    <option value="DE">Germany</option>
                    <option value="FR">France</option>
                    <option value="AU">Australia</option>
                    <option value="JP">Japan</option>
                    <option value="CN">China</option>
                    <option value="KR">South Korea</option>
                    <option value="IN">India</option>
                    <option value="BR">Brazil</option>
                    <option value="MX">Mexico</option>
                    <option value="CH">Switzerland</option>
                    <option value="NL">Netherlands</option>
                    <option value="SE">Sweden</option>
                    <option value="DK">Denmark</option>
                    <option value="NO">Norway</option>
                    <option value="SG">Singapore</option>
                    <option value="IL">Israel</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Shipping Method */}
            <div className="glass-panel p-6">
              <h2 className="text-xl font-semibold mb-4 text-gray-800">
                Shipping Method
              </h2>

              {ratesLoading && (
                <div className="flex items-center gap-2 text-gray-500 py-4">
                  <svg
                    className="animate-spin h-5 w-5"
                    viewBox="0 0 24 24"
                    fill="none"
                  >
                    <circle
                      className="opacity-25"
                      cx="12"
                      cy="12"
                      r="10"
                      stroke="currentColor"
                      strokeWidth="4"
                    />
                    <path
                      className="opacity-75"
                      fill="currentColor"
                      d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                    />
                  </svg>
                  Calculating shipping rates...
                </div>
              )}

              {!ratesLoading && ratesFallback && (
                <p className="text-gray-500 py-4">
                  Shipping rates are temporarily unavailable. You can complete
                  your order now; shipping will be invoiced separately.
                </p>
              )}

              {!ratesLoading &&
                !ratesFallback &&
                shippingRates.length === 0 &&
                (!address.zip || address.zip.length < 3) && (
                  <p className="text-gray-500 py-4">
                    Enter your shipping address to see available rates.
                  </p>
                )}

              {!ratesLoading &&
                !ratesFallback &&
                shippingRates.length === 0 &&
                address.zip &&
                address.zip.length >= 3 && (
                  <p className="text-gray-500 py-4">
                    No shipping rates available for this destination.
                  </p>
                )}

              {!ratesLoading && shippingRates.length > 0 && (
                <div className="space-y-2">
                  {shippingRates.map((rate) => (
                    <label
                      key={rate.serviceCode}
                      className={`flex items-center justify-between p-3 rounded-lg border cursor-pointer transition-colors ${
                        selectedRate?.serviceCode === rate.serviceCode
                          ? "border-blue-500 bg-blue-50"
                          : "border-gray-200 hover:bg-gray-50"
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <input
                          type="radio"
                          name="shippingRate"
                          value={rate.serviceCode}
                          checked={
                            selectedRate?.serviceCode === rate.serviceCode
                          }
                          onChange={() => setSelectedRate(rate)}
                          className="text-blue-600"
                        />
                        <span className="font-medium text-gray-800">
                          {rate.serviceName}
                        </span>
                      </div>
                      <span className="font-semibold text-gray-800">
                        {formatDollars(rate.totalCost)}
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Order Summary */}
          <div>
            <div className="glass-panel p-6 sticky top-20">
              <h2 className="text-lg font-semibold mb-4 text-gray-800">
                Order Summary
              </h2>
              {cartEmpty ? (
                <div className="text-center py-6">
                  <p className="text-gray-500 mb-4">Your cart is empty</p>
                  <Link
                    href="/vectors"
                    className="text-blue-600 hover:underline"
                  >
                    Browse Vectors
                  </Link>
                </div>
              ) : (
                <>
                  <div className="divide-y divide-gray-200 mb-4">
                    {items.map((item) => (
                      <div key={item.id} className="py-3 flex justify-between">
                        <div>
                          <p className="font-medium text-gray-800">{item.name}</p>
                          <p className="text-sm text-gray-500">
                            Qty: {item.quantity}
                          </p>
                        </div>
                        <p className="text-gray-800">
                          {formatPrice(item.price * item.quantity)}
                        </p>
                      </div>
                    ))}
                  </div>
                  <div className="border-t border-gray-200 pt-4 space-y-2">
                    <div className="flex justify-between">
                      <span className="text-gray-600">Subtotal</span>
                      <span className="text-gray-800">{formatPrice(total)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-gray-600">Shipping</span>
                      {selectedRate ? (
                        <span className="text-gray-800">
                          {formatDollars(selectedRate.totalCost)}
                        </span>
                      ) : (
                        <span className="text-gray-400 text-sm">
                          {ratesLoading ? "Calculating..." : "Select above"}
                        </span>
                      )}
                    </div>
                    {/* Only when charged: a "$0.00 tax" row on an out-of-state
                        order raises a question with no interesting answer. */}
                    {taxCents > 0 && (
                      <div className="flex justify-between">
                        <span className="text-gray-600">
                          CA sales tax
                          <span className="text-gray-400 text-xs">
                            {" "}
                            ({CA_SALES_TAX_PERCENT}%)
                          </span>
                        </span>
                        <span className="text-gray-800">
                          {formatPrice(taxCents)}
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="border-t border-gray-200 pt-4 mt-4 mb-6">
                    <div className="flex justify-between font-semibold text-lg">
                      <span className="text-gray-800">Total</span>
                      <span className="text-gray-800">
                        {formatPrice(grandTotal)}
                      </span>
                    </div>
                  </div>
                  <fieldset className="border-t border-gray-200 pt-4 mb-4">
                      <legend className="sr-only">Payment method</legend>
                      <p className="text-sm font-medium text-gray-800 mb-2">
                        How would you like to pay?
                      </p>
                      <label className="flex items-start gap-2 mb-2 cursor-pointer">
                        <input
                          type="radio"
                          name="paymentMethod"
                          value="card"
                          checked={paymentMethod === "card"}
                          onChange={() => setPaymentMethod("card")}
                          className="mt-1"
                        />
                        <span className="text-sm text-gray-700">
                          <span className="font-medium">Pay by card now</span>
                          <br />
                          You will be taken to our payment provider.
                        </span>
                      </label>
                      <label className="flex items-start gap-2 cursor-pointer">
                        <input
                          type="radio"
                          name="paymentMethod"
                          value="invoice"
                          checked={paymentMethod === "invoice"}
                          onChange={() => setPaymentMethod("invoice")}
                          className="mt-1"
                        />
                        <span className="text-sm text-gray-700">
                          <span className="font-medium">Request an invoice</span>
                          <br />
                          For purchase orders and accounts paying on terms.
                          We email a Net 30 invoice as soon as you place the
                          order, payable by card or bank transfer. Your order
                          ships straight away.
                        </span>
                      </label>

                      {paymentMethod === "invoice" && (
                        <div className="mt-3 pl-6">
                          <label
                            htmlFor="billing-contact-email"
                            className="block text-sm font-medium text-gray-800 mb-1"
                          >
                            Send the invoice to a different address?{" "}
                            <span className="font-normal text-gray-500">
                              (optional)
                            </span>
                          </label>
                          <input
                            id="billing-contact-email"
                            type="email"
                            value={billingContactEmail}
                            onChange={(e) =>
                              setBillingContactEmail(e.target.value)
                            }
                            placeholder={address.email || "accounts@example.edu"}
                            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm"
                          />
                          <p className="mt-1 text-xs text-gray-500">
                            For accounts payable or a purchasing department.
                            Leave blank to send it to {address.email || "you"}.
                          </p>
                        </div>
                      )}
                    </fieldset>
                  <button
                    type="submit"
                    disabled={loading || (!selectedRate && !ratesFallback)}
                    className="w-full bg-blue-600 text-white py-3 rounded-lg hover:bg-blue-700 font-medium disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    {loading
                      ? "Processing..."
                      : paymentMethod === "invoice"
                        ? "Place order and request invoice"
                        : "Continue to Payment"}
                  </button>
                  <Link
                    href="/cart"
                    className="block w-full text-center py-3 text-gray-600 hover:text-gray-900 mt-2"
                  >
                    Back to Cart
                  </Link>
                </>
              )}
            </div>
          </div>
        </div>
      </form>
    </main>
  );
}
