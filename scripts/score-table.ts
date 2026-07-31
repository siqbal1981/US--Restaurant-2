import { prisma } from "../src/db/client.js";
import { matchMenuItem, type MatchableItem } from "../src/agent/matcher.js";

const PHRASES: { label: string; phrase: string }[] = [
  { label: "exact", phrase: "pepperoni pizza" },
  { label: "exact", phrase: "chicken parm sub" },
  { label: "exact", phrase: "large veggie pizza" },
  { label: "near-exact", phrase: "a large peperoni pie please" },
  { label: "near-exact", phrase: "meat lovers" },
  { label: "near-exact", phrase: "garden salad" },
  { label: "typo", phrase: "peproni pizza" },
  { label: "typo", phrase: "buffalo chiken pizza" },
  { label: "typo", phrase: "carsar salad" },
  { label: "slang", phrase: "large peproni za" },
  { label: "slang", phrase: "gimme a hoagie" },
  { label: "slang", phrase: "pop" },
  { label: "partial", phrase: "chicken parm" },
  { label: "partial", phrase: "pizza" },
  { label: "off-menu", phrase: "sushi" },
  { label: "off-menu", phrase: "pad thai" },
  { label: "off-menu", phrase: "big mac" },
];

async function main() {
  const tenant = await prisma.tenant.findUnique({ where: { slug: "marios" } });
  if (!tenant) {
    throw new Error('Tenant "marios" not found — run `npm run seed` first.');
  }

  const menuItems = await prisma.menuItem.findMany({ where: { tenantId: tenant.id } });
  const items: MatchableItem[] = menuItems.map((m) => ({ id: m.id, name: m.name }));

  console.log(`Score table for tenant "${tenant.name}" (${items.length} items)\n`);

  for (const { label, phrase } of PHRASES) {
    const result = matchMenuItem(phrase, items);
    const top3 =
      result.status === "match"
        ? [{ item: result.item!, score: result.score! }]
        : (result.candidates ?? []).slice(0, 3);

    console.log(`[${label}] "${phrase}"  →  ${result.status}`);
    if (result.detectedSize) console.log(`  size: ${result.detectedSize}`);
    if (result.detectedNegations.length) console.log(`  negations: ${result.detectedNegations.join(", ")}`);
    for (const c of top3) {
      console.log(`  ${String(c.score).padStart(3)}  ${c.item.name}`);
    }
    console.log("");
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
