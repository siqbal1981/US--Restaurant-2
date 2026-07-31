import { prisma } from "../db/client.js";

export interface MenuModifier {
  id: string;
  menuItemId: string;
  tenantId: string;
  group: string;
  name: string;
  priceDeltaCents: number;
}

export interface MenuItemWithModifiers {
  id: string;
  tenantId: string;
  name: string;
  category: string;
  basePriceCents: number;
  available: boolean;
  altSuggestion: string | null;
  modifiers: MenuModifier[];
}

export interface TenantMenu {
  items: MenuItemWithModifiers[];
  itemsById: Map<string, MenuItemWithModifiers>;
  promptText: string;
}

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { menu: TenantMenu; loadedAt: number }>();

function buildPromptText(items: MenuItemWithModifiers[]): string {
  const byCategory = new Map<string, MenuItemWithModifiers[]>();
  for (const item of items) {
    const list = byCategory.get(item.category) ?? [];
    list.push(item);
    byCategory.set(item.category, list);
  }

  const sections: string[] = [];
  for (const [category, categoryItems] of byCategory) {
    const lines: string[] = [`${category}:`];
    for (const item of categoryItems) {
      const flag = item.available ? "" : " (currently unavailable)";
      lines.push(`- ${item.name}${flag}`);
    }

    const groupOptions = new Map<string, Set<string>>();
    for (const item of categoryItems) {
      for (const mod of item.modifiers) {
        const set = groupOptions.get(mod.group) ?? new Set<string>();
        set.add(mod.name);
        groupOptions.set(mod.group, set);
      }
    }
    for (const [group, names] of groupOptions) {
      lines.push(`  ${group} options: ${[...names].join(", ")}`);
    }

    sections.push(lines.join("\n"));
  }
  return sections.join("\n\n");
}

async function fetchMenu(tenantId: string): Promise<TenantMenu> {
  const items = await prisma.menuItem.findMany({
    where: { tenantId },
    include: { modifiers: true },
    orderBy: [{ category: "asc" }, { name: "asc" }],
  });

  const itemsById = new Map<string, MenuItemWithModifiers>();
  for (const item of items) {
    itemsById.set(item.id, item);
  }

  return { items, itemsById, promptText: buildPromptText(items) };
}

export async function loadMenu(tenantId: string, opts: { forceRefresh?: boolean } = {}): Promise<TenantMenu> {
  const cached = cache.get(tenantId);
  const fresh = cached && !opts.forceRefresh && Date.now() - cached.loadedAt < CACHE_TTL_MS;
  if (fresh) {
    return cached!.menu;
  }
  const menu = await fetchMenu(tenantId);
  cache.set(tenantId, { menu, loadedAt: Date.now() });
  return menu;
}

export function invalidateMenuCache(tenantId: string): void {
  cache.delete(tenantId);
}
