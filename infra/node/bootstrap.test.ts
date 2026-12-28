import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'bootstrap.sh'), 'utf8');

describe('node bootstrap Hysteria2 port hopping', () => {
  it('opens the UDP hop range and redirects it to the Hysteria2 listener', () => {
    expect(script).toContain('HY2_PORT_HOPPING="${HY2_PORT_HOPPING:-20000-52000}"');
    expect(script).toContain('ufw allow "${HY2_HOP_START}:${HY2_HOP_END}/udp"');
    expect(script).toContain('REDIRECT --to-ports');
    expect(script).toContain('gbvpn-hy2-porthop.service');
  });

  it('writes portHopping into the generated PROFILES_JSON', () => {
    expect(script).toContain('\\"portHopping\\":\\"${HY2_PORT_HOPPING}\\"');
  });
});
