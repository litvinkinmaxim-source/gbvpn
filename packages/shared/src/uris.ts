/**
 * Client config links for the subscription. Targets standard clients:
 * - v2rayNG / Hiddify / sing-box / Streisand understand vless:// and hy2:// links.
 * The subscription body is the base64 of newline-separated links.
 */

export interface VlessRealityParams {
  uuid: string;
  host: string;
  port: number;
  sni: string;
  publicKey: string;
  shortId: string;
  flow?: string;
  label: string;
}

export interface VlessWsParams {
  uuid: string;
  host: string;
  port: number;
  path: string;
  host_header?: string;
  label: string;
}

export interface Hysteria2Params {
  password: string;
  host: string;
  port: number;
  sni: string;
  label: string;
  insecure?: boolean;
  /** UDP port hopping, e.g. "20000-50000". */
  portHopping?: string;
}

const enc = encodeURIComponent;

export function buildVlessRealityUri(p: VlessRealityParams): string {
  const query = [
    'encryption=none',
    `flow=${p.flow ?? 'xtls-rprx-vision'}`,
    'security=reality',
    `sni=${enc(p.sni)}`,
    'fp=chrome',
    `pbk=${enc(p.publicKey)}`,
    `sid=${enc(p.shortId)}`,
    'type=tcp',
  ].join('&');
  return `vless://${p.uuid}@${p.host}:${p.port}?${query}#${enc(p.label)}`;
}

export function buildVlessWsUri(p: VlessWsParams): string {
  const query = [
    'encryption=none',
    'security=tls',
    'type=ws',
    `path=${enc(p.path)}`,
    `host=${enc(p.host_header ?? p.host)}`,
  ].join('&');
  return `vless://${p.uuid}@${p.host}:${p.port}?${query}#${enc(p.label)}`;
}

export function buildHysteria2Uri(p: Hysteria2Params): string {
  const query = [`sni=${enc(p.sni)}`];
  if (p.insecure) query.push('insecure=1');
  if (p.portHopping) query.push(`mport=${enc(p.portHopping)}`);
  return `hysteria2://${p.password}@${p.host}:${p.port}?${query.join('&')}#${enc(p.label)}`;
}

/** Base64 body of a v2ray-style subscription: newline-separated links.
 *  btoa/TextEncoder keep this file browser-safe (the cabinet imports it). */
export function encodeSubscriptionBody(links: string[]): string {
  const bytes = new TextEncoder().encode(links.join('\n'));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * The standard subscription-information header. Clients (Hiddify, sing-box,
 * Streisand) show "downloaded / total" from it, so the values must describe the
 * product: lifetime download against total purchased.
 */
export function subscriptionHeaders(params: {
  uploaded: bigint;
  downloaded: bigint;
  /** Total bytes purchased over the account lifetime. */
  total: bigint;
  /** Expiry unix seconds, 0 for no expiry. */
  expire: number;
  /** Link the client shows as "profile web page" (the cabinet). */
  webPageUrl?: string;
  /** Hours between automatic subscription refreshes. Happ and others read this. */
  updateIntervalHours?: number;
}): Record<string, string> {
  const info = [
    `upload=${params.uploaded}`,
    `download=${params.downloaded}`,
    `total=${params.total}`,
    `expire=${params.expire}`,
  ].join('; ');
  const headers: Record<string, string> = {
    'subscription-userinfo': info,
    'profile-update-interval': String(params.updateIntervalHours ?? 3),
    'profile-title': 'GB VPN',
  };
  if (params.webPageUrl) headers['profile-web-page-url'] = params.webPageUrl;
  return headers;
}