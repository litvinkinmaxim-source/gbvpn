import { describe, expect, it } from 'vitest';
import { decodeHappRoutingHeader, defaultProfiles } from '@gbvpn/shared';
import {
  detectSubscriptionFormat,
  subscriptionBodyV2ray,
  subscriptionHappJson,
  subscriptionHeadersFor,
  subscriptionSingbox,
} from './sub.js';
import { buildHappXraySubscription } from './xray.js';

const UUID = '3b1f4c8e-0000-4000-8000-000000000000';
const TOKEN = 'sub-token-example';

describe('subscription format detection', () => {
  it('returns Xray JSON for Happ and URI lists for Clash', () => {
    expect(detectSubscriptionFormat('Happ/3.0.0')).toBe('happ');
    expect(detectSubscriptionFormat('clash-verge/v2')).toBe('clash');
    expect(detectSubscriptionFormat('ClashMeta')).toBe('clash');
    expect(detectSubscriptionFormat('mihomo/1.18')).toBe('clash');
    expect(detectSubscriptionFormat('HiddifyNext/2.0')).toBe('singbox');
    expect(detectSubscriptionFormat('sing-box')).toBe('singbox');
    expect(detectSubscriptionFormat('v2rayNG/1.8')).toBe('v2ray');
    expect(detectSubscriptionFormat(undefined)).toBe('v2ray');
  });

  it('does not treat a Clash User-Agent as sing-box', () => {
    expect(detectSubscriptionFormat('clash')).not.toBe('singbox');
    expect(detectSubscriptionFormat('ClashforWindows/0.20')).not.toBe('singbox');
  });
});

describe('sing-box subscription', () => {
  it('includes the WS-CDN profile alongside Reality and Hysteria2', () => {
    const cfg = subscriptionSingbox(UUID, TOKEN);
    const tags = cfg.outbounds.map((item) => item.tag);
    expect(tags).toContain('ws-cdn');
    expect(tags).toContain('reality');
    expect(tags).toContain('hysteria2');

    const ws = cfg.outbounds.find((item) => item.tag === 'ws-cdn') as Record<string, unknown>;
    expect(ws.type).toBe('vless');
    expect(ws.transport).toMatchObject({ type: 'ws', path: '/very-secret-path' });

    const selector = cfg.outbounds.find((item) => item.tag === 'proxy') as {
      outbounds: string[];
    };
    expect(selector.outbounds).toEqual(expect.arrayContaining(['reality', 'ws-cdn', 'hysteria2']));
    for (const tag of selector.outbounds) {
      expect(cfg.outbounds.some((item) => item.tag === tag)).toBe(true);
    }
  });
});

describe('Happ Xray JSON subscription', () => {
  it('emits Auto plus the three individual profiles without duplicates', () => {
    const configs = subscriptionHappJson(UUID, TOKEN);
    expect(configs.map((item) => item.remarks)).toEqual([
      'Автовыбор',
      'Основной · Reality',
      'Резерв · CDN',
      'UDP · Hysteria2',
    ]);
    expect(new Set(configs.map((item) => item.remarks)).size).toBe(configs.length);
  });

  it('builds Auto with a single leastPing balancer and burstObservatory', () => {
    const [auto] = subscriptionHappJson(UUID, TOKEN);
    expect(auto.remarks).toBe('Автовыбор');
    expect(auto.dns.servers).toEqual(['1.1.1.1', '1.0.0.1']);
    expect(auto.burstObservatory).toMatchObject({
      pingConfig: {
        destination: 'https://www.google.com/generate_204',
        interval: '30s',
        timeout: '8s',
      },
    });
    const routing = auto.routing as {
      balancers: { tag: string; fallbackTag: string; strategy: { type: string } }[];
      rules: { domain?: string[]; ip?: string[]; protocol?: string[]; balancerTag?: string }[];
    };
    expect(routing.balancers).toHaveLength(1);
    expect(routing.balancers[0].strategy.type).toBe('leastPing');
    expect(routing.balancers[0].fallbackTag).toBe('proxy-reality');
    expect(routing.rules.some((rule) => rule.domain?.includes('domain:ru'))).toBe(true);
    expect(routing.rules.some((rule) => rule.domain?.includes('domain:su'))).toBe(true);
    expect(routing.rules.some((rule) => rule.domain?.includes('domain:xn--p1ai'))).toBe(true);
    expect(routing.rules.some((rule) => rule.ip?.includes('10.0.0.0/8'))).toBe(true);
    expect(routing.rules.some((rule) => rule.protocol?.includes('bittorrent'))).toBe(true);

    const proxyTags = auto.outbounds
      .map((item) => item.tag)
      .filter((tag) => typeof tag === 'string' && String(tag).startsWith('proxy-'));
    expect(proxyTags).toEqual(['proxy-reality', 'proxy-ws-cdn', 'proxy-hysteria2']);

    const socks = auto.inbounds.find((item) => item.tag === 'socks') as {
      sniffing: { routeOnly: boolean };
    };
    expect(socks.sniffing.routeOnly).toBe(true);
  });

  it('keeps each individual profile as a single-outbound config', () => {
    const configs = buildHappXraySubscription(defaultProfiles, UUID, TOKEN);
    const reality = configs.find((item) => item.remarks === 'Основной · Reality')!;
    const proxyOutbounds = reality.outbounds.filter((item) => item.tag === 'proxy');
    expect(proxyOutbounds).toHaveLength(1);
    expect(proxyOutbounds[0].protocol).toBe('vless');
    expect(reality.burstObservatory).toBeUndefined();
  });
});

describe('subscription headers', () => {
  it('preserves exact GB metering and adds Happ routing plus standard headers', () => {
    const headers = subscriptionHeadersFor({
      uploadedBytes: 10n,
      usedBytes: 2_500_000_000n,
      balanceBytes: 5_000_000_000n,
    });
    expect(headers['subscription-userinfo']).toBe(
      'upload=10; download=2500000000; total=7500000000; expire=0',
    );
    expect(headers['profile-update-interval']).toBe('3');
    expect(headers['routing-enable']).toBe('1');
    expect(headers['exclude-apns-enable']).toBe('1');
    expect(headers['ping-type']).toBe('proxy-head');
    expect(headers['check-url-via-proxy']).toBe('https://www.google.com/generate_204');
    expect(headers['sniffing-enable']).toBe('1');
    expect(headers['subscription-ping-onopen-enabled']).toBe('1');
    expect(headers['hide-settings']).toBeUndefined();
    expect(headers['providerid']).toBeUndefined();
    expect(headers['fallback-url']).toBeUndefined();
    expect(headers['server-address-resolve-enable']).toBeUndefined();

    const routing = decodeHappRoutingHeader(headers['routing']);
    expect(routing.GlobalProxy).toBe('true');
    expect(routing.DirectSites).toContain('domain:sberbank.ru');
    expect(routing.DirectSites).toContain('domain:node.example.com');
    expect(routing.DirectIp).toContain('192.168.0.0/16');
  });
});

describe('v2ray subscription body', () => {
  it('still encodes the three transport links', () => {
    const body = subscriptionBodyV2ray(UUID, TOKEN);
    const decoded = Buffer.from(body, 'base64').toString('utf8');
    expect(decoded).toContain('vless://');
    expect(decoded).toContain('security=reality');
    expect(decoded).toContain('type=ws');
    expect(decoded).toContain('hysteria2://');
    expect(decoded).toContain('mport=20000-52000');
  });
});
