import { z } from "zod";

// Deliberately no price fields anywhere in this schema — the LLM never
// sends, receives as authoritative, or computes a price. Pricing happens
// only in src/tenant/pricing.ts, after this input is validated.
export const orderLineSchema = z.object({
  menuItemId: z.string().min(1),
  quantity: z.number().int().min(1).max(20),
  modifierIds: z.array(z.string()).default([]),
  note: z.string().max(200).optional(),
});

export const submitOrderSchema = z.object({
  items: z.array(orderLineSchema).min(1).max(25),
  pickupName: z.string().min(1),
  customerPhone: z.string().optional(),
});

export type OrderLineInput = z.infer<typeof orderLineSchema>;
export type SubmitOrderInput = z.infer<typeof submitOrderSchema>;
