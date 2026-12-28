import { z } from 'zod';
import { defaultProfiles, type TransportProfile } from '@gbvpn/shared';

const rawSchema = z.object({
  // Default keeps the process bootable for health checks and previews; the
  // routes that need the real values fail explicitly instead of at startup.
  DATABASE_URL: z.string().default('postgresql://user:pass@127.0.0.1:5432/db'),
  PORT: z.coerce.number().int().default(8080),

  SUB_BASE_URL: z.string().default(''),
  CABINET_URL: z.string().default(''),
  INTERNAL_SHARED_SECRET: z.string().default(''),
  ADMIN_TOKEN: z.string().default(''),

  // Happ / client subscription headers. Optional values are omitted when empty.
  PROFILE_UPDATE_INTERVAL: z.coerce.number().int().positive().default(3),
  SUPPORT_URL: z.string().optional(),
  TELEGRAM_BOT_USERNAME: z.string().optional(),
  HAPP_PROVIDER_ID: z.string().optional(),
  HAPP_FALLBACK_URL: z.string().optional(),
  HAPP_SERVER_ADDRESS_RESOLVE: z.string().optional(),

  PANEL_BASE_URL: z.string().default(''),
  PANEL_USERNAME: z.string().default(''),
  PANEL_PASSWORD: z.string().default(''),
  PANEL_API_TOKEN: z.string().optional(),
  PANEL_KICK_ENDPOINT: z.string().default(''),

  // Metering nodes: [{ "id": "node1", "url": "http://1.2.3.4:10086" }]
  NODES_JSON: z.string().default('[]'),
  // Transport profiles override; default profiles carry placeholder hosts.
  PROFILES_JSON: z.string().optional(),

  POLL_INTERVAL_MS: z.coerce.number().int().default(30_000),
  LOW_THRESHOLD_BYTES: z.coerce.bigint().default(1_073_741_824n),
  CRITICAL_THRESHOLD_BYTES: z.coerce.bigint().default(314_572_800n),
  GRACE_BYTES: z.coerce.bigint().default(209_715_200n),

  TELEGRAM_BOT_TOKEN: z.string().optional(),
  ALERT_CHAT_ID: z.string().optional(),

  CRYPTO_PAY_TOKEN: z.string().optional(),
  CRYPTO_PAY_WEBHOOK_SECRET: z.string().optional(),
  // crypto-pay: HMAC-SHA256(body, key=SHA256(token)) — Crypto Pay's own scheme;
  // hmac: HMAC-SHA256(body, token); signed: SHA256(body + token).
  CRYPTO_SIG_MODE: z.enum(['crypto-pay', 'hmac', 'signed']).default('crypto-pay'),

  AGENT_TOKEN: z.string().optional(),

  // Where users get provisioned:
  //   panel      — the panel creates them on its nodes (Remnawave + marz-node);
  //   node-agent — our bootstrap.sh owns xray, and the node agent adds users.
  PROVISION_MODE: z.enum(['panel', 'node-agent']).default('node-agent'),
});

const parsed = rawSchema.parse(process.env);

function parseProfiles(json?: string): TransportProfile[] {
  if (!json) return defaultProfiles;
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value)) throw new Error('PROFILES_JSON must be an array');
  return value as TransportProfile[];
}

export const config = {
  ...parsed,
  nodes: JSON.parse(parsed.NODES_JSON) as { id: string; url: string }[],
  profiles: parseProfiles(parsed.PROFILES_JSON),
  thresholds: {
    low: parsed.LOW_THRESHOLD_BYTES,
    critical: parsed.CRITICAL_THRESHOLD_BYTES,
    grace: parsed.GRACE_BYTES,
  },
};

export type Config = typeof config;