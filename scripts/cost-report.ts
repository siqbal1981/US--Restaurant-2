import { prisma } from "../src/db/client.js";

// Approximate Claude Sonnet-class pricing (USD per million tokens). Adjust
// if actual model pricing differs.
const INPUT_COST_PER_MILLION = 3.0;
const OUTPUT_COST_PER_MILLION = 15.0;
const COST_BAR_USD = 0.35;

async function main() {
  const completedCalls = await prisma.callLog.findMany({ where: { outcome: "completed" } });

  if (completedCalls.length === 0) {
    console.log("No completed calls found in CallLog yet — run a real (or live-test) call through to submission first.");
    return;
  }

  const avgInputTokens = completedCalls.reduce((sum, c) => sum + c.inputTokens, 0) / completedCalls.length;
  const avgOutputTokens = completedCalls.reduce((sum, c) => sum + c.outputTokens, 0) / completedCalls.length;
  const avgCostUsd =
    (avgInputTokens / 1_000_000) * INPUT_COST_PER_MILLION + (avgOutputTokens / 1_000_000) * OUTPUT_COST_PER_MILLION;

  console.log(`Completed calls: ${completedCalls.length}`);
  console.log(`Avg input tokens/call: ${avgInputTokens.toFixed(0)}`);
  console.log(`Avg output tokens/call: ${avgOutputTokens.toFixed(0)}`);
  console.log(`Avg estimated cost/call: $${avgCostUsd.toFixed(4)}`);
  console.log(`Bar: < $${COST_BAR_USD.toFixed(2)}/call -> ${avgCostUsd < COST_BAR_USD ? "PASS" : "FAIL"}`);

  if (avgCostUsd >= COST_BAR_USD) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
