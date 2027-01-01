import { describe, expect, it } from 'vitest';
import {
  buildHysteria2Uri,
  buildVlessRealityUri,
  buildVlessWsUri,
  encodeSubscriptionBody,
  subscriptionHeaders,
} from './uris.js';

describe('subscription links', () => {
  it('builds a VLESS-Reality link with the standard query', () => {
    const uri = buildVlessRealityUri({
      uuid: '3b1f4c8e-0000-4000-8000-000000000000',
      host: 'node.example.com',
      port: 443,
      sni: 'www.microsoft.com',
      publicKey: 'kK9XMEy8oJNFYcbeufbH7z',
      shortId: '1a2b3c4d',
      label: 'Основной · Reality',
    });
    expect(uri).toContain('vless://3b1f4c8e-0000-4000-8000-000000000000@node.example.com:443');
    expect(uri).toContain('security=reality');
    expect(uri).toContain('flow=xtls-rprx-vision');
    expect(uri).toContain('fp=chrome');
    expect(uri).toContain('type=tcp');
    expect(uri).toContain('sni=www.microsoft.com');
    expect(uri).toContain('%D0%9E%D1%81%D0%BD%D0%BE%D0%B2%D0%BD%D0%BE%D0%B9');
  });

  it('builds a WS-over-TLS link', () => {
    const uri = buildVlessWsUri({
      uuid: 'uuid-1',
      host: 'node.example.com',
      port: 443,
      path: '/very-secret-path',
      label: 'CDN',
    });
    expect(uri).toContain('security=tls');
    expect(uri).toContain('type=ws');
    expect(uri).toContain('path=%2Fvery-secret-path');
    expect(uri).toContain('host=node.example.com');
  });

  it('builds a Hysteria2 link with port hopping', () => {
    const uri = buildHysteria2Uri({
      password: 'pw123',
      host: 'node-udp.example.com',
      port: 443,
      sni: 'www.bing.com',
      portHopping: '20000-52000',
      label: 'UDP',
    });
    expect(uri).toContain('hysteria2://pw123@node-udp.example.com:443');
    expect(uri).toContain('mport=20000-52000');
  });

  it('encodes the subscription body as base64 lines', () => {
    const body = encodeSubscriptionBody(['vless://a', 'vless://b']);
    expect(body).toBe(Buffer.from('vless://a\nvless://b').toString('base64'));
    expect(body).not.toContain('vless://');
  });

  it('produces the subscription-information header clients render', () => {
    const headers = subscriptionHeaders({
      uploaded: 123n,
      downloaded: 2_500_000_000n,
      total: 7_500_000_000n,
      expire: 0,
      webPageUrl: 'https://cabinet.example.com',
    });
    expect(headers['subscription-userinfo']).toBe(
      'upload=123; download=2500000000; total=7500000000; expire=0',
    );
    expect(headers['profile-web-page-url']).toBe('https://cabinet.example.com');
    expect(headers['profile-update-interval']).toBe('3');
  });

  it('keeps exact GB metering values and honours a custom update interval', () => {
    const headers = subscriptionHeaders({
      uploaded: 1n,
      downloaded: 1_073_741_824n,
      total: 5_368_709_120n,
      expire: 0,
      updateIntervalHours: 6,
    });
    expect(headers['subscription-userinfo']).toBe(
      'upload=1; download=1073741824; total=5368709120; expire=0',
    );
    expect(headers['profile-update-interval']).toBe('6');
  });
});