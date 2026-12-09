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
 * Xray's CLI is used instead of bundling gRPC protos. `xray api adu <file>`
 * expects an inbound config whose users get added to the inbound with the same
 * tag, and `xray api rmu -tag=<tag> <email>` removes them.
 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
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

function xrayApi(sub, flags = [], positional = [], input) {
  // Flags must come before positional arguments: Go's flag parser stops at the
  // first non-flag argument, and `adu` takes JSON files as arguments.
  const args = ['api', sub, '-s', XRAY_API, ...flags, ...positional];
  const result = spawnSync(XRAY, args, {
    encoding: 'utf-8',
    input,
    timeout: 10_000,
  });
  if (result.status !== 0) {
    throw new Error(`xray api ${sub} failed: ${(result.stderr || result.stdout || '').trim()}`);
  }
  return result.stdout || '';
}

function collectXrayStats() {
  let out;
  try {
    out = xrayApi('statsquery', ['--pattern', 'user']);
  } catch {
    return []; // xray is not configured on this node
  }

  const users = new Map();
  const add = (email, kind, value) => {
    let entry = users.get(email);
    if (!entry) {
      entry = { email, up: 0, down: 0 };
      users.set(email, entry);
    }
    entry[kind] += Number(value) || 0;
  };

  // `statsquery` prints the QueryStatsResponse as JSON:
  // {"stat":[{"name":"user>>>email>>>traffic>>>downlink","value":"123"}]}
  try {
    const parsed = JSON.parse(out);
    const stats = parsed.stat ?? parsed.stats ?? [];
    for (const item of stats) {
      const name = String(item.name ?? '');
      const match = name.match(/^user>>>(.+?)>>>traffic>>>(uplink|downlink)$/);
      if (!match) continue;
      add(match[1], match[2] === 'downlink' ? 'down' : 'up', item.value);
    }
    return [...users.values()];
  } catch {
    // Fallback for builds that print plain lines: "user>>>e>>>traffic>>>down> 12"
    const re = /user>>>([^>]+)>>>traffic>>>(uplink|downlink|up|down)\b\D*(\d+)\s*$/;
    for (const line of out.split(/\r?\n/)) {
      const match = line.trim().match(re);
      if (!match) continue;
      add(match[1], match[2].startsWith('down') ? 'down' : 'up', match[3]);
    }
    return [...users.values()];
  }
}

/**
 * `xray api adu <file>` takes an inbound config whose users are added to the
 * inbound with the same tag (see main/commands/all/api/inbound_user_add.go).
 */
function addUser(email, id) {
  const config = {
    inbounds: [
      {
        tag: INBOUND_TAG,
        listen: '127.0.0.1',
        port: 443,
        protocol: 'vless',
        settings: {
          clients: [{ id, email, flow: 'xtls-rprx-vision' }],
          decryption: 'none',
        },
        streamSettings: { network: 'tcp', security: 'none' },
      },
    ],
  };
  const file = path.join(os.tmpdir(), `gbvpn-user-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  fs.writeFileSync(file, JSON.stringify(config));
  try {
    const out = xrayApi('adu', [], [file]);
    const added = Number((out.match(/Added (\d+) user/) ?? [])[1] ?? 0);
    if (added < 1) throw new Error(`adu added no users: ${out.trim().slice(0, 300)}`);
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/** `xray api rmu -tag=<tag> <email...>`; removal also drops live sessions. */
function removeUser(email) {
  const out = xrayApi('rmu', ['-tag', INBOUND_TAG], [email]);
  const removed = Number((out.match(/Removed (\d+) user/) ?? [])[1] ?? 0);
  if (removed < 1) throw new Error(`rmu removed no users: ${out.trim().slice(0, 300)}`);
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