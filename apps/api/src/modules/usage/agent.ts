/**
 * Node agent client. The agent runs beside Xray on each node (see
 * apps/agent and infra/node) and reads Xray's own per-user counters:
 *
 *   GET /stats  ->  { "users": [ { "email": "<panel uuid>", "up": n, "down": n } ] }
 *
 * Reading the node directly (not the panel) is what lets us bill only
 * downloaded bytes — the panel's aggregate counter mixes up and down.
 */

import { config } from '../../env.js';

const AGENT_TOKEN = process.env.AGENT_TOKEN ?? '';

export interface AgentStats {
  users: { email: string; up: number; down: number }[];
}

export async function fetchAgentStats(
  url: string,
  timeoutMs = 8000,
): Promise<AgentStats> {
  const res = await fetch(`${url.replace(/\/+$/, '')}/stats`, {
    headers: AGENT_TOKEN ? { 'x-agent-token': AGENT_TOKEN } : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`agent ${url} -> ${res.status}`);
  const data = (await res.json()) as AgentStats;
  if (!Array.isArray(data.users)) throw new Error(`agent ${url}: unexpected payload`);
  return data;
}

export function nodeUrl(nodeId: string): string {
  const node = config.nodes.find((n) => n.id === nodeId);
  if (!node) throw new Error(`unknown node id: ${nodeId}`);
  return node.url;
}

/** Provision a VLESS/Hysteria identity on one node (node-agent mode). */
export async function addUserToNode(
  url: string,
  body: { email: string; id: string; password: string; flow?: string },
  timeoutMs = 8000,
): Promise<void> {
  const res = await fetch(`${url.replace(/\/+$/, '')}/users`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(AGENT_TOKEN ? { 'x-agent-token': AGENT_TOKEN } : {}),
    },
    body: JSON.stringify({
      email: body.email,
      id: body.id,
      password: body.password,
      flow: body.flow ?? 'xtls-rprx-vision',
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`agent add-user ${url} -> ${res.status}`);
}

/**
 * Remove a user from the node (effective "disable": no new sessions). Removing
 * also drops live connections the next time the client reconnects.
 */
export async function disableUserOnNodes(email: string, timeoutMs = 8000): Promise<void> {
  for (const node of config.nodes) {
    const res = await fetch(`${node.url.replace(/\/+$/, '')}/users/${encodeURIComponent(email)}`, {
      method: 'DELETE',
      headers: AGENT_TOKEN ? { 'x-agent-token': AGENT_TOKEN } : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`agent disable ${node.url} -> ${res.status}`);
  }
}