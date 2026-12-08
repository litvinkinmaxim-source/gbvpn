/**
 * Seed configuration for a censorship-resistant Xray node.
 *
 * Order of profiles in the subscription (the "feature" of the product): the
 * client tries the cheapest-to-detect path first, then falls back:
 *   1. VLESS + Reality on 443/tcp (primary on mobile operators)
 *   2. VLESS + WS + TLS behind a CDN (when the node IP is blocked)
 *   3. Hysteria2 on UDP (when TCP is throttled and UDP survives) — separate node
 *
 * The subscription is generated from these entries in packages... use
 * `packages/shared/src/uris.ts` for the link format.
 *
 * Per-user statistics come from Xray's StatsService (see apps/api usage/panel).
 */
export interface TransportProfile {
  id: 'reality' | 'ws-cdn' | 'hysteria2';
  label: string;
  weight: number;
  /** VLESS-Reality */
  reality?: {
    host: string;
    port: number;
    sni: string;
    publicKey: string;
    shortId: string;
  };
  /** VLESS + WS + TLS through a CDN */
  wsCdn?: {
    host: string;
    port: number;
    path: string;
    wsHost: string;
  };
  /** Hysteria2 (UDP) */
  hysteria2?: {
    host: string;
    port: number;
    sni: string;
    portHopping?: string;
    obfs?: string;
  };
}

export const defaultProfiles: TransportProfile[] = [
  {
    id: 'reality',
    label: 'Основной · Reality',
    weight: 100,
    reality: {
      host: 'node.example.com',
      port: 443,
      sni: 'www.microsoft.com',
      publicKey: 'REPLACE_WITH_x25519_PUBLIC_KEY',
      shortId: 'REPLACE_WITH_SHORT_ID',
    },
  },
  {
    id: 'ws-cdn',
    label: 'Резерв · CDN',
    weight: 50,
    wsCdn: {
      host: 'node.example.com',
      port: 443,
      path: '/very-secret-path',
      wsHost: 'cdn.example.com',
    },
  },
  {
    id: 'hysteria2',
    label: 'UDP · Hysteria2',
    weight: 10,
    hysteria2: {
      host: 'node-udp.example.com',
      port: 443,
      sni: 'www.bing.com',
      portHopping: '20000-52000',
    },
  },
];