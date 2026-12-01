import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { GET } from "./route";
import { isLoggablePath } from "@/lib/request-log";

describe("GET /api/health", () => {
  it("answers 200 without caching", async () => {
    const response = GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.text()).resolves.toBe("ok");
  });

  it("is excluded from the traffic log", () => {
    // The whole point of the path. Render pings it every five seconds; logged,
    // that is 17,280 phantom visits a day to whatever path it lives on.
    expect(isLoggablePath("/api/health")).toBe(false);
  });

  it("touches nothing", () => {
    // A liveness probe that queries the database turns a degraded database
    // into an outage: Render answers a failing check by restarting the web
    // service. Asserted against the source because an import added later
    // would not otherwise fail any test here.
    const source = readFileSync(new URL("./route.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/^import\s/m);
  });
});
