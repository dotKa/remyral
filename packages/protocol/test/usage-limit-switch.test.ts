import { describe, expect, it } from 'vitest';
import {
  asksBeforeSwitch,
  JobPausedReport,
  RUNTIME_FALLBACK_ACTION,
  RuntimeHandoff,
  USAGE_LIMIT_DEFAULT_POLICY,
  UsageLimitPolicy,
} from '../src/index.js';

/** p11-usage-limit-fallback §13: "ask before switching runtime" and the handoff reported with a pause. */

describe('UsageLimitPolicy.askBeforeSwitch', () => {
  it('is optional (stored policies of older masters parse) and boolean', () => {
    expect(UsageLimitPolicy.safeParse(USAGE_LIMIT_DEFAULT_POLICY).success).toBe(true);
    expect(USAGE_LIMIT_DEFAULT_POLICY.askBeforeSwitch).toBeUndefined();
    expect(
      UsageLimitPolicy.parse({ ...USAGE_LIMIT_DEFAULT_POLICY, askBeforeSwitch: true }).askBeforeSwitch,
    ).toBe(true);
    expect(
      UsageLimitPolicy.safeParse({ ...USAGE_LIMIT_DEFAULT_POLICY, askBeforeSwitch: 'yes' }).success,
    ).toBe(false);
  });
});

describe('asksBeforeSwitch', () => {
  const on = { askBeforeSwitch: true };
  const parkedFallback = { action: 'fallback' as const, parked: true, accountSwitch: false };

  it('off (absent or false): never asks — today’s automatic switch', () => {
    expect(asksBeforeSwitch({}, parkedFallback)).toBe(false);
    expect(asksBeforeSwitch({ askBeforeSwitch: false }, parkedFallback)).toBe(false);
  });

  it('on: asks only for a parked fallback to another runtime', () => {
    expect(asksBeforeSwitch(on, parkedFallback)).toBe(true);
    expect(asksBeforeSwitch(on, { ...parkedFallback, action: 'wait' })).toBe(false);
    expect(asksBeforeSwitch(on, { ...parkedFallback, action: 'fail' })).toBe(false);
    expect(asksBeforeSwitch(on, { ...parkedFallback, parked: false })).toBe(false);
    expect(asksBeforeSwitch(on, { ...parkedFallback, accountSwitch: true })).toBe(false);
  });

  it('names its approval action', () => {
    expect(RUNTIME_FALLBACK_ACTION).toBe('runtime.fallback');
  });
});

describe('JobPausedReport.handoff', () => {
  const base = { cause: 'usage_limit' as const, resume: 'session' as const, activeMs: 10 };

  it('is optional and bounded', () => {
    expect(JobPausedReport.safeParse(base).success).toBe(true);
    const handoff = {
      fromRuntime: 'claude-code',
      changes: ' a.ts | 2 +-',
      plan: '[x] one\n[ ] two',
      lastMessage: 'half way',
    };
    expect(JobPausedReport.parse({ ...base, handoff }).handoff).toEqual(handoff);
    expect(RuntimeHandoff.safeParse({ fromRuntime: 'codex', changes: 'x'.repeat(4_001) }).success).toBe(
      false,
    );
    expect(RuntimeHandoff.safeParse({ fromRuntime: 'codex', plan: 'x'.repeat(2_501) }).success).toBe(false);
    expect(RuntimeHandoff.safeParse({ fromRuntime: 'codex', lastMessage: 'x'.repeat(2_001) }).success).toBe(
      false,
    );
    expect(RuntimeHandoff.safeParse({ fromRuntime: 'other' }).success).toBe(false);
  });
});
