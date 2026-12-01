import { describe, it, expect } from "vitest";
import { formatUsd, formatUsdOrDash } from "./money";

describe("formatUsd", () => {
  it("renders cents as dollars", () => {
    expect(formatUsd(12500)).toBe("$125.00");
    expect(formatUsd(0)).toBe("$0.00");
  });

  it("groups thousands", () => {
    expect(formatUsd(125000)).toBe("$1,250.00");
    expect(formatUsd(123456789)).toBe("$1,234,567.89");
  });

  it("keeps two decimal places on odd amounts", () => {
    expect(formatUsd(1)).toBe("$0.01");
    expect(formatUsd(2049)).toBe("$20.49");
  });
});

describe("formatUsdOrDash", () => {
  it("dashes only when there is genuinely no price", () => {
    expect(formatUsdOrDash(null)).toBe("—");
    expect(formatUsdOrDash(undefined)).toBe("—");
  });

  it("renders free as free, not as absent", () => {
    // This is the drift in the copied formatPrice helpers: `if (!cents)`
    // catches 0 as well as null, so a free item shows a dash.
    expect(formatUsdOrDash(0)).toBe("$0.00");
  });

  it("agrees with formatUsd on everything priced", () => {
    for (const cents of [0, 1, 999, 12500, 125000]) {
      expect(formatUsdOrDash(cents)).toBe(formatUsd(cents));
    }
  });
});
