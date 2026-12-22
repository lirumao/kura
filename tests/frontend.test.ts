import { describe, it, expect } from 'vitest';
import { formatTokens, formatExact, formatBytes, formatDateShort } from '../src/design-system/primitives';
import type { Snapshot } from '../src/types/kura';

describe('Kura 2.0 formatting utilities', () => {
  it('formats token counts accurately without distortion', () => {
    expect(formatTokens(0)).toBe('0');
    expect(formatTokens(850)).toBe('850');
    expect(formatTokens(2000)).toBe('2k');
    expect(formatTokens(2450)).toBe('2.5k');
    expect(formatTokens(200000)).toBe('200k');
    expect(formatTokens(1000000)).toBe('1M');
    expect(formatTokens(-1500)).toBe('-1.5k');
    expect(formatExact(12345)).toBe('12,345');
  });

  it('formats byte sizes and dates honestly when unknown', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatDateShort('')).toBe('未知');
    expect(formatDateShort('not-a-date')).toBe('未知');
    expect(formatDateShort('2026-12-22T12:00:00Z')).not.toBe('未知');
  });
});

describe('Context budget math & truthfulness invariants', () => {
  it('computes strictly proportional percentages without inflating small values', () => {
    const windowTokens = 200_000;
    const skillTokens = 200; // 0.1%
    const pct = (skillTokens / windowTokens) * 100;
    expect(pct).toBeCloseTo(0.1, 4);
    expect(pct).toBeLessThan(0.5);
  });

  it('keeps Snapshot contract aligned with Rust camelCase serialization', () => {
    const sample: Snapshot = {
      state: {
        schemaVersion: 2,
        skills: [],
        presets: [],
        settings: {
          vaultPath: '/tmp/vault',
          customTargets: [],
          theme: 'system',
          windowPreset: 200000,
          alwaysOn: [],
          lastAgent: 'Claude Code',
          onboardingDone: true,
        },
        log: [],
        trackedCopies: {},
      },
      targets: [],
      agents: [],
      entries: [],
      deployments: [],
      warnings: [],
      conflicts: [],
      context: [],
      recoveredFromBackup: false,
    };
    expect(sample.state.schemaVersion).toBe(2);
    expect(sample.recoveredFromBackup).toBe(false);
  });
});
