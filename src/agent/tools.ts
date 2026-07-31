import type Anthropic from "@anthropic-ai/sdk";
import { Prisma, type Tenant } from "@prisma/client";
import { prisma } from "../db/client.js";
import { matchMenuItem } from "./matcher.js";
import type { MatchableItem } from "./matcher.js";
import { priceOrder, type PriceableMenuItem } from "../tenant/pricing.js";
import type { TenantMenu } from "../tenant/menu.js";
import { submitOrderSchema } from "../schema/order.js";
import { isOpen } from "../tenant/hours.js";
import { saveSession, type Session } from "../session/store.js";
import { notifyOrderSubmitted } from "../sms.js";

export interface ToolContext {
  sessionId: string;
  session: Session;
  tenant: Tenant;
  menu: TenantMenu;
}

export const TOOL_DEFINITIONS: Anthropic.Tool[] = [
  {
    name: "check_menu_item",
    description:
      "Look up a menu item the caller mentioned. Always call this for every item before adding it to the order.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "The caller's raw description of the item, e.g. 'large peproni za no onions'." },
      },
      required: ["query"],
    },
  },
  {
    name: "submit_order",
    description: "Submit the final priced order after the caller has explicitly confirmed the full read-back.",
    input_schema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              menuItemId: { type: "string" },
              quantity: { type: "integer", minimum: 1, maximum: 20 },
              modifierIds: { type: "array", items: { type: "string" } },
              note: { type: "string" },
            },
            required: ["menuItemId", "quantity", "modifierIds"],
          },
        },
        pickupName: { type: "string" },
        customerPhone: { type: "string" },
      },
      required: ["items", "pickupName"],
    },
  },
  {
    name: "escalate",
    description: "Hand the caller off to a human — complaints, refunds, catering, allergies you can't answer, or an explicit request for a person.",
    input_schema: {
      type: "object",
      properties: {
        reason: { type: "string" },
        stage: { type: "string", enum: ["pre_order", "mid_order"] },
      },
      required: ["reason", "stage"],
    },
  },
];

function toMatchable(menu: TenantMenu): MatchableItem[] {
  return menu.items.map((item) => ({ id: item.id, name: item.name }));
}

function publicItem(item: TenantMenu["items"][number]) {
  return {
    menuItemId: item.id,
    name: item.name,
    basePrice: item.basePriceCents,
    modifiers: item.modifiers.map((m) => ({ modifierId: m.id, name: m.name, delta: m.priceDeltaCents })),
  };
}

async function handleCheckMenuItem(ctx: ToolContext, input: { query: string }) {
  const result = matchMenuItem(input.query, toMatchable(ctx.menu));

  if (result.status === "match") {
    const item = ctx.menu.itemsById.get(result.item!.id)!;
    if (!item.available) {
      return { status: "out_of_stock", item: publicItem(item), suggest: item.altSuggestion };
    }

    // Best-effort cart tracking for the voice resume feature (Part 7) — not
    // used for pricing, which is always computed fresh in submit_order.
    const existing = ctx.session.cart.find((line) => line.menuItemId === item.id);
    if (!existing) {
      ctx.session.cart.push({ menuItemId: item.id, name: item.name, quantity: 1, modifierIds: [] });
      await saveSession(ctx.sessionId, ctx.session);
    }

    return {
      status: "match",
      item: publicItem(item),
      detectedSize: result.detectedSize,
      detectedNegations: result.detectedNegations,
      instruction: "apply detectedSize if it matches a size modifier; add negations as a note",
    };
  }

  if (result.status === "ambiguous" || result.status === "candidates") {
    return {
      status: "clarify",
      candidates: (result.candidates ?? []).map((c) => c.item.name),
      instruction: "ask which one — do not guess",
    };
  }

  return { status: "not_found", instruction: "say we don't have it; mention closest category" };
}

function buildPriceableMenuMap(menu: TenantMenu): Map<string, PriceableMenuItem> {
  const map = new Map<string, PriceableMenuItem>();
  for (const item of menu.items) {
    map.set(item.id, {
      id: item.id,
      tenantId: item.tenantId,
      name: item.name,
      basePriceCents: item.basePriceCents,
      modifiers: item.modifiers.map((m) => ({
        id: m.id,
        menuItemId: m.menuItemId,
        tenantId: m.tenantId,
        group: m.group,
        name: m.name,
        priceDeltaCents: m.priceDeltaCents,
      })),
    });
  }
  return map;
}

function isUniqueConstraintError(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

async function handleSubmitOrder(ctx: ToolContext, rawInput: unknown) {
  // GUARD LAYER 2: prompt-level guard (layer 1) can be bypassed by a
  // stubborn model, so the handler independently refuses a second submit.
  if (ctx.session.orderSubmitted) {
    return {
      status: "already_submitted",
      orderId: ctx.session.orderId,
      total: ctx.session.orderTotalCents,
      instruction: "it's already in — briefly confirm, give pickup time, do NOT re-confirm or apologize at length",
    };
  }

  const parsed = submitOrderSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { status: "invalid", errors: parsed.error.flatten() };
  }
  const { items, pickupName, customerPhone } = parsed.data;

  for (const line of items) {
    const menuItem = ctx.menu.itemsById.get(line.menuItemId);
    if (!menuItem || !menuItem.available) {
      return { status: "invalid", errors: [`Item ${line.menuItemId} is not available`] };
    }
  }

  let priced;
  try {
    priced = priceOrder(items, buildPriceableMenuMap(ctx.menu), ctx.tenant.taxRateBps);
  } catch (err) {
    return { status: "invalid", errors: [(err as Error).message] };
  }

  const open = isOpen(ctx.tenant);

  try {
    const order = await prisma.order.create({
      data: {
        tenantId: ctx.tenant.id,
        callSid: ctx.sessionId,
        itemsJson: priced.lines as unknown as Prisma.InputJsonValue,
        subtotalCents: priced.subtotalCents,
        taxCents: priced.taxCents,
        totalCents: priced.totalCents,
        customerPhone,
        pickupName,
        pickupEtaMinutes: 20,
        scheduledForReopen: !open,
      },
    });

    // GUARD LAYER 1 (prompt) reads these flags on the next turn.
    ctx.session.orderSubmitted = true;
    ctx.session.orderId = order.id;
    ctx.session.orderTotalCents = order.totalCents;
    ctx.session.cart = items.map((line) => ({
      menuItemId: line.menuItemId,
      name: ctx.menu.itemsById.get(line.menuItemId)?.name ?? line.menuItemId,
      quantity: line.quantity,
      modifierIds: line.modifierIds,
      note: line.note,
    }));
    await saveSession(ctx.sessionId, ctx.session);

    notifyOrderSubmitted(order, ctx.tenant, priced).catch((err) => {
      console.error(`[tools] SMS notification failed for order ${order.id}`, err);
    });

    return {
      status: "submitted",
      orderId: order.id,
      subtotal: priced.subtotalCents,
      tax: priced.taxCents,
      total: priced.totalCents,
      pickupEtaMinutes: 20,
      scheduledForReopen: !open,
      instruction: "thank by name, state total + ~20 min pickup, wrap up; NEVER ask to place the order again",
    };
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      // GUARD LAYER 3: a concurrent request for this same call already wrote the order.
      const existing = await prisma.order.findUnique({
        where: { tenantId_callSid: { tenantId: ctx.tenant.id, callSid: ctx.sessionId } },
      });
      ctx.session.orderSubmitted = true;
      ctx.session.orderId = existing?.id;
      ctx.session.orderTotalCents = existing?.totalCents;
      await saveSession(ctx.sessionId, ctx.session);
      return {
        status: "already_submitted",
        orderId: existing?.id,
        total: existing?.totalCents,
        instruction: "it's already in — briefly confirm, give pickup time, do NOT re-confirm or apologize at length",
      };
    }
    throw err;
  }
}

async function handleEscalate(ctx: ToolContext, input: { reason: string; stage: "pre_order" | "mid_order" }) {
  ctx.session.escalated = true;
  await saveSession(ctx.sessionId, ctx.session);

  await prisma.callLog
    .updateMany({ where: { callSid: ctx.sessionId }, data: { outcome: "escalated" } })
    .catch((err) => console.error(`[tools] failed to mark CallLog escalated for ${ctx.sessionId}`, err));

  const instruction =
    input.stage === "mid_order"
      ? "your order so far is saved, someone will pick up / call back shortly"
      : "connecting you now";

  return { status: "escalated", instruction };
}

export async function executeTool(name: string, input: unknown, ctx: ToolContext): Promise<unknown> {
  switch (name) {
    case "check_menu_item":
      return handleCheckMenuItem(ctx, input as { query: string });
    case "submit_order":
      return handleSubmitOrder(ctx, input);
    case "escalate":
      return handleEscalate(ctx, input as { reason: string; stage: "pre_order" | "mid_order" });
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
