#!/usr/bin/env node
/**
 * GBVPN node agent (plain Node 22, zero dependencies).
 *
 * The only thing the control plane talks to on a node. It fronts two data
 * planes, both optional:
 *   - Xray (VLESS-Reality, optional VLESS+WS behind a CDN) — per-user up/down
 *     counters from Xray's StatsService;
 *   - Hysteria2 (UDP) — users are validated through /auth, traffic comes from
 *     hysteria's trafficStats API.
 *
 *   GET    /health
 *   GET    /stats                         { users: [{email, up, down}] }
 *   POST   /users        {email,id,password}
 *   DELETE /users/:email
 *   POST   /auth         {addr, auth, tx}  <- hysteria2 HTTP auth backend
 *
 * Xray's CLI is used instead of bundling gRPC protos. The JSON shape of
 * `api adu` differs between Xray builds, so the agent tries the known variants
 * and VERIFIES each by reading the user's counter back; the working shape is
 * remembered. Override with XRAY_ADU_JSON if your build needs another one.
 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const XRAY = process.env.XRAY_BIN || '/usr/local/bin/xray';
const XRAY_API = process.env.XRAY_API_SERVER || '127.0.0.1:10085';
const AGENT_TOKEN = process.env.AGENT_TOKEN || '';
const PORT = Number(process.env.AGENT_PORT || 10086);
const INBOUND_TAG = process.env.XRAY_INBOUND_TAG || 'vless-reality';

const HYSTERIA_TRAFFIC_URL = process.env.HYSTERIA_TRAFFIC_URL || ''; // http://127.0.0.1:9999/traffic
const HYSTERIA_SECRET = process.env.HYSTERIA_SECRET || '';
const REGISTRY_FILE = process.env.USERS_FILE || '/var/lib/gbvpn-agent/users.json';

// ── user registry (email -> {id, password}) ────────────────────────────────
// Xray keeps users in memory (api adu); hysteria validates through /auth. The
// registry survives a restart and is what /auth checks.

function loadRegistry() {
  try {
    return JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function saveRegistry(registry) {
  fs.mkdirSync(path.dirname(REGISTRY_FILE), { recursive: true });
  fs.writeFileSync(REGISTRY_FILE, JSON.stringify(registry, null, 2));
}

// ── xray ───────────────────────────────────────────────────────────────────

function xray(args, input) {
  const result = spawnSync(XRAY, ['api', ...args, '-s', XRAY_API], {
    encoding: 'utf-8',
    input,
    timeout: 10_000,
  });
  if (result.status !== 0) {
    throw new Error(`xray ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout || '';
}

function collectXrayStats() {
  let out;
  try {
    out = xray(['statsquery', '--pattern', 'user']);
  } catch {
    return []; // xray is not configured on this node
  }
  const users = new Map();
  const re = /user>>>([^>]+)>>>traffic>>>(up|down)\b\D*(\d+)\s*$/;
  for (const line of out.split(/\r?\n/)) {
    const match = line.trim().match(re);
    if (!match) continue;
    const [, email, kind, value] = match;
    let entry = users.get(email);
    if (!entry) {
      entry = { email, up: 0, down: 0 };
      users.set(email, entry);
    }
    entry[kind] = Number(value);
  }
  return [...users.values()];
}

function hasXrayUser(email) {
  try {
    return xray(['statsquery', '--pattern', `user>>>${email}>>>`]).includes(email);
  } catch {
    return false;
  }
}

/** Candidate payload shapes for AlterInbound/AddUser across Xray builds. */
function aduCandidates(email, id) {
  const flow = 'xtls-rprx-vision';
  const custom = process.env.XRAY_ADU_JSON;
  if (custom) {
    return [
      custom
        .replaceAll('{email}', email)
        .replaceAll('{id}', id)
        .replaceAll('{tag}', INBOUND_TAG),
    ];
  }
  return [
    JSON.stringify({ user: { id, email, flow }, inboundTag: INBOUND_TAG, protocol: 'vless' }),
    JSON.stringify({ user: { id, email, flow }, protocol: 'vless' }),
    JSON.stringify({ user: { id, email, flow, level: 0 } }),
  ];
}

let workingShape = null;

function addUser(email, id) {
  const candidates = workingShape
    ? [workingShape.replaceAll('{email}', email).replaceAll('{id}', id)]
    : aduCandidates(email, id);
  const errors = [];
  for (const payload of candidates) {
    try {
      xray(['adu'], payload);
      if (hasXrayUser(email)) {
        workingShape = payload.replaceAll(email, '{email}').replaceAll(id, '{id}');
        console.log(`adu shape accepted: ${payload}`);
        return;
      }
      errors.push('counter did not appear after adu');
    } catch (err) {
      errors.push(String(err.message || err));
    }
  }
  throw new Error(`xray adu failed: ${errors.join(' | ')}`);
}

function removeUser(email) {
  // Removing the user kills its sessions and its counters.
  const candidates = [
    JSON.stringify({ email, inboundTag: INBOUND_TAG, protocol: 'vless' }),
    JSON.stringify({ email }),
  ];
  const errors = [];
  for (const payload of candidates) {
    try {
      xray(['rmu'], payload);
      if (!hasXrayUser(email)) return;
      errors.push('user still present');
    } catch (err) {
      errors.push(String(err.message || err));
    }
  }
  throw new Error(`xray rmu failed: ${errors.join(' | ')}`);
}

// ── hysteria2 ──────────────────────────────────────────────────────────────

async function collectHysteriaStats() {
  if (!HYSTERIA_TRAFFIC_URL) return [];
  try {
    const res = await fetch(HYSTERIA_TRAFFIC_URL, {
      headers: { Authorization: HYSTERIA_SECRET },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    const traffic = data.traffic ?? {};
    // hysteria reports tx (sent by the server = downloaded by the client) and rx.
    return Object.entries(traffic).map(([email, t]) => ({
      email,
      up: Number(t.rx ?? 0),
      down: Number(t.tx ?? 0),
    }));
  } catch {
    return [];
  }
}

async function collectStats() {
  const merged = new Map();
  for (const entry of collectXrayStats()) merged.set(entry.email, entry);
  for (const entry of await collectHysteriaStats()) {
    const existing = merged.get(entry.email) ?? { email: entry.email, up: 0, down: 0 };
    existing.up += entry.up;
    existing.down += entry.down;
    merged.set(entry.email, existing);
  }
  return [...merged.values()];
}

// ── http ───────────────────────────────────────────────────────────────────

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      try {
        resolve(JSON.parse(body || '{}'));
      } catch (err) {
        reject(err);
      }
    });
  });
}

function findEmailByPassword(registry, password) {
  return Object.keys(registry).find((key) => registry[key].password && registry[key].password === password);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const isHysteriaAuth = req.method === 'POST' && url.pathname === '/auth';
  // /health is deliberately public: it only reports liveness and no user data,
  // so an operator can check a node from a browser.
  const isPublicHealth = req.method === 'GET' && url.pathname === '/health';

  // Hysteria has no way to send our token, so /auth is protected by the
  // password registry itself and bound to localhost in the firewall.
  if (AGENT_TOKEN && !isHysteriaAuth && !isPublicHealth && req.headers['x-agent-token'] !== AGENT_TOKEN) {
    send(res, 401, { error: 'unauthorized' });
    return;
  }

  try {
    if (isPublicHealth) {
      send(res, 200, {
        ok: true,
        inbound: INBOUND_TAG,
        hysteria: Boolean(HYSTERIA_TRAFFIC_URL),
        users: Object.keys(loadRegistry()).length,
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/stats') {
      send(res, 200, { users: await collectStats() });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/users') {
      const parsed = await readJson(req);
      if (!parsed.email || !parsed.id) {
        send(res, 400, { error: 'email and id are required' });
        return;
      }
      const registry = loadRegistry();
      registry[parsed.email] = { id: String(parsed.id), password: String(parsed.password ?? '') };
      saveRegistry(registry);
      addUser(String(parsed.email), String(parsed.id));
      send(res, 200, { ok: true });
      return;
    }

    const removeMatch = url.pathname.match(/^\/users\/([^/]+)$/);
    if (req.method === 'DELETE' && removeMatch) {
      const email = decodeURIComponent(removeMatch[1]);
      const registry = loadRegistry();
      delete registry[email];
      saveRegistry(registry);
      try {
        removeUser(email);
      } catch (err) {
        // A hysteria-only user has no xray record; that is fine.
        console.error('rmu:', String(err.message || err));
      }
      send(res, 200, { ok: true });
      return;
    }

    // hysteria2 calls this as its `auth.type: http` backend.
    if (isHysteriaAuth) {
      const body = await readJson(req);
      const registry = loadRegistry();
      const email = findEmailByPassword(registry, body.auth);
      if (!email) {
        send(res, 401, { ok: false });
        return;
      }
      send(res, 200, { ok: true, id: email });
      return;
    }

    send(res, 404, { error: 'not found' });
  } catch (err) {
    send(res, 500, { error: String(err.message || err) });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`gbvpn agent on ${PORT}; xray ${XRAY_API}; hysteria ${HYSTERIA_TRAFFIC_URL || 'off'}`);
});