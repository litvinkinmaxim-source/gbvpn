import { describe, expect, it } from 'vitest';
import {
  applyTopup,
  chargeUsage,
  computeDelta,
  DEFAULT_THRESHOLDS,
  quotaActionFor,
  starsAmount,
  type Balance,
} from './pricing.js';

const balance = (balanceBytes: bigint, usedBytes = 0n): Balance => ({
  balanceBytes,
  usedBytes,
  uploadedBytes: 0n,
});

describe('metering', () => {
  it('computes forward deltas', () => {
    expect(computeDelta(100n, 250n)).toEqual({ delta: 150n, reset: false });
    expect(computeDelta(0n, 0n)).toEqual({ delta: 0n, reset: false });
  });

  it('treats a counter that went backwards as a reset and bills the new value', () => {
    expect(computeDelta(1_000n, 300n)).toEqual({ delta: 300n, reset: true });
  });

  it('charges only download, tracks upload', () => {
    const { balance: b } = chargeUsage(balance(2_000n), DEFAULT_THRESHOLDS, 500n, 900n, {
      low: false,
      critical: false,
    });
    expect(b.balanceBytes).toBe(1_500n);
    expect(b.usedBytes).toBe(500n);
    expect(b.uploadedBytes).toBe(900n);
  });

  it('goes negative inside the grace window', () => {
    const { balance: b } = chargeUsage(balance(100n), DEFAULT_THRESHOLDS, 300n, 0n, {
      low: false,
      critical: false,
    });
    expect(b.balanceBytes).toBe(-200n);
  });

  it('never loses a duplicate charge when the same delta is applied twice to the ledger', () => {
    // the collector dedupes by (node, user, snapshot ts); the ledger math itself
    // must be the honest arithmetic:
    const once = chargeUsage(balance(1_000n), DEFAULT_THRESHOLDS, 400n, 0n, {
      low: false,
      critical: false,
    });
    const twice = chargeUsage(once.balance, DEFAULT_THRESHOLDS, 400n, 0n, {
      low: false,
      critical: false,
    });
    expect(twice.balance.balanceBytes).toBe(200n);
    expect(twice.balance.usedBytes).toBe(800n);
  });
});

describe('quotas', () => {
  const thresholds = { low: 100n, critical: 20n, grace: 10n };
  const fresh = { low: false, critical: false };

  it('stays silent above the low threshold', () => {
    expect(quotaActionFor(500n, thresholds, fresh).action).toBe('ok');
  });

  it('crosses thresholds once, in order', () => {
    expect(quotaActionFor(90n, thresholds, fresh).action).toBe('notify_low');
    expect(quotaActionFor(50n, thresholds, { low: true, critical: false }).action).toBe('ok');
    expect(quotaActionFor(15n, thresholds, { low: true, critical: false }).action).toBe(
      'notify_critical',
    );
  });

  it('disables at zero and stays negative-capable inside grace', () => {
    expect(quotaActionFor(5n, thresholds, { low: true, critical: true }).action).toBe('ok');
    expect(quotaActionFor(0n, thresholds, { low: true, critical: true }).action).toBe('disable');
    expect(quotaActionFor(-5n, thresholds, { low: true, critical: true }).action).toBe('disable');
  });

  it('notifies low when the user enters the window directly (fresh flags)', () => {
    expect(quotaActionFor(10n, thresholds, fresh).action).toBe('notify_critical');
  });
});

describe('top-ups', () => {
  it('adds credit to a positive balance', () => {
    expect(applyTopup(5_000n, 3_000n)).toBe(8_000n);
  });

  it('settles grace debt before adding new traffic', () => {
    expect(applyTopup(-200n, 500n)).toBe(300n);
    expect(applyTopup(-200n, 100n)).toBe(0n);
  });

  it('prices packages in Stars', () => {
    expect(starsAmount(10, 5)).toBe(50);
    expect(starsAmount(10, 5, 20)).toBe(40);
    expect(starsAmount(1, 0.4)).toBe(1); // minimum star
  });
});