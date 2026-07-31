import { describe, expect, it } from "vitest";
import { fmt, priceOrder, spokenPrice, type PriceableMenuItem } from "../src/tenant/pricing.js";

const TENANT_ID = "tenant-1";
const OTHER_TENANT_ID = "tenant-2";

const pepperoniPizza: PriceableMenuItem = {
  id: "pepperoni",
  tenantId: TENANT_ID,
  name: "Pepperoni Pizza",
  basePriceCents: 1299,
  modifiers: [
    { id: "size-small", menuItemId: "pepperoni", tenantId: TENANT_ID, group: "size", name: "Small", priceDeltaCents: 0 },
    { id: "size-medium", menuItemId: "pepperoni", tenantId: TENANT_ID, group: "size", name: "Medium", priceDeltaCents: 300 },
    { id: "size-large", menuItemId: "pepperoni", tenantId: TENANT_ID, group: "size", name: "Large", priceDeltaCents: 500 },
    { id: "extra-cheese", menuItemId: "pepperoni", tenantId: TENANT_ID, group: "topping", name: "Extra Cheese", priceDeltaCents: 200 },
    { id: "mushrooms", menuItemId: "pepperoni", tenantId: TENANT_ID, group: "topping", name: "Mushrooms", priceDeltaCents: 150 },
  ],
};

const gardenSalad: PriceableMenuItem = {
  id: "garden-salad",
  tenantId: TENANT_ID,
  name: "Garden Salad",
  basePriceCents: 699,
  modifiers: [
    { id: "add-chicken", menuItemId: "garden-salad", tenantId: TENANT_ID, group: "option", name: "Add Chicken", priceDeltaCents: 400 },
  ],
};

const italianSub: PriceableMenuItem = {
  id: "italian-sub",
  tenantId: TENANT_ID,
  name: "Italian Sub",
  basePriceCents: 999,
  modifiers: [
    { id: "toasted", menuItemId: "italian-sub", tenantId: TENANT_ID, group: "option", name: "Toasted", priceDeltaCents: 0 },
  ],
};

// A modifier that legitimately belongs to a *different* item, used to prove
// cross-item modifier rejection.
const otherItemModifier = {
  id: "foreign-mod",
  menuItemId: "garden-salad",
  tenantId: TENANT_ID,
  group: "option",
  name: "Add Chicken",
  priceDeltaCents: 400,
};

function buildMenuMap(...items: PriceableMenuItem[]): Map<string, PriceableMenuItem> {
  return new Map(items.map((item) => [item.id, item]));
}

describe("priceOrder", () => {
  it("prices a plain item with no modifiers", () => {
    const result = priceOrder(
      [{ menuItemId: "italian-sub", quantity: 1, modifierIds: [] }],
      buildMenuMap(italianSub),
      825
    );
    expect(result.lines[0]!.unitPriceCents).toBe(999);
    expect(result.subtotalCents).toBe(999);
  });

  it("applies a size delta modifier", () => {
    const result = priceOrder(
      [{ menuItemId: "pepperoni", quantity: 1, modifierIds: ["size-large"] }],
      buildMenuMap(pepperoniPizza),
      825
    );
    expect(result.lines[0]!.unitPriceCents).toBe(1299 + 500);
  });

  it("applies multiple topping modifiers together", () => {
    const result = priceOrder(
      [{ menuItemId: "pepperoni", quantity: 1, modifierIds: ["size-large", "extra-cheese", "mushrooms"] }],
      buildMenuMap(pepperoniPizza),
      825
    );
    expect(result.lines[0]!.unitPriceCents).toBe(1299 + 500 + 200 + 150);
  });

  it("multiplies unit price by quantity for qty x modifiers", () => {
    const result = priceOrder(
      [{ menuItemId: "pepperoni", quantity: 3, modifierIds: ["size-medium"] }],
      buildMenuMap(pepperoniPizza),
      825
    );
    const unit = 1299 + 300;
    expect(result.lines[0]!.lineTotalCents).toBe(unit * 3);
    expect(result.subtotalCents).toBe(unit * 3);
  });

  it("sums subtotal across multiple lines", () => {
    const result = priceOrder(
      [
        { menuItemId: "pepperoni", quantity: 1, modifierIds: ["size-small"] },
        { menuItemId: "italian-sub", quantity: 2, modifierIds: [] },
      ],
      buildMenuMap(pepperoniPizza, italianSub),
      825
    );
    expect(result.subtotalCents).toBe(1299 + 999 * 2);
  });

  it("rounds tax at a standard rate", () => {
    const result = priceOrder(
      [{ menuItemId: "italian-sub", quantity: 1, modifierIds: [] }],
      buildMenuMap(italianSub),
      825
    );
    expect(result.taxCents).toBe(Math.round(999 * 825 / 10000));
    expect(result.totalCents).toBe(result.subtotalCents + result.taxCents);
  });

  it("handles the tax rounding edge case ($10.01 @ 825bps)", () => {
    const menuItem: PriceableMenuItem = {
      id: "edge-item",
      tenantId: TENANT_ID,
      name: "Edge Item",
      basePriceCents: 1001,
      modifiers: [],
    };
    const result = priceOrder(
      [{ menuItemId: "edge-item", quantity: 1, modifierIds: [] }],
      buildMenuMap(menuItem),
      825
    );
    // 1001 * 825 / 10000 = 82.5825 -> rounds to 83
    expect(result.taxCents).toBe(83);
    expect(result.totalCents).toBe(1084);
  });

  it("treats notes as free text, never priced", () => {
    const result = priceOrder(
      [{ menuItemId: "pepperoni", quantity: 1, modifierIds: ["size-small"], note: "no onions on half" }],
      buildMenuMap(pepperoniPizza),
      825
    );
    expect(result.lines[0]!.note).toBe("no onions on half");
    expect(result.lines[0]!.unitPriceCents).toBe(1299);
  });

  it("throws on an unknown menu item id", () => {
    expect(() =>
      priceOrder([{ menuItemId: "does-not-exist", quantity: 1, modifierIds: [] }], buildMenuMap(italianSub), 825)
    ).toThrow();
  });

  it("throws when a modifier belongs to a different item (cross-item rejection)", () => {
    const tamperedItem: PriceableMenuItem = {
      ...pepperoniPizza,
      modifiers: [...pepperoniPizza.modifiers, otherItemModifier],
    };
    expect(() =>
      priceOrder(
        [{ menuItemId: "pepperoni", quantity: 1, modifierIds: ["foreign-mod"] }],
        buildMenuMap(tamperedItem, gardenSalad),
        825
      )
    ).toThrow();
  });

  it("throws when a modifier belongs to a different tenant (cross-tenant rejection)", () => {
    const crossTenantModifier = {
      id: "cross-tenant-mod",
      menuItemId: "pepperoni",
      tenantId: OTHER_TENANT_ID,
      group: "option",
      name: "Sneaky",
      priceDeltaCents: 100,
    };
    const tamperedItem: PriceableMenuItem = {
      ...pepperoniPizza,
      modifiers: [...pepperoniPizza.modifiers, crossTenantModifier],
    };
    expect(() =>
      priceOrder(
        [{ menuItemId: "pepperoni", quantity: 1, modifierIds: ["cross-tenant-mod"] }],
        buildMenuMap(tamperedItem),
        825
      )
    ).toThrow();
  });

  it("throws on a negative resulting unit price", () => {
    const brokenItem: PriceableMenuItem = {
      id: "broken",
      tenantId: TENANT_ID,
      name: "Broken Item",
      basePriceCents: 100,
      modifiers: [{ id: "huge-discount", menuItemId: "broken", tenantId: TENANT_ID, group: "option", name: "Discount", priceDeltaCents: -500 }],
    };
    expect(() =>
      priceOrder([{ menuItemId: "broken", quantity: 1, modifierIds: ["huge-discount"] }], buildMenuMap(brokenItem), 825)
    ).toThrow();
  });
});

describe("fmt", () => {
  it("formats cents as dollars", () => {
    expect(fmt(1250)).toBe("$12.50");
    expect(fmt(100)).toBe("$1.00");
    expect(fmt(5)).toBe("$0.05");
  });
});

describe("spokenPrice", () => {
  it('speaks "twelve fifty" for $12.50', () => {
    expect(spokenPrice(1250)).toBe("twelve fifty");
  });

  it('speaks "twelve dollars" for a whole-dollar amount', () => {
    expect(spokenPrice(1200)).toBe("twelve dollars");
  });
});
