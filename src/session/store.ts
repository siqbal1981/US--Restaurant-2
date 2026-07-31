import { Redis } from "ioredis";
import { config } from "../config.js";

export interface SessionCartLine {
  menuItemId: string;
  name: string;
  quantity: number;
  modifierIds: string[];
  note?: string;
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface Session {
  tenantId: string;
  history: ChatTurn[]; // capped at last 30
  cart: SessionCartLine[];
  orderSubmitted: boolean; // GUARD LAYER 1 feeds prompt
  orderId?: string;
  orderTotalCents?: number;
  upsellOffered: boolean;
  escalated: boolean;
  startedAt: number;
}

export const TTL_SECONDS = 900;
const MAX_HISTORY = 30;

const redis = config.REDIS_URL ? new Redis(config.REDIS_URL) : null;
const memoryStore = new Map<string, { value: string; expiresAt: number }>();

if (!redis) {
  console.warn(
    "[session/store] REDIS_URL not set — using in-memory session store (dev only, not multi-instance safe)"
  );
}

function memoryGet(key: string): string | null {
  const entry = memoryStore.get(key);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    memoryStore.delete(key);
    return null;
  }
  return entry.value;
}

function memorySet(key: string, value: string, ttlSeconds: number): void {
  memoryStore.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
}

/** Generic raw key access — also used for the voice resume:{tenantId}:{callerNumber} mapping (Part 7). */
export async function getRaw(key: string): Promise<string | null> {
  if (redis) return redis.get(key);
  return memoryGet(key);
}

export async function setRaw(key: string, value: string, ttlSeconds: number = TTL_SECONDS): Promise<void> {
  if (redis) {
    await redis.set(key, value, "EX", ttlSeconds);
    return;
  }
  memorySet(key, value, ttlSeconds);
}

export async function deleteRaw(key: string): Promise<void> {
  if (redis) {
    await redis.del(key);
    return;
  }
  memoryStore.delete(key);
}

function sessionKey(sessionId: string): string {
  return `session:${sessionId}`;
}

export async function getSession(sessionId: string): Promise<Session | null> {
  const raw = await getRaw(sessionKey(sessionId));
  if (!raw) return null;
  return JSON.parse(raw) as Session;
}

export function createSession(tenantId: string): Session {
  return {
    tenantId,
    history: [],
    cart: [],
    orderSubmitted: false,
    upsellOffered: false,
    escalated: false,
    startedAt: Date.now(),
  };
}

export async function saveSession(sessionId: string, session: Session): Promise<void> {
  if (session.history.length > MAX_HISTORY) {
    session.history = session.history.slice(-MAX_HISTORY);
  }
  await setRaw(sessionKey(sessionId), JSON.stringify(session), TTL_SECONDS);
}

export async function getOrCreateSession(sessionId: string, tenantId: string): Promise<Session> {
  const existing = await getSession(sessionId);
  if (existing) return existing;
  const fresh = createSession(tenantId);
  await saveSession(sessionId, fresh);
  return fresh;
}

export async function deleteSession(sessionId: string): Promise<void> {
  await deleteRaw(sessionKey(sessionId));
}

/** Closes the Redis connection. Call from one-shot scripts so the process can exit; the long-running server closes it on SIGTERM instead. */
export async function closeSessionStore(): Promise<void> {
  if (redis) {
    await redis.quit();
  }
}

/** Real round-trip check for /health. No Redis configured (dev fallback) counts as healthy. */
export async function pingRedis(): Promise<boolean> {
  if (!redis) return true;
  try {
    return (await redis.ping()) === "PONG";
  } catch {
    return false;
  }
}

/** Fixed-window counter, e.g. "N calls per minute". Dev fallback (no REDIS_URL) skips limiting entirely. */
export async function checkRateLimit(key: string, windowSeconds: number, max: number): Promise<boolean> {
  if (!redis) return true;
  const count = await redis.incr(key);
  if (count === 1) {
    await redis.expire(key, windowSeconds);
  }
  return count <= max;
}

/** Caps in-flight concurrent work under `key`; dev fallback (no REDIS_URL) skips limiting entirely. */
export async function withConcurrencySlot<T>(
  key: string,
  max: number,
  fn: () => Promise<T>
): Promise<{ ok: true; value: T } | { ok: false }> {
  if (!redis) return { ok: true, value: await fn() };

  const count = await redis.incr(key);
  if (count === 1) {
    await redis.expire(key, 30); // safety TTL in case a crash skips the decrement below
  }
  if (count > max) {
    await redis.decr(key);
    return { ok: false };
  }
  try {
    return { ok: true, value: await fn() };
  } finally {
    await redis.decr(key);
  }
}
