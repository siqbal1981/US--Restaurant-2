import twilio from "twilio";
import type { Order } from "@prisma/client";
import { config } from "./config.js";
import { fmt } from "./tenant/pricing.js";
import type { PricedOrder, PricedLine } from "./tenant/pricing.js";

interface SmsTenant {
  name: string;
  fallbackSmsNumber: string | null;
  twilioNumber: string;
}

const client =
  config.TWILIO_ACCOUNT_SID && config.TWILIO_AUTH_TOKEN
    ? twilio(config.TWILIO_ACCOUNT_SID, config.TWILIO_AUTH_TOKEN)
    : null;

function shortId(orderId: string): string {
  return orderId.slice(-6).toUpperCase();
}

function formatLine(line: PricedLine): string {
  const sizeMod = line.modifiers.find((m) => m.group === "size");
  const otherMods = line.modifiers.filter((m) => m.group !== "size").map((m) => m.name);
  const label = `${sizeMod ? `${sizeMod.name} ` : ""}${line.name}`;
  const extras = [...otherMods, ...(line.note ? [line.note] : [])];
  const suffix = extras.length ? ` (${extras.join(", ")})` : "";
  return `${line.quantity}x ${label}${suffix}`;
}

function buildRestaurantMessage(order: Order, priced: PricedOrder): string {
  const lines = priced.lines.map(formatLine).join("\n");
  const totals = `Subtotal ${fmt(priced.subtotalCents)}  Tax ${fmt(priced.taxCents)}  TOTAL ${fmt(priced.totalCents)}`;
  const scheduled = order.scheduledForReopen ? "\n⏰ SCHEDULED FOR REOPEN" : "";
  return [
    `🍕 NEW PICKUP ORDER #${shortId(order.id)} — ${order.pickupName ?? "Guest"}`,
    lines,
    totals,
    `Pickup ~${order.pickupEtaMinutes} min. Pay at pickup.${scheduled}`,
  ].join("\n");
}

function buildCustomerMessage(order: Order, tenant: SmsTenant, priced: PricedOrder): string {
  return `${tenant.name}: order confirmed, total ${fmt(priced.totalCents)}, ready in ~${order.pickupEtaMinutes} min. Order #${shortId(order.id)}.`;
}

async function sendWithRetry(to: string, from: string, body: string): Promise<void> {
  if (!client) {
    console.info(`[sms] Twilio credentials unset — skipping SMS to ${to}: ${body.split("\n")[0]}`);
    return;
  }
  for (let attempt = 0; attempt <= 1; attempt++) {
    try {
      await client.messages.create({ to, from, body });
      return;
    } catch (err) {
      if (attempt === 1) {
        console.error(`[sms] failed to send to ${to} after retry`, err);
      }
    }
  }
}

/** Fire-and-forget: SMS replaces POS for v1. Never throws — failures are logged, never crash the call. */
export async function notifyOrderSubmitted(
  order: Order,
  tenant: SmsTenant,
  priced: PricedOrder
): Promise<void> {
  const jobs: Promise<void>[] = [];

  if (tenant.fallbackSmsNumber) {
    jobs.push(sendWithRetry(tenant.fallbackSmsNumber, tenant.twilioNumber, buildRestaurantMessage(order, priced)));
  }
  if (order.customerPhone) {
    jobs.push(sendWithRetry(order.customerPhone, tenant.twilioNumber, buildCustomerMessage(order, tenant, priced)));
  }

  await Promise.allSettled(jobs);
}
