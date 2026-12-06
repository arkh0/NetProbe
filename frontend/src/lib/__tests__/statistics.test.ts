import { describe, it, expect } from 'vitest';
import { computeStatistics } from '../statistics';
import type { ProbeResult } from '@/types';

function makeResult(latency: number | null, status: ProbeResult['status'], ts = Date.now()): ProbeResult {
  return {
    id: String(Math.random()),
    timestamp: ts,
    latency,
    status,
  };
}

describe('computeStatistics', () => {
  it('returns empty stats for no results', () => {
    const s = computeStatistics([], null);
    expect(s.count).toBe(0);
    expect(s.average).toBeNull();
    expect(s.packetLoss).toBe(0);
  });

  it('computes average and loss', () => {
    const results = [
      makeResult(10, 'success'),
      makeResult(20, 'success'),
      makeResult(null, 'timeout'),
      makeResult(30, 'success'),
    ];
    const s = computeStatistics(results, Date.now() - 1000);
    expect(s.count).toBe(4);
    expect(s.successCount).toBe(3);
    expect(s.average).toBe(20);
    expect(s.packetLoss).toBe(25);
    expect(s.median).toBe(20);
  });

  it('tracks consecutive failures', () => {
    const results = [
      makeResult(10, 'success'),
      makeResult(null, 'error'),
      makeResult(null, 'timeout'),
    ];
    const s = computeStatistics(results, null);
    expect(s.consecutiveFailures).toBe(2);
  });
});
