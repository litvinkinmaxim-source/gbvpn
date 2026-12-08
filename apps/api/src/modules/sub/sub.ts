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
  subscriptionHeaders,
  type TransportProfile,
} from '@gbvpn/shared';
import { config } from '../../env.js';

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

/** Minimal sing-box server config for the same set of profiles. */
export function subscriptionSingbox(panelUuid: string, subToken: string) {
  const outbounds: Record<string, unknown>[] = [];
  const tags: string[] = [];
  for (const profile of config.profiles) {
    const tag = profile.id;
    tags.push(tag);
    if (profile.reality) {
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
    } else if (profile.hysteria2) {
      outbounds.push({
        type: 'hysteria2',
        tag,
        server: profile.hysteria2.host,
        server_port: profile.hysteria2.port,
        password: subToken,
        tls: { enabled: true, server_name: profile.hysteria2.sni },
      });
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

export function subscriptionHeadersFor(user: {
  uploadedBytes: bigint;
  usedBytes: bigint;
  balanceBytes: bigint;
}): Record<string, string> {
  return subscriptionHeaders({
    uploaded: user.uploadedBytes,
    downloaded: user.usedBytes,
    total: user.usedBytes + (user.balanceBytes > 0n ? user.balanceBytes : 0n),
    expire: 0,
    webPageUrl: config.CABINET_URL || undefined,
  });
}

export function subUrlFor(subToken: string): string {
  const base = config.SUB_BASE_URL || 'http://127.0.0.1:8080';
  return `${base.replace(/\/+$/, '')}/sub/${subToken}`;
}