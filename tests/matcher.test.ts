import { describe, expect, it } from "vitest";
import { matchMenuItem, type MatchableItem } from "../src/agent/matcher.js";

const MENU: MatchableItem[] = [
  { id: "pepperoni", name: "Pepperoni Pizza" },
  { id: "margherita", name: "Margherita Pizza" },
  { id: "meat-lovers", name: "Meat Lovers" },
  { id: "veggie-pizza", name: "Veggie Pizza" },
  { id: "bbq-chicken-pizza", name: "BBQ Chicken Pizza" },
  { id: "hawaiian", name: "Hawaiian Pizza" },
  { id: "cheese-pizza", name: "Cheese Pizza" },
  { id: "buffalo-chicken-pizza", name: "Buffalo Chicken Pizza" },
  { id: "italian-sub", name: "Italian Sub" },
  { id: "meatball-sub", name: "Meatball Sub" },
  { id: "chicken-parm-sub", name: "Chicken Parm Sub" },
  { id: "philly-sub", name: "Philly Cheesesteak Sub" },
  { id: "veggie-sub", name: "Veggie Sub" },
];

describe("matchMenuItem — hard acceptance tests", () => {
  it('"pepperoni pizza" vs "Pepperoni Pizza" scores >= 95 and matches', () => {
    const result = matchMenuItem("pepperoni pizza", MENU);
    expect(result.status).toBe("match");
    expect(result.item?.id).toBe("pepperoni");
    expect(result.score!).toBeGreaterThanOrEqual(95);
  });

  it('"large pepperoni pizza" scores >= 90 with detectedSize=large', () => {
    const result = matchMenuItem("large pepperoni pizza", MENU);
    expect(result.status).toBe("match");
    expect(result.item?.id).toBe("pepperoni");
    expect(result.score!).toBeGreaterThanOrEqual(90);
    expect(result.detectedSize).toBe("large");
  });

  it('"peproni pizza" (typo) scores >= 80', () => {
    const result = matchMenuItem("peproni pizza", MENU);
    expect(result.status).toBe("match");
    expect(result.item?.id).toBe("pepperoni");
    expect(result.score!).toBeGreaterThanOrEqual(80);
  });

  it('"a large peperoni pie please" matches Pepperoni Pizza, size large', () => {
    const result = matchMenuItem("a large peperoni pie please", MENU);
    expect(result.status).toBe("match");
    expect(result.item?.id).toBe("pepperoni");
    expect(result.detectedSize).toBe("large");
  });

  it('"meat lovers" scores >= 85', () => {
    const result = matchMenuItem("meat lovers", MENU);
    expect(result.status).toBe("match");
    expect(result.item?.id).toBe("meat-lovers");
    expect(result.score!).toBeGreaterThanOrEqual(85);
  });

  it('"no onions large veggie pizza" matches Veggie Pizza, negations=[onions], size=large', () => {
    const result = matchMenuItem("no onions large veggie pizza", MENU);
    expect(result.status).toBe("match");
    expect(result.item?.id).toBe("veggie-pizza");
    expect(result.detectedNegations).toEqual(["onions"]);
    expect(result.detectedSize).toBe("large");
  });

  it('"pizza" alone is NOT a single confident match', () => {
    const result = matchMenuItem("pizza", MENU);
    expect(["ambiguous", "candidates"]).toContain(result.status);
  });

  it('"chicken parm" matches Chicken Parm Sub with score >= 70', () => {
    const result = matchMenuItem("chicken parm", MENU);
    expect(result.status).toBe("match");
    expect(result.item?.id).toBe("chicken-parm-sub");
    expect(result.score!).toBeGreaterThanOrEqual(70);
  });

  it.each(["sushi", "pad thai", "big mac"])('"%s" is not_found (score < 45)', (phrase) => {
    const result = matchMenuItem(phrase, MENU);
    expect(result.status).toBe("not_found");
  });
});

describe("matchMenuItem — supporting behavior", () => {
  it("resolves slang synonyms (za -> pizza)", () => {
    const result = matchMenuItem("large peproni za", MENU);
    expect(result.status).toBe("match");
    expect(result.item?.id).toBe("pepperoni");
    expect(result.detectedSize).toBe("large");
  });

  it("resolves hoagie -> sub synonym for an ambiguous partial query", () => {
    const result = matchMenuItem("italian hoagie", MENU);
    expect(result.status).toBe("match");
    expect(result.item?.id).toBe("italian-sub");
  });
});
