/**
 * Billing math and quota rules. Pure functions — the part of the product where a
 * bug directly costs money, so it is covered by unit tests in ledger.test.ts.
 */

export type QuotaAction = 'ok' | 'notify_low' | 'notify_critical' | 'deplete' | 'disable';

export interface Thresholds {
  /** Remaining bytes below which the "running low" notification fires. */
  low: bigint;
  /** Remaining bytes below which the "critical" notification fires. */
  critical: bigint;
  /** Tolerated overage after the balance hits zero before the account is disabled. */
  grace: bigint;
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  low: 1_073_741_824n, // 1 GB
  critical: 314_572_800n, // 300 MB
  grace: 209_715_200n, // 200 MB
};

export interface Balance {
  /** Remaining bytes; may be negative while inside the grace window. */
  balanceBytes: bigint;
  /** Lifetime downloaded bytes, used for the subscription-information header. */
  usedBytes: bigint;
  /** Lifetime uploaded bytes. Not billed, kept for anti-abuse and display. */
  uploadedBytes: bigint;
}

/**
 * Compute the delta between two readings of a cumulative counter.
 *
 * A counter that goes backwards means the counter was reset (node restart, user
 * recreated, panel traffic reset). We treat the new value itself as the delta:
 * it is the traffic accumulated since the reset. `reset: true` marks the event
 * so reconciliation can spot it.
 */
export function computeDelta(previous: bigint, current: bigint): { delta: bigint; reset: boolean } {
  if (current < previous) return { delta: current, reset: true };
  return { delta: current - previous, reset: false };
}

/**
 * Charge downloaded (billed) and uploaded (not billed, tracked) bytes.
 */
export function chargeUsage(
  balance: Balance,
  thresholds: Thresholds,
  deltaDown: bigint,
  deltaUp: bigint,
  notified: { low: boolean; critical: boolean },
): { balance: Balance; action: QuotaAction; update: Partial<typeof notified> } {
  const next: Balance = {
    balanceBytes: balance.balanceBytes - deltaDown,
    usedBytes: balance.usedBytes + deltaDown,
    uploadedBytes: balance.uploadedBytes + deltaUp,
  };
  const q = quotaActionFor(next.balanceBytes, thresholds, notified);
  return { balance: next, action: q.action, update: q.update };
}

/**
 * Apply a purchase. Any negative balance (grace debt) is settled first, and
 * only the remainder increases the remaining traffic.
 */
export function applyTopup(balanceBytes: bigint, creditBytes: bigint): bigint {
  if (balanceBytes < 0n) {
    const settled = balanceBytes + creditBytes;
    return settled > 0n ? settled : 0n;
  }
  return balanceBytes + creditBytes;
}

/**
 * Which quota action applies for a balance reading. `notify` flags are per
 * threshold and are reset by the caller when a top-up happens.
 */
export function quotaActionFor(
  balanceBytes: bigint,
  thresholds: Thresholds,
  notified: { low: boolean; critical: boolean },
): { action: QuotaAction; update: Partial<typeof notified> } {
  if (balanceBytes <= 0n) return { action: 'disable', update: {} };
  if (balanceBytes <= thresholds.critical) {
    if (notified.critical) return { action: 'ok', update: {} };
    return { action: 'notify_critical', update: { critical: true } };
  }
  if (balanceBytes <= thresholds.low) {
    if (notified.low) return { action: 'ok', update: {} };
    return { action: 'notify_low', update: { low: true } };
  }
  return { action: 'ok', update: {} };
}

/** Stars price for a package in "minor units" of XTR (1 XTR = 100? no: Stars amounts are whole stars). */
export function starsAmount(gb: number, pricePerGbStars: number, bonusPercent = 0): number {
  const discounted = gb * pricePerGbStars * (1 - bonusPercent / 100);
  return Math.max(1, Math.round(discounted));
}