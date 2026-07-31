import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { prisma } from "../src/db/client.js";

const modifierSchema = z.object({
  group: z.string().min(1),
  name: z.string().min(1),
  priceDeltaCents: z.number().int(),
});

const menuItemSchema = z.object({
  name: z.string().min(1),
  category: z.string().min(1),
  basePriceCents: z.number().int().nonnegative(),
  available: z.boolean().default(true),
  altSuggestion: z.string().nullable().optional(),
  modifiers: z.array(modifierSchema).default([]),
});

const tenantJsonSchema = z.object({
  slug: z.string().min(1),
  name: z.string().min(1),
  twilioNumber: z.string().min(1),
  taxRateBps: z.number().int().nonnegative(),
  timezone: z.string().min(1),
  openHour: z.number().int().min(0).max(23),
  closeHour: z.number().int().min(0).max(23),
  fallbackSmsNumber: z.string().nullable().optional(),
  greeting: z.string().min(1),
  upsellRule: z.string().min(1),
  menu: z.array(menuItemSchema).min(1),
});

async function main() {
  const filePath = process.argv[2];
  if (!filePath) {
    console.error("Usage: tsx scripts/add-tenant.ts <path-to-tenant.json>");
    process.exitCode = 1;
    return;
  }

  const raw = await readFile(path.resolve(filePath), "utf-8");
  const parsed = tenantJsonSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    console.error("Invalid tenant JSON:", parsed.error.flatten());
    process.exitCode = 1;
    return;
  }
  const data = parsed.data;

  const tenant = await prisma.tenant.upsert({
    where: { slug: data.slug },
    update: {
      name: data.name,
      twilioNumber: data.twilioNumber,
      taxRateBps: data.taxRateBps,
      timezone: data.timezone,
      openHour: data.openHour,
      closeHour: data.closeHour,
      fallbackSmsNumber: data.fallbackSmsNumber ?? null,
      greeting: data.greeting,
      upsellRule: data.upsellRule,
    },
    create: {
      slug: data.slug,
      name: data.name,
      twilioNumber: data.twilioNumber,
      taxRateBps: data.taxRateBps,
      timezone: data.timezone,
      openHour: data.openHour,
      closeHour: data.closeHour,
      fallbackSmsNumber: data.fallbackSmsNumber ?? null,
      greeting: data.greeting,
      upsellRule: data.upsellRule,
    },
  });

  // Idempotent: wipe and rebuild this tenant's menu.
  await prisma.modifier.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.menuItem.deleteMany({ where: { tenantId: tenant.id } });

  for (const item of data.menu) {
    await prisma.menuItem.create({
      data: {
        tenantId: tenant.id,
        name: item.name,
        category: item.category,
        basePriceCents: item.basePriceCents,
        available: item.available,
        altSuggestion: item.altSuggestion ?? null,
        modifiers: item.modifiers.length
          ? { create: item.modifiers.map((m) => ({ group: m.group, name: m.name, priceDeltaCents: m.priceDeltaCents })) }
          : undefined,
      },
    });
  }

  const itemCount = await prisma.menuItem.count({ where: { tenantId: tenant.id } });
  console.log(`Onboarded tenant "${tenant.name}" (${tenant.slug}) with ${itemCount} menu items.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
