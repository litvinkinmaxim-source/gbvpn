/**
 * Full Xray JSON configs for Happ. Each array element is a complete client
 * config that Happ passes to the core as-is, so routing lives inside the JSON.
 */

import type { TransportProfile } from '@gbvpn/shared';

export interface XrayJsonConfig {
  remarks: string;
  dns: { servers: string[]; queryStrategy: string };
  inbounds: Record<string, unknown>[];
  outbounds: Record<string, unknown>[];
  routing: Record<string, unknown>;
  burstObservatory?: Record<string, unknown>;
}

const DIRECT_DOMAINS = ['domain:ru', 'domain:su', 'domain:xn--p1ai'];
const PRIVATE_IPS = [
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '169.254.0.0/16',
  '127.0.0.0/8',
  '::1/128',
  'fc00::/7',
  'fe80::/10',
];

const SNIFFING = {
  enabled: true,
  destOverride: ['http', 'tls', 'quic'],
  routeOnly: true,
};

function localInbounds(): Record<string, unknown>[] {
  return [
    {
      tag: 'socks',
      listen: '127.0.0.1',
      port: 10808,
      protocol: 'socks',
      settings: { udp: true, auth: 'noauth' },
      sniffing: SNIFFING,
    },
    {
      tag: 'http',
      listen: '127.0.0.1',
      port: 10809,
      protocol: 'http',
      sniffing: SNIFFING,
    },
  ];
}

function dnsBlock() {
  return { servers: ['1.1.1.1', '1.0.0.1'], queryStrategy: 'UseIPv4' };
}

function freedomAndBlock(): Record<string, unknown>[] {
  return [
    { protocol: 'freedom', tag: 'direct' },
    { protocol: 'blackhole', tag: 'block' },
  ];
}

function directRules(): Record<string, unknown>[] {
  return [
    { type: 'field', protocol: ['bittorrent'], outboundTag: 'direct' },
    { type: 'field', domain: DIRECT_DOMAINS, outboundTag: 'direct' },
    { type: 'field', ip: PRIVATE_IPS, outboundTag: 'direct' },
  ];
}

export function xrayOutboundForProfile(
  profile: TransportProfile,
  panelUuid: string,
  subToken: string,
  tag: string,
): Record<string, unknown> | null {
  if (profile.reality) {
    return {
      protocol: 'vless',
      tag,
      settings: {
        vnext: [
          {
            address: profile.reality.host,
            port: profile.reality.port,
            users: [{ id: panelUuid, encryption: 'none', flow: 'xtls-rprx-vision' }],
          },
        ],
      },
      streamSettings: {
        network: 'tcp',
        security: 'reality',
        realitySettings: {
          serverName: profile.reality.sni,
          fingerprint: 'chrome',
          publicKey: profile.reality.publicKey,
          shortId: profile.reality.shortId,
        },
      },
    };
  }
  if (profile.wsCdn) {
    return {
      protocol: 'vless',
      tag,
      settings: {
        vnext: [
          {
            address: profile.wsCdn.host,
            port: profile.wsCdn.port,
            users: [{ id: panelUuid, encryption: 'none' }],
          },
        ],
      },
      streamSettings: {
        network: 'ws',
        security: 'tls',
        tlsSettings: {
          serverName: profile.wsCdn.wsHost,
          fingerprint: 'chrome',
          alpn: ['http/1.1'],
        },
        wsSettings: {
          path: profile.wsCdn.path,
          headers: { Host: profile.wsCdn.wsHost },
        },
      },
    };
  }
  if (profile.hysteria2) {
    const hysteriaSettings: Record<string, unknown> = {
      version: 2,
      auth: subToken,
    };
    if (profile.hysteria2.portHopping) {
      hysteriaSettings.udphop = { port: profile.hysteria2.portHopping, interval: 30 };
    }
    return {
      protocol: 'hysteria',
      tag,
      settings: {
        version: 2,
        address: profile.hysteria2.host,
        port: profile.hysteria2.port,
      },
      streamSettings: {
        network: 'hysteria',
        security: 'tls',
        tlsSettings: {
          serverName: profile.hysteria2.sni,
          alpn: ['h3'],
        },
        hysteriaSettings,
      },
    };
  }
  return null;
}

function singleProfileConfig(
  remarks: string,
  outbound: Record<string, unknown>,
): XrayJsonConfig {
  return {
    remarks,
    dns: dnsBlock(),
    inbounds: localInbounds(),
    outbounds: [outbound, ...freedomAndBlock()],
    routing: {
      domainStrategy: 'IPIfNonMatch',
      rules: [...directRules(), { type: 'field', network: 'tcp,udp', outboundTag: outbound.tag }],
    },
  };
}

function autoProfileConfig(proxyOutbounds: Record<string, unknown>[]): XrayJsonConfig {
  const fallbackTag = String(proxyOutbounds[0]?.tag ?? 'proxy');
  return {
    remarks: 'Автовыбор',
    dns: dnsBlock(),
    inbounds: localInbounds(),
    outbounds: [...proxyOutbounds, ...freedomAndBlock()],
    burstObservatory: {
      subjectSelector: ['proxy-'],
      pingConfig: {
        destination: 'https://www.google.com/generate_204',
        interval: '30s',
        timeout: '8s',
      },
    },
    routing: {
      domainStrategy: 'IPIfNonMatch',
      balancers: [
        {
          tag: 'auto',
          selector: ['proxy-'],
          fallbackTag,
          strategy: { type: 'leastPing' },
        },
      ],
      rules: [...directRules(), { type: 'field', network: 'tcp,udp', balancerTag: 'auto' }],
    },
  };
}

/**
 * Happ JSON subscription: optional Auto failover profile, then one clean
 * config per available transport. No duplicate copies of the same node.
 */
export function buildHappXraySubscription(
  profiles: TransportProfile[],
  panelUuid: string,
  subToken: string,
): XrayJsonConfig[] {
  const ordered = [...profiles].sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0));
  const individuals: XrayJsonConfig[] = [];
  const autoOutbounds: Record<string, unknown>[] = [];

  for (const profile of ordered) {
    const outbound = xrayOutboundForProfile(profile, panelUuid, subToken, 'proxy');
    if (!outbound) continue;
    individuals.push(singleProfileConfig(profile.label || profile.id, outbound));
    const tagged = xrayOutboundForProfile(profile, panelUuid, subToken, `proxy-${profile.id}`);
    if (tagged) autoOutbounds.push(tagged);
  }

  if (autoOutbounds.length >= 2) {
    return [autoProfileConfig(autoOutbounds), ...individuals];
  }
  return individuals;
}
