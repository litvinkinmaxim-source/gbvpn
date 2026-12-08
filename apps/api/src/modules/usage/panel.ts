/**
 * Remnawave panel client. The panel owns nodes and xray user records; we only
 * need four operations plus the per-user traffic counter.
 *
 * Field names on the panel side move between minor versions, so parsing is
 * deliberately tolerant: any numeric field from a known key list is accepted,
 * and an unknown shape returns null instead of a silently wrong 0 (a fake 0
 * would under-bill the customer).
 */

import { config } from '../../env.js';

export interface PanelUserSummary {
  uuid: string;
  username: string | null;
  status: string;
  usedTrafficBytes: number | null;
  trafficLimitBytes: number | null;
}

interface Session {
  token: string | null;
  cookie: string | null;
  expiresAt: number;
}

const session: Session = { token: null, cookie: null, expiresAt: 0 };
let loggingIn: Promise<void> | null = null;

async function login(): Promise<void> {
  if (!loggingIn) {
    loggingIn = (async () => {
      const res = await fetch(`${config.PANEL_BASE_URL}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: config.PANEL_USERNAME, password: config.PANEL_PASSWORD }),
      });
      if (!res.ok) throw new Error(`panel login failed: ${res.status}`);
      const data = (await res.json()) as Record<string, unknown>;
      const accessToken =
        (typeof data.accessToken === 'string' && data.accessToken) ||
        (typeof data.token === 'string' && data.token) ||
        null;
      const setCookie = res.headers.get('set-cookie');
      session.token = accessToken;
      session.cookie = setCookie;
      session.expiresAt = Date.now() + 50 * 60 * 1000;
    })().finally(() => {
      loggingIn = null;
    });
  }
  await loggingIn;
}

async function headers(): Promise<Record<string, string>> {
  const auth: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.PANEL_API_TOKEN) {
    auth.Authorization = `Bearer ${config.PANEL_API_TOKEN}`;
    return auth;
  }
  if (Date.now() > session.expiresAt) await login();
  if (session.token) auth.Authorization = `Bearer ${session.token}`;
  if (session.cookie) auth.Cookie = session.cookie;
  return auth;
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  retryOn401 = true,
): Promise<T> {
  const res = await fetch(`${config.PANEL_BASE_URL}${path}`, {
    method,
    headers: await headers(),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401 && retryOn401 && !config.PANEL_API_TOKEN) {
    session.expiresAt = 0;
    return request<T>(method, path, body, false);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`panel ${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value);
  }
  if (typeof value === 'bigint') return Number(value);
  return null;
}

const USED_TRAFFIC_KEYS = [
  'usedTrafficBytes',
  'trafficUsedBytes',
  'totalUsedTrafficBytes',
  'used_traffic_bytes',
];

const LIMIT_KEYS = ['trafficLimitBytes', 'data_limit_bytes', 'trafficLimit'];

function firstNumber(obj: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const found = asNumber(obj[key]);
    if (found !== null) return found;
  }
  return null;
}

function extractArray(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) return payload as Record<string, unknown>[];
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    for (const key of ['users', 'items', 'data']) {
      const inner = obj[key];
      if (Array.isArray(inner)) return inner as Record<string, unknown>[];
    }
  }
  return [];
}

export const panel = {
  async listUsers(): Promise<PanelUserSummary[]> {
    const users: PanelUserSummary[] = [];
    const size = 500;
    for (let start = 0; ; start += size) {
      const payload = await request<unknown>('GET', `/api/users?start=${start}&size=${size}`);
      const page = extractArray(payload);
      for (const raw of page) {
        const uuid = typeof raw.uuid === 'string' ? raw.uuid : null;
        if (!uuid) continue;
        users.push({
          uuid,
          username: typeof raw.username === 'string' ? raw.username : null,
          status: typeof raw.status === 'string' ? raw.status : 'UNKNOWN',
          usedTrafficBytes: firstNumber(raw, USED_TRAFFIC_KEYS),
          trafficLimitBytes: firstNumber(raw, LIMIT_KEYS),
        });
      }
      if (page.length < size) break;
    }
    return users;
  },

  async createUser(username: string, trafficLimitBytes = 0): Promise<{ uuid: string }> {
    const payload = await request<unknown>('POST', '/api/users', {
      username,
      trafficLimitBytes,
      trafficLimitStrategy: 'NO_RESET',
      status: 'ACTIVE',
    });
    const obj = payload as Record<string, unknown>;
    const uuid =
      typeof obj.uuid === 'string' ? obj.uuid : (obj.response as Record<string, unknown>)?.uuid;
    if (typeof uuid !== 'string') throw new Error(`panel createUser: no uuid in ${JSON.stringify(payload)}`);
    return { uuid };
  },

  async setUserActive(uuid: string, active: boolean): Promise<void> {
    await request<unknown>('PATCH', `/api/users/${uuid}`, {
      status: active ? 'ACTIVE' : 'DISABLED',
    });
  },

  async kickUser(uuid: string): Promise<void> {
    const endpoint = config.PANEL_KICK_ENDPOINT;
    if (!endpoint) return;
    await request<unknown>('POST', `/api/users/${uuid}/${endpoint}`, {});
  },

  /** Belt-and-braces: the panel also enforces a hard traffic limit as a backup. */
  async setTrafficLimit(uuid: string, trafficLimitBytes: number): Promise<void> {
    await request<unknown>('PATCH', `/api/users/${uuid}`, {
      trafficLimitBytes,
      trafficLimitStrategy: 'NO_RESET',
    });
  },
};