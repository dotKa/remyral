import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DyTryLocalBanner } from '../src/diyalog/onboarding/TryLocalBanner';
import { I18nProvider } from '../src/i18n/I18nProvider';

// Try-it mode (remyral-ctl try): the shell's "local trial, not for production" band.
describe('DyTryLocalBanner', () => {
  it('shows the band when the master runs in try-it mode', async () => {
    render(
      <I18nProvider locale="tr">
        <DyTryLocalBanner load={() => Promise.resolve({ required: false, tryLocal: true })} />
      </I18nProvider>,
    );
    expect((await screen.findByTestId('dy-try-local')).textContent).toContain('Deneme modu');
  });

  it('shows nothing on a real installation or when the status cannot be read', async () => {
    const { container } = render(
      <I18nProvider locale="tr">
        <DyTryLocalBanner load={() => Promise.resolve({ required: false, tryLocal: false })} />
        <DyTryLocalBanner load={() => Promise.reject(new Error('offline'))} />
      </I18nProvider>,
    );
    await Promise.resolve();
    expect(container.querySelector('[data-testid="dy-try-local"]')).toBeNull();
  });
});
