import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { prisma } from "../src/db/client.js";
import { runTurn } from "../src/agent/brain.js";
import { matchMenuItem } from "../src/agent/matcher.js";
import { loadMenu } from "../src/tenant/menu.js";
import { priceOrder, type PriceableMenuItem } from "../src/tenant/pricing.js";
import { closeSessionStore } from "../src/session/store.js";

function seedBothTenants(): void {
  console.log("Seeding both tenants...\n");
  execFileSync("npx", ["tsx", "src/db/seed.ts"], { stdio: "inherit" });
  execFileSync("npx", ["tsx", "scripts/add-tenant.ts", "examples/casa-maria.json"], { stdio: "inherit" });
}

async function converse(tenant: Awaited<ReturnType<typeof prisma.tenant.findUniqueOrThrow>>, sessionId: string, turns: string[]) {
  for (const turn of turns) {
    await runTurn(sessionId, tenant, turn);
  }
}

async function main() {
  seedBothTenants();

  const marios = await prisma.tenant.findUniqueOrThrow({ where: { slug: "marios" } });
  const casaMaria = await prisma.tenant.findUniqueOrThrow({ where: { slug: "casa-maria" } });

  let allPassed = true;

  console.log("\n=== Proof 1: menu item counts by tenant ===");
  const mariosCount = await prisma.menuItem.count({ where: { tenantId: marios.id } });
  const casaCount = await prisma.menuItem.count({ where: { tenantId: casaMaria.id } });
  console.log(`  ${marios.name}: ${mariosCount} items`);
  console.log(`  ${casaMaria.name}: ${casaCount} items`);

  console.log("\n=== Proof 2: FK constraints tying every row to tenantId ===");
  const fks = await prisma.$queryRaw<Array<{ table_name: string; constraint_name: string; column_name: string }>>`
    SELECT tc.table_name, tc.constraint_name, kcu.column_name
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name
    WHERE tc.constraint_type = 'FOREIGN KEY' AND kcu.column_name = 'tenantId'
    ORDER BY tc.table_name;
  `;
  for (const fk of fks) {
    console.log(`  ${fk.table_name}.${fk.column_name} -> ${fk.constraint_name}`);
  }

  console.log("\n=== Proof 3: Casa Maria's matcher cannot see Tony's-menu items ===");
  const casaMenu = await loadMenu(casaMaria.id, { forceRefresh: true });
  const matchResult = matchMenuItem("pepperoni pizza", casaMenu.items.map((i) => ({ id: i.id, name: i.name })));
  console.log(`  query "pepperoni pizza" against Casa Maria's menu -> status=${matchResult.status}`);
  if (matchResult.status !== "not_found") {
    allPassed = false;
    console.log("  FAIL: Casa Maria's matcher found a Tony's-only item!");
  } else {
    console.log("  PASS");
  }

  console.log("\n=== Proof 4: pricing engine rejects a cross-tenant menuItemId ===");
  const mariosMenu = await loadMenu(marios.id, { forceRefresh: true });
  const somePepperoniId = mariosMenu.items.find((i) => i.name === "Pepperoni Pizza")!.id;
  const casaPriceableMap = new Map<string, PriceableMenuItem>(
    casaMenu.items.map((i) => [
      i.id,
      { id: i.id, tenantId: i.tenantId, name: i.name, basePriceCents: i.basePriceCents, modifiers: i.modifiers },
    ])
  );
  let rejected = false;
  try {
    priceOrder([{ menuItemId: somePepperoniId, quantity: 1, modifierIds: [] }], casaPriceableMap, casaMaria.taxRateBps);
  } catch {
    rejected = true;
  }
  console.log(`  pricing a Tony's-menu item id against Casa Maria's menu map -> ${rejected ? "REJECTED" : "ACCEPTED"}`);
  if (!rejected) {
    allPassed = false;
    console.log("  FAIL: cross-tenant menuItemId was accepted!");
  } else {
    console.log("  PASS");
  }

  console.log("\n=== Proof 5: live orders each use their own tenant's tax rate ===");
  const mariosSessionId = `isolation-marios-${randomUUID().slice(0, 8)}`;
  await converse(marios, mariosSessionId, [
    "one small margherita pizza",
    "no thanks",
    "Iso Test, no phone needed",
    "yes that's right, place it",
  ]);
  const mariosOrder = await prisma.order.findUnique({
    where: { tenantId_callSid: { tenantId: marios.id, callSid: mariosSessionId } },
  });

  const casaSessionId = `isolation-casa-${randomUUID().slice(0, 8)}`;
  await converse(casaMaria, casaSessionId, [
    "one carne asada taco",
    "no thanks",
    "Iso Test, no phone needed",
    "yes that's right, place it",
  ]);
  const casaOrder = await prisma.order.findUnique({
    where: { tenantId_callSid: { tenantId: casaMaria.id, callSid: casaSessionId } },
  });

  console.log(
    `  ${marios.name} order: subtotal=${mariosOrder?.subtotalCents} tax=${mariosOrder?.taxCents} (rate ${marios.taxRateBps}bps)`
  );
  console.log(
    `  ${casaMaria.name} order: subtotal=${casaOrder?.subtotalCents} tax=${casaOrder?.taxCents} (rate ${casaMaria.taxRateBps}bps)`
  );

  const mariosExpectedTax = mariosOrder ? Math.round((mariosOrder.subtotalCents * marios.taxRateBps) / 10000) : null;
  const casaExpectedTax = casaOrder ? Math.round((casaOrder.subtotalCents * casaMaria.taxRateBps) / 10000) : null;
  const taxOk = !!mariosOrder && !!casaOrder && mariosOrder.taxCents === mariosExpectedTax && casaOrder.taxCents === casaExpectedTax;

  console.log(`  ${taxOk ? "PASS" : "FAIL"}: each order's tax matches its own tenant's rate`);
  if (!taxOk) allPassed = false;

  console.log(`\n=== ISOLATION TEST: ${allPassed ? "PASS" : "FAIL"} ===`);
  if (!allPassed) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await closeSessionStore();
  });
