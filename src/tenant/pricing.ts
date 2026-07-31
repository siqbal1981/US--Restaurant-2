export interface PriceableModifier {
  id: string;
  menuItemId: string;
  tenantId: string;
  group: string;
  name: string;
  priceDeltaCents: number;
}

export interface PriceableMenuItem {
  id: string;
  tenantId: string;
  name: string;
  basePriceCents: number;
  modifiers: PriceableModifier[];
}

export interface OrderLineInput {
  menuItemId: string;
  quantity: number;
  modifierIds: string[];
  note?: string;
}

export interface PricedLineModifier {
  id: string;
  name: string;
  group: string;
  priceDeltaCents: number;
}

export interface PricedLine {
  menuItemId: string;
  name: string;
  quantity: number;
  modifiers: PricedLineModifier[];
  note?: string;
  unitPriceCents: number;
  lineTotalCents: number;
}

export interface PricedOrder {
  lines: PricedLine[];
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
}

/** The only place money exists. Integer cents throughout. */
export function priceOrder(
  items: OrderLineInput[],
  menuMap: Map<string, PriceableMenuItem>,
  taxRateBps: number
): PricedOrder {
  const lines: PricedLine[] = [];
  let subtotalCents = 0;

  for (const line of items) {
    const menuItem = menuMap.get(line.menuItemId);
    if (!menuItem) {
      throw new Error(`Unknown menu item: ${line.menuItemId}`);
    }

    let unitPriceCents = menuItem.basePriceCents;
    const modifiers: PricedLineModifier[] = [];

    for (const modifierId of line.modifierIds) {
      const modifier = menuItem.modifiers.find((m) => m.id === modifierId);
      if (!modifier || modifier.menuItemId !== menuItem.id || modifier.tenantId !== menuItem.tenantId) {
        throw new Error(`Modifier ${modifierId} does not belong to item ${menuItem.id}`);
      }
      unitPriceCents += modifier.priceDeltaCents;
      modifiers.push({
        id: modifier.id,
        name: modifier.name,
        group: modifier.group,
        priceDeltaCents: modifier.priceDeltaCents,
      });
    }

    if (unitPriceCents < 0) {
      throw new Error(`Negative unit price for item ${menuItem.id}`);
    }

    const lineTotalCents = unitPriceCents * line.quantity;
    subtotalCents += lineTotalCents;

    lines.push({
      menuItemId: menuItem.id,
      name: menuItem.name,
      quantity: line.quantity,
      modifiers,
      note: line.note,
      unitPriceCents,
      lineTotalCents,
    });
  }

  const taxCents = Math.round((subtotalCents * taxRateBps) / 10000);
  const totalCents = subtotalCents + taxCents;

  return { lines, subtotalCents, taxCents, totalCents };
}

export function fmt(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const remainder = abs % 100;
  return `${sign}$${dollars}.${remainder.toString().padStart(2, "0")}`;
}

const ONES = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

function spokenNumber(n: number): string {
  if (n < 20) return ONES[n]!;
  if (n < 100) {
    const tens = Math.floor(n / 10);
    const ones = n % 10;
    return ones === 0 ? TENS[tens]! : `${TENS[tens]}-${ONES[ones]}`;
  }
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  return rest === 0 ? `${ONES[hundreds]} hundred` : `${ONES[hundreds]} hundred ${spokenNumber(rest)}`;
}

/** "twelve fifty" / "twelve dollars" for voice read-back. */
export function spokenPrice(cents: number): string {
  const dollars = Math.floor(cents / 100);
  const remainder = cents % 100;
  if (remainder === 0) {
    return `${spokenNumber(dollars)} dollars`;
  }
  const remainderWords = remainder < 10 ? `oh ${spokenNumber(remainder)}` : spokenNumber(remainder);
  return `${spokenNumber(dollars)} ${remainderWords}`;
}
