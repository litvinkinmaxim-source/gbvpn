import { describe, expect, it } from 'vitest';
import {
  bytesToGb,
  formatBytes,
  gbToBytes,
  parseBytes,
} from './bytes.js';

describe('bytes', () => {
  it('converts GB to bytes using decimal gigabytes', () => {
    expect(gbToBytes(1)).toBe(1_000_000_000n);
    expect(gbToBytes(0.5)).toBe(500_000_000n);
    expect(gbToBytes(10.25)).toBe(10_250_000_000n);
  });

  it('converts bytes back to GB', () => {
    expect(bytesToGb(1_000_000_000n)).toBe(1);
    expect(bytesToGb(300_000_000n)).toBeCloseTo(0.3);
  });

  it('formats for display', () => {
    expect(formatBytes(1_500_000_000n)).toBe('1.5 ГБ');
    expect(formatBytes(4_500_000_000n)).toBe('4.5 ГБ');
    expect(formatBytes(12_340_000_000n)).toBe('12.3 ГБ');
    expect(formatBytes(300_000_000n)).toBe('300 МБ');
    expect(formatBytes(-1_000_000n)).toBe('-1 МБ');
    expect(formatBytes(512n)).toBe('512 Б');
  });

  it('parses human input', () => {
    expect(parseBytes('12,34 GB')).toBe(12_340_000_000n);
    expect(parseBytes('480 MB')).toBe(480_000_000n);
  });
});