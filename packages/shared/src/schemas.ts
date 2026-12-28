import { z } from 'zod';

/** POST /internal/users/ensure — the bot asks the API to provision a user. */
export const ensureUserSchema = z.object({
  telegramId: z.number().int().positive(),
  username: z.string().min(1).max(64).nullish(),
});

/** POST /internal/orders — the bot creates an order before sending the invoice. */
export const createOrderSchema = z.object({
  telegramId: z.number().int().positive(),
  packageCode: z.string().min(1),
  provider: z.enum(['stars', 'ton']),
});

/** POST /internal/payments/credit — a confirmed payment reached the bot, credit now. */
export const creditSchema = z.object({
  orderId: z.string().uuid(),
  telegramPaymentChargeId: z.string().min(1),
  provider: z.enum(['stars', 'ton']),
  amount: z.number().int().positive(),
  // Ton/crypto provider invoice id.
  providerRef: z.string().min(1).nullish(),
});

/** GET /sub/:token audience-selected response format. */
export const subFormatSchema = z.enum(['v2ray', 'singbox', 'clash', 'happ', 'xray']);

export type EnsureUserInput = z.infer<typeof ensureUserSchema>;
export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type CreditInput = z.infer<typeof creditSchema>;