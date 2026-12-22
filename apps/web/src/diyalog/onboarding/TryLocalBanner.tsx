import { type ReactNode, useEffect, useState } from 'react';
import { getSetupStatus, type SetupStatus } from '../../api/selfhost';
import { useT } from '../../i18n/I18nProvider';
import { DyIcon } from '../icons';

/**
 * Try-it mode (`remyral-ctl try`, docs/ops/try-it-local.md): a band on every screen of a master that runs as a local
 * trial (REMYRAL_TRY_LOCAL; `GET /setup/status` says `tryLocal`). Not dismissible: the installation is plain http on
 * 127.0.0.1 with its data in local Docker volumes, and nobody should mistake it for a production console.
 */
export function DyTryLocalBanner(props: { readonly load?: () => Promise<SetupStatus> }): ReactNode {
  const t = useT().selfhost.tryLocal;
  const [on, setOn] = useState(false);
  const load = props.load ?? getSetupStatus;
  useEffect(() => {
    let alive = true;
    load().then(
      (s) => {
        if (alive) setOn(s.tryLocal);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [load]);
  if (!on) return null;
  return <TryLocalBand text={t.banner} />;
}

/** The band itself (also under the sign-in form, which reads the setup status already). */
export function TryLocalBand(props: { readonly text: string }): ReactNode {
  return (
    <div
      role="note"
      data-testid="dy-try-local"
      className="dy-surface flex items-center gap-2 border-b border-dy-line bg-dy-amber-soft px-4 py-2 text-[0.875rem] font-bold text-dy-amber-ink"
    >
      <DyIcon name="warn" className="size-4 shrink-0" />
      <span className="min-w-0 flex-1">{props.text}</span>
    </div>
  );
}
