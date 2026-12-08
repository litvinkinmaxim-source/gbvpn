/**
 * Byte math. The product sells "received gigabytes": 1 GB = 10^9 bytes (decimal),
 * matching what providers and speed-test apps show the customer.
 */
export const BYTES_PER_GB = 1_000_000_000n;
export const BYTES_PER_MB = 1_000_000n;

/** Convert a decimal gigabytes amount into bytes (accepts 0.5, 1, 10.25 ...). */
export function gbToBytes(gb: number): bigint {
  return BigInt(Math.round(gb * 1e9));
}

/** Convert bytes to decimal GB as a number for display (not for billing). */
export function bytesToGb(bytes: bigint): number {
  return Number(bytes) / 1e9;
}

function trimZeros(value: string): string {
  return value.includes('.') ? value.replace(/\.?0+$/, '') : value;
}

/** Format bytes as a short human string, e.g. "12.34 ГБ", "480.5 МБ". */
export function formatBytes(bytes: bigint): string {
  if (bytes < 0) return `-${formatBytes(-bytes)}`;
  if (bytes >= BYTES_PER_GB) {
    const gb = bytesToGb(bytes);
    const text = gb < 10 ? gb.toFixed(2) : gb.toFixed(1);
    return `${trimZeros(text)} ГБ`;
  }
  if (bytes >= BYTES_PER_MB) {
    return `${trimZeros((Number(bytes) / 1e6).toFixed(1))} МБ`;
  }
  return `${bytes} Б`;
}

/** Parse a human string like "12,34 GB" or "480 MB" back to bytes. */
export function parseBytes(input: string): bigint {
  const match = input
    .trim()
    .toLowerCase()
    .match(/^(\d+(?:[.,]\d+)?)\s*(б|бк|b|кб|kb|мб|mb|гб|gb|g)?$/);
  if (!match) throw new Error(`not a byte amount: ${input}`);
  const value = Number(match[1].replace(',', '.'));
  const unit = match[2];
  if (unit === 'б' || unit === 'бк' || unit === 'b') return BigInt(Math.round(value));
  if (unit === 'кб' || unit === 'kb') return BigInt(Math.round(value * 1e3));
  if (unit === 'мб' || unit === 'mb') return BigInt(Math.round(value * 1e6));
  return BigInt(Math.round(value * 1e9));
}