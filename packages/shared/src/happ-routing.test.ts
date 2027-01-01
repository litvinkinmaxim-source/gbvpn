import { describe, expect, it } from 'vitest';
import {
  decodeHappRoutingHeader,
  happRoutingHeader,
  happRoutingProfile,
  hostnameFromUrl,
  PRIVATE_DIRECT_IPS,
  RU_DIRECT_SITES,
} from './happ-routing.js';

describe('Happ routing profile', () => {
  it('uses the proven Happ split-routing defaults', () => {
    const profile = happRoutingProfile();
    expect(profile.GlobalProxy).toBe('true');
    expect(profile.RouteOrder).toBe('block-proxy-direct');
    expect(profile.DomainStrategy).toBe('IPIfNonMatch');
    expect(profile.FakeDNS).toBe('false');
    expect(profile.RemoteDNSType).toBe('DoH');
    expect(profile.RemoteDNSDomain).toBe('https://cloudflare-dns.com/dns-query');
    expect(profile.RemoteDNSIP).toBe('1.1.1.1');
    expect(profile.DomesticDNSType).toBe('DoH');
    expect(profile.DomesticDNSDomain).toBe('https://dns.google/dns-query');
    expect(profile.DomesticDNSIP).toBe('8.8.8.8');
    expect(profile.DnsHosts).toEqual({
      'cloudflare-dns.com': '1.1.1.1',
      'dns.google': '8.8.8.8',
    });
  });

  it('sends major Russian services and private ranges direct', () => {
    const profile = happRoutingProfile(['sub.gbvpn.example', 'cabinet.gbvpn.example']);
    for (const site of RU_DIRECT_SITES) expect(profile.DirectSites).toContain(site);
    expect(profile.DirectSites).toContain('domain:sberbank.ru');
    expect(profile.DirectSites).toContain('domain:gosuslugi.ru');
    expect(profile.DirectSites).toContain('domain:yandex.ru');
    expect(profile.DirectSites).toContain('domain:sub.gbvpn.example');
    expect(profile.DirectSites).toContain('domain:cabinet.gbvpn.example');
    for (const cidr of PRIVATE_DIRECT_IPS) expect(profile.DirectIp).toContain(cidr);
    expect(profile.DirectIp).toContain('10.0.0.0/8');
    expect(profile.DirectIp).toContain('192.168.0.0/16');
  });

  it('encodes as a Happ onadd deeplink', () => {
    const header = happRoutingHeader(happRoutingProfile(['api.example.com']));
    expect(header.startsWith('happ://routing/onadd/')).toBe(true);
    expect(header).not.toContain('\n');
    const decoded = decodeHappRoutingHeader(header);
    expect(decoded.Name).toBe('GB VPN RU Direct');
    expect(decoded.DirectSites).toContain('domain:api.example.com');
  });

  it('extracts a hostname from a configured URL', () => {
    expect(hostnameFromUrl('https://sub.example.com/path')).toBe('sub.example.com');
    expect(hostnameFromUrl('')).toBeNull();
    expect(hostnameFromUrl('not a url')).toBeNull();
  });
});
