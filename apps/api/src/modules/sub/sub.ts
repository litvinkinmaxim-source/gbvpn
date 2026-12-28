/**
 * Subscription generation. Order matters: the client tries profiles by weight,
 * cheapest-to-detect first:
 *   1. VLESS + Reality (443/tcp) — primary path on mobile operators;
 *   2. VLESS + WS + TLS behind a CDN — for when the node IP itself is blocked;
 *   3. Hysteria2 (UDP) — for when TCP is throttled and UDP survives.
 */

import {
  buildHysteria2Uri,
  buildVlessRealityUri,
  buildVlessWsUri,
  encodeSubscriptionBody,
  happRoutingHeader,
  happRoutingProfile,
  hostnameFromUrl,
  subscriptionHeaders,
  type TransportProfile,
} from '@gbvpn/shared';
import { config } from '../../env.js';
import { buildHappXraySubscription } from './xray.js';

function profileLabel(p: TransportProfile): string {
  return p.label || p.id;
}

export function linkForProfile(
  profile: TransportProfile,
  panelUuid: string,
  subToken: string,
): string | null {
  if (profile.reality) {
    return buildVlessRealityUri({
      uuid: panelUuid,
      host: profile.reality.host,
      port: profile.reality.port,
      sni: profile.reality.sni,
      publicKey: profile.reality.publicKey,
      shortId: profile.reality.shortId,
      label: profileLabel(profile),
    });
  }
  if (profile.wsCdn) {
    return buildVlessWsUri({
      uuid: panelUuid,
      host: profile.wsCdn.host,
      port: profile.wsCdn.port,
      path: profile.wsCdn.path,
      host_header: profile.wsCdn.wsHost,
      label: profileLabel(profile),
    });
  }
  if (profile.hysteria2) {
    return buildHysteria2Uri({
      password: subToken,
      host: profile.hysteria2.host,
      port: profile.hysteria2.port,
      sni: profile.hysteria2.sni,
      portHopping: profile.hysteria2.portHopping,
      label: profileLabel(profile),
    });
  }
  return null;
}

export function linksForUser(panelUuid: string, subToken: string): string[] {
  const ordered = [...config.profiles].sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0));
  return ordered
    .map((p) => linkForProfile(p, panelUuid, subToken))
    .filter((link): link is string => link !== null);
}

/** v2ray-style base64 subscription: what Hiddify / v2rayNG / Streisand import. */
export function subscriptionBodyV2ray(panelUuid: string, subToken: string): string {
  return encodeSubscriptionBody(linksForUser(panelUuid, subToken));
}

function singboxHysteria2(profile: TransportProfile, tag: string, subToken: string) {
  const hy2 = profile.hysteria2!;
  const outbound: Record<string, unknown> = {
    type: 'hysteria2',
    tag,
    server: hy2.host,
    server_port: hy2.port,
    password: subToken,
    tls: { enabled: true, server_name: hy2.sni },
  };
  if (hy2.portHopping) {
    outbound.server_ports = [hy2.portHopping.replace('-', ':')];
    outbound.hop_interval = '30s';
  }
  return outbound;
}

/** Minimal sing-box server config for the same set of profiles. */
export function subscriptionSingbox(panelUuid: string, subToken: string) {
  const outbounds: Record<string, unknown>[] = [];
  const tags: string[] = [];
  for (const profile of config.profiles) {
    const tag = profile.id;
    if (profile.reality) {
      tags.push(tag);
      outbounds.push({
        type: 'vless',
        tag,
        server: profile.reality.host,
        server_port: profile.reality.port,
        uuid: panelUuid,
        tls: {
          enabled: true,
          server_name: profile.reality.sni,
          utls: { enabled: true, fingerprint: 'chrome' },
          reality: {
            enabled: true,
            public_key: profile.reality.publicKey,
            short_id: profile.reality.shortId,
          },
        },
      });
    } else if (profile.wsCdn) {
      tags.push(tag);
      outbounds.push({
        type: 'vless',
        tag,
        server: profile.wsCdn.host,
        server_port: profile.wsCdn.port,
        uuid: panelUuid,
        tls: {
          enabled: true,
          server_name: profile.wsCdn.wsHost,
          utls: { enabled: true, fingerprint: 'chrome' },
        },
        transport: {
          type: 'ws',
          path: profile.wsCdn.path,
          headers: { Host: profile.wsCdn.wsHost },
        },
      });
    } else if (profile.hysteria2) {
      tags.push(tag);
      outbounds.push(singboxHysteria2(profile, tag, subToken));
    }
  }
  return {
    outbounds: [
      { type: 'selector', tag: 'proxy', outbounds: tags, default: tags[0] },
      ...outbounds,
      { type: 'direct', tag: 'direct' },
    ],
    route: { final: 'proxy' },
  };
}

/** Happ / Xray JSON subscription: Auto failover plus the three individual profiles. */
export function subscriptionHappJson(panelUuid: string, subToken: string) {
  return buildHappXraySubscription(config.profiles, panelUuid, subToken);
}

export type SubscriptionFormat = 'v2ray' | 'singbox' | 'clash' | 'happ' | 'xray';

/**
 * Pick a subscription body from the client User-Agent.
 * Clash gets the URI list (Clash cannot parse sing-box JSON). Happ gets Xray JSON.
 */
export function detectSubscriptionFormat(userAgent: string | undefined): SubscriptionFormat {
  if (!userAgent) return 'v2ray';
  const ua = userAgent.toLowerCase();
  if (ua.includes('happ')) return 'happ';
  if (ua.includes('clash') || ua.includes('mihomo')) return 'clash';
  if (ua.includes('sing-box') || ua.includes('hiddify')) return 'singbox';
  return 'v2ray';
}

function extraDirectHosts(): string[] {
  const hosts = [
    hostnameFromUrl(config.SUB_BASE_URL),
    hostnameFromUrl(config.CABINET_URL),
    ...config.profiles.flatMap((profile) => [
      profile.reality?.host,
      profile.wsCdn?.host,
      profile.wsCdn?.wsHost,
      profile.hysteria2?.host,
    ]),
  ];
  return hosts.filter((host): host is string => Boolean(host));
}

function supportUrl(): string | undefined {
  if (config.SUPPORT_URL) return config.SUPPORT_URL;
  const username = config.TELEGRAM_BOT_USERNAME?.replace(/^@/, '').trim();
  if (username) return `https://t.me/${username}`;
  return undefined;
}

function envFlagEnabled(value: string | undefined): boolean {
  if (!value) return false;
  const normalised = value.trim().toLowerCase();
  return normalised === '1' || normalised === 'true' || normalised === 'yes';
}

export function subscriptionHeadersFor(user: {
  uploadedBytes: bigint;
  usedBytes: bigint;
  balanceBytes: bigint;
}): Record<string, string> {
  const headers = subscriptionHeaders({
    uploaded: user.uploadedBytes,
    downloaded: user.usedBytes,
    total: user.usedBytes + (user.balanceBytes > 0n ? user.balanceBytes : 0n),
    expire: 0,
    webPageUrl: config.CABINET_URL || undefined,
    updateIntervalHours: config.PROFILE_UPDATE_INTERVAL,
  });

  headers['routing'] = happRoutingHeader(happRoutingProfile(extraDirectHosts()));
  headers['routing-enable'] = '1';
  headers['exclude-apns-enable'] = '1';
  headers['ping-type'] = 'proxy-head';
  headers['check-url-via-proxy'] = 'https://www.google.com/generate_204';
  headers['sniffing-enable'] = '1';
  headers['subscription-ping-onopen-enabled'] = '1';

  const support = supportUrl();
  if (support) headers['support-url'] = support;
  if (config.HAPP_PROVIDER_ID) headers['providerid'] = config.HAPP_PROVIDER_ID;
  if (config.HAPP_FALLBACK_URL) headers['fallback-url'] = config.HAPP_FALLBACK_URL;
  if (envFlagEnabled(config.HAPP_SERVER_ADDRESS_RESOLVE)) {
    headers['server-address-resolve-enable'] = '1';
    headers['server-address-resolve-dns-domain'] = 'https://cloudflare-dns.com/dns-query';
    headers['server-address-resolve-dns-ip'] = '1.1.1.1';
  }
  return headers;
}

export function subUrlFor(subToken: string): string {
  const base = config.SUB_BASE_URL || 'http://127.0.0.1:8080';
  return `${base.replace(/\/+$/, '')}/sub/${subToken}`;
}
