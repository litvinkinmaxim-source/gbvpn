/**
 * Happ split-routing profile for a pay-per-GB VPN used from Russia.
 *
 * Domestic banks, government portals and local networks go direct so those apps
 * keep working and paid GBs are not spent on traffic that does not need a tunnel.
 * Happ imports this as `happ://routing/onadd/<base64-json>`.
 */

export interface HappRoutingProfile {
  Name: string;
  GlobalProxy: 'true' | 'false';
  RouteOrder: string;
  DomainStrategy: 'AsIs' | 'IPIfNonMatch' | 'IPOnDemand';
  FakeDNS: 'true' | 'false';
  RemoteDNSType: 'DoH' | 'DoU';
  RemoteDNSDomain: string;
  RemoteDNSIP: string;
  DomesticDNSType: 'DoH' | 'DoU';
  DomesticDNSDomain: string;
  DomesticDNSIP: string;
  DnsHosts: Record<string, string>;
  DirectSites: string[];
  DirectIp: string[];
  ProxySites: string[];
  ProxyIp: string[];
  BlockSites: string[];
  BlockIp: string[];
}

/** Major Russian services that break or waste quota when forced through a foreign exit. */
export const RU_DIRECT_SITES: string[] = [
  'domain:ru',
  'domain:su',
  'domain:xn--p1ai',
  // Banks
  'domain:sberbank.ru',
  'domain:sber.ru',
  'domain:tbank.ru',
  'domain:tinkoff.ru',
  'domain:vtb.ru',
  'domain:alfabank.ru',
  'domain:gazprombank.ru',
  'domain:raiffeisen.ru',
  // Government
  'domain:gosuslugi.ru',
  'domain:gov.ru',
  'domain:nalog.ru',
  'domain:nalog.gov.ru',
  'domain:mos.ru',
  'domain:cbr.ru',
  // Yandex
  'domain:yandex.ru',
  'domain:yandex.com',
  'domain:yandex.net',
  'domain:ya.ru',
  'domain:kinopoisk.ru',
  'domain:dzen.ru',
  // VK / Mail
  'domain:vk.com',
  'domain:vk.ru',
  'domain:mail.ru',
  'domain:ok.ru',
  // Marketplaces and everyday services
  'domain:ozon.ru',
  'domain:wildberries.ru',
  'domain:wb.ru',
  'domain:avito.ru',
  'domain:rzd.ru',
  'domain:2gis.ru',
  'domain:2gis.com',
  'domain:hh.ru',
  'domain:pochta.ru',
];

export const PRIVATE_DIRECT_IPS: string[] = [
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '169.254.0.0/16',
  '127.0.0.0/8',
  '224.0.0.0/4',
  '255.255.255.255',
  '::1/128',
  'fc00::/7',
  'fe80::/10',
];

export function hostnameFromUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const host = new URL(value).hostname.trim().toLowerCase();
    return host || null;
  } catch {
    return null;
  }
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

export function happRoutingProfile(extraDirectHosts: string[] = []): HappRoutingProfile {
  const extraSites = unique(
    extraDirectHosts
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean)
      .map((host) => (host.startsWith('domain:') ? host : `domain:${host}`)),
  );
  return {
    Name: 'GB VPN RU Direct',
    GlobalProxy: 'true',
    RouteOrder: 'block-proxy-direct',
    DomainStrategy: 'IPIfNonMatch',
    FakeDNS: 'false',
    RemoteDNSType: 'DoH',
    RemoteDNSDomain: 'https://cloudflare-dns.com/dns-query',
    RemoteDNSIP: '1.1.1.1',
    DomesticDNSType: 'DoH',
    DomesticDNSDomain: 'https://dns.google/dns-query',
    DomesticDNSIP: '8.8.8.8',
    DnsHosts: {
      'cloudflare-dns.com': '1.1.1.1',
      'dns.google': '8.8.8.8',
    },
    DirectSites: unique([...RU_DIRECT_SITES, ...extraSites]),
    DirectIp: [...PRIVATE_DIRECT_IPS],
    ProxySites: [],
    ProxyIp: [],
    BlockSites: [],
    BlockIp: [],
  };
}

/** Happ routing deeplink: add the profile and activate it. */
export function happRoutingHeader(profile: HappRoutingProfile = happRoutingProfile()): string {
  const json = JSON.stringify(profile);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `happ://routing/onadd/${btoa(binary)}`;
}

export function decodeHappRoutingHeader(header: string): HappRoutingProfile {
  const prefix = 'happ://routing/onadd/';
  if (!header.startsWith(prefix)) throw new Error('not a Happ onadd routing header');
  const json = atob(header.slice(prefix.length));
  return JSON.parse(json) as HappRoutingProfile;
}
