import { describe, expect, it } from "vitest";
import { isOpen } from "../src/tenant/hours.js";

const TENANT = { timezone: "America/New_York", openHour: 11, closeHour: 22 };
const OVERNIGHT_TENANT = { timezone: "America/New_York", openHour: 20, closeHour: 2 };

function nyDate(hour: number): Date {
  // Construct a UTC instant that maps to the given hour in America/New_York
  // for a fixed non-DST date (Jan 15, EST = UTC-5), avoiding host-timezone
  // dependence. Date.UTC normalizes any hour overflow automatically.
  return new Date(Date.UTC(2026, 0, 15, hour, 0, 0) + 5 * 60 * 60 * 1000);
}

describe("isOpen", () => {
  it("is open during normal daytime hours", () => {
    expect(isOpen(TENANT, nyDate(14))).toBe(true);
  });

  it("is closed before opening", () => {
    expect(isOpen(TENANT, nyDate(9))).toBe(false);
  });

  it("is closed at/after closing", () => {
    expect(isOpen(TENANT, nyDate(22))).toBe(false);
  });

  it("supports an overnight window (close < open)", () => {
    expect(isOpen(OVERNIGHT_TENANT, nyDate(23))).toBe(true); // 11pm, after 8pm open
    expect(isOpen(OVERNIGHT_TENANT, nyDate(1))).toBe(true); // 1am, before 2am close
    expect(isOpen(OVERNIGHT_TENANT, nyDate(10))).toBe(false); // 10am, mid-closed window
  });
});
