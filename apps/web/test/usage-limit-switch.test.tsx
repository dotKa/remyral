import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { parsePause } from '../src/api/approvalPause';
import { parseRuntimeSwitch } from '../src/api/approvals';
import { parsePolicy } from '../src/api/usageLimits';
import { actionText, RuntimeSwitchCall } from '../src/diyalog/screens/approvals/call';
import { ACTION_LABELS } from '../src/screens/approvals/actionLabel';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { messagesFor } from '@remyral/i18n';

/**
 * p11-usage-limit-fallback §13.2: "ask before switching runtime" — the policy flag, the approval card's facts (limit,
 * target runtime, handoff) and the job page's pause view. The handoff is the machine's text: shown as text.
 */

describe('policy flag', () => {
  it('reads askBeforeSwitch; older masters (absent) read as off', () => {
    const base = { mode: 'auto', maxWaitHours: 6, fallbacks: [{ runtime: 'pi' }], allowPaidFallback: false };
    expect(parsePolicy(base).askBeforeSwitch).toBe(false);
    expect(parsePolicy({ ...base, askBeforeSwitch: true }).askBeforeSwitch).toBe(true);
    expect(parsePolicy({ ...base, askBeforeSwitch: 'yes' }).askBeforeSwitch).toBe(false);
  });
});

describe('runtime.fallback approval', () => {
  it('has an action label in both languages and the classic list', () => {
    expect(ACTION_LABELS['runtime.fallback']).toMatch(/another runtime/);
    expect(actionText('runtime.fallback', messagesFor('en'))).toBe(
      'Continue on another runtime after a limit',
    );
    expect(actionText('runtime.fallback', messagesFor('tr'))).toBe('Limitten sonra başka runtime’la devam');
  });

  it('parses the switch facts leniently (older master / odd values: null or dropped)', () => {
    expect(parseRuntimeSwitch(undefined)).toBeNull();
    expect(parseRuntimeSwitch(null)).toBeNull();
    expect(
      parseRuntimeSwitch({
        limitedRuntime: 'codex',
        resetAt: '2026-12-21T10:00:00.000Z',
        to: ['Pi', 3],
        workerId: 'wrk_x',
        handoff: { fromRuntime: 'codex', changes: ' a.ts | 2 +-', plan: 5, lastMessage: 'half way' },
      }),
    ).toEqual({
      limitedRuntime: 'codex',
      resetAt: '2026-12-21T10:00:00.000Z',
      to: ['Pi'],
      queued: false,
      handoff: { fromRuntime: 'codex', changes: ' a.ts | 2 +-', plan: null, lastMessage: 'half way' },
    });
    expect(parseRuntimeSwitch({ to: 'x', handoff: { changes: 'x' } })).toEqual({
      limitedRuntime: null,
      resetAt: null,
      to: [],
      queued: false,
      handoff: null,
    });
    // §13.3: a queued job's question (no machine, no handoff).
    expect(
      parseRuntimeSwitch({
        limitedRuntime: 'codex',
        resetAt: null,
        to: ['Pi'],
        workerId: null,
        queued: true,
        handoff: null,
      })?.queued,
    ).toBe(true);
  });

  it('the card shows the limit, the target and the handoff as text', () => {
    render(
      <I18nProvider locale="en">
        <RuntimeSwitchCall
          facts={{
            limitedRuntime: 'codex',
            resetAt: '2026-12-21T10:00:00.000Z',
            to: ['Pi'],
            queued: false,
            handoff: {
              fromRuntime: 'codex',
              changes: ' progress.txt | 1 +\n 1 file changed, 1 insertion(+)',
              plan: '[x] read the code\n[ ] write the fix',
              lastMessage: '<b>half way</b>',
            },
          }}
        />
      </I18nProvider>,
    );
    const card = screen.getByTestId('runtime-switch-call');
    expect(card.textContent).toContain('Codex reached its usage limit');
    expect(screen.getByTestId('runtime-switch-to').textContent).toBe('It would continue on: Pi');
    expect(screen.getByTestId('runtime-switch-changes').textContent).toContain('progress.txt | 1 +');
    expect(screen.getByTestId('runtime-switch-plan').textContent).toContain('[ ] write the fix');
    // Untrusted text: rendered literally, never as markup.
    expect(screen.getByTestId('runtime-switch-last').textContent).toBe('<b>half way</b>');
    expect(screen.getByTestId('runtime-switch-last').querySelector('b')).toBeNull();
  });

  it('without a handoff (older worker) it says so, in Turkish too', () => {
    render(
      <I18nProvider locale="tr">
        <RuntimeSwitchCall
          facts={{
            limitedRuntime: 'claude-code',
            resetAt: null,
            to: ['Codex'],
            queued: false,
            handoff: null,
          }}
        />
      </I18nProvider>,
    );
    const card = screen.getByTestId('runtime-switch-call');
    expect(card.textContent).toContain('kullanım limitine ulaştı');
    expect(card.textContent).toContain('Sıfırlanma zamanı bildirilmedi');
    expect(card.textContent).toContain('Makine bir devir notu göndermedi');
    expect(screen.queryByTestId('runtime-switch-handoff')).toBeNull();
  });

  it('a queued job (§13.3) says it has not started instead of "no handoff", in both languages', () => {
    const facts = {
      limitedRuntime: 'claude-code',
      resetAt: '2026-12-21T10:00:00.000Z',
      to: ['Codex'],
      queued: true,
      handoff: null,
    };
    const { unmount } = render(
      <I18nProvider locale="en">
        <RuntimeSwitchCall facts={facts} />
      </I18nProvider>,
    );
    expect(screen.getByTestId('runtime-switch-no-handoff').textContent).toContain('has not started yet');
    unmount();
    render(
      <I18nProvider locale="tr">
        <RuntimeSwitchCall facts={facts} />
      </I18nProvider>,
    );
    expect(screen.getByTestId('runtime-switch-no-handoff').textContent).toContain('henüz başlamadı');
  });
});

describe('job page pause', () => {
  const pause = {
    id: 'p1',
    status: 'paused',
    cause: 'usage_limit',
    requestId: '',
    workerId: 'wrk_a',
    requestedAt: '2026-12-20T10:00:00.000Z',
    retainUntil: '2026-12-27T10:00:00.000Z',
    usageLimit: { runtime: 'codex', action: 'wait', switch: 'asked' },
  };

  it('carries the pending switch request; older masters have none', () => {
    const p = parsePause({
      ...pause,
      switchRequest: { id: 'r1', status: 'pending', expiresAt: '2026-12-21T10:00:00.000Z', to: ['Pi'] },
    });
    expect(p?.usageLimit?.switch).toBe('asked');
    expect(p?.switchRequest).toEqual({
      id: 'r1',
      status: 'pending',
      expiresAt: '2026-12-21T10:00:00.000Z',
      to: ['Pi'],
    });
    const old = parsePause({ ...pause, usageLimit: { runtime: 'codex', action: 'wait' } });
    expect(old?.switchRequest).toBeNull();
    expect(old?.usageLimit?.switch).toBeNull();
    expect(parsePause({ ...pause, usageLimit: { switch: 'bogus' } })?.usageLimit?.switch).toBeNull();
  });
});
