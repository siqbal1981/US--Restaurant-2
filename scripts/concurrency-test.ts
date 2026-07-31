import { randomUUID } from "node:crypto";
import { getSession, closeSessionStore } from "../src/session/store.js";

const BASE_URL = process.env.CHAT_URL ?? "http://localhost:3000";
const TENANT_SLUG = "marios";
const SESSION_COUNT = 5;

async function sendChat(sessionId: string, message: string): Promise<void> {
  const res = await fetch(`${BASE_URL}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId, tenantSlug: TENANT_SLUG, message }),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  }
}

async function main() {
  const healthRes = await fetch(`${BASE_URL}/health`).catch(() => null);
  if (!healthRes?.ok) {
    throw new Error(`Server not reachable at ${BASE_URL} — start it with \`npm run dev\` first.`);
  }

  const sessions = Array.from({ length: SESSION_COUNT }, (_, i) => `concurrency-${i}-${randomUUID().slice(0, 8)}`);
  const messages = sessions.map((_, i) => `Caller${i} here — I'd like a small cheese pizza. Marker token: XK${i}Q.`);

  console.log(`Firing ${SESSION_COUNT} concurrent /chat conversations...\n`);

  await Promise.all(
    sessions.map((sessionId, i) => sendChat(sessionId, messages[i]!))
  );

  let allOk = true;

  for (let i = 0; i < sessions.length; i++) {
    const sessionId = sessions[i]!;
    const session = await getSession(sessionId);
    const stored = session?.history[0]?.content;
    const expected = messages[i];
    const ok = stored === expected;
    if (!ok) allOk = false;
    console.log(`session ${i} (${sessionId}): history matches its own message -> ${ok ? "PASS" : "FAIL"}`);
    if (!ok) {
      console.log(`    expected: "${expected}"`);
      console.log(`    stored:   "${stored}"`);
    }
  }

  const distinctIds = new Set(sessions).size;
  console.log(`\ndistinct session ids: ${distinctIds}/${SESSION_COUNT}`);
  if (distinctIds !== SESSION_COUNT) allOk = false;

  console.log(`\n=== CONCURRENCY TEST: ${allOk ? "PASS (zero cross-talk)" : "FAIL"} ===`);
  if (!allOk) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeSessionStore();
  });
