import { useEffect, useState } from 'react';
import { ChevronDown, Siren, Stethoscope, X } from 'lucide-react';
import type { CrashAnalysis } from '@mcd/shared';
import { api } from '../lib/api';

const dateTimeFmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

/** Détail d'un diagnostic : cause, solution, lignes en cause. */
export function CrashDetails({ crash, open: initial = false }: { crash: CrashAnalysis; open?: boolean }) {
  const [open, setOpen] = useState(initial);
  return (
    <div className="crash-details">
      <p>
        <strong>{crash.title}</strong> — {crash.explanation}
      </p>
      <p className="crash-fix">
        <Stethoscope size={14} /> {crash.fix}
      </p>
      {(crash.evidence || crash.causedBy) && (
        <button className="link-btn small" onClick={() => setOpen(!open)}>
          <ChevronDown size={12} style={{ transform: open ? 'rotate(180deg)' : undefined }} /> {open ? 'Masquer' : 'Voir'} les lignes en cause
        </button>
      )}
      {open && (
        <pre className="crash-evidence">
          {[crash.evidence, crash.causedBy].filter(Boolean).join('\n…\n')}
          {'\n'}
          <span className="muted">(source : {crash.source})</span>
        </pre>
      )}
    </div>
  );
}

/** Bandeau du tableau de bord : le dernier plantage des dernières 24 h. */
export function CrashBanner({ serverId }: { serverId: string }) {
  const [crash, setCrash] = useState<CrashAnalysis | null>(null);
  const key = `mcd-crash-vu-${serverId}`;
  useEffect(() => {
    api<{ crashes: CrashAnalysis[] }>(`/api/servers/${serverId}/crashes`)
      .then((r) => {
        const last = r.crashes[0];
        if (last && Date.now() - last.t < 86400_000 && localStorage.getItem(key) !== String(last.id)) setCrash(last);
      })
      .catch(() => undefined);
  }, [serverId, key]);
  if (!crash) return null;
  return (
    <div className="callout callout-bad crash-banner">
      <Siren size={18} />
      <div className="grow">
        <p>
          <strong>Plantage le {dateTimeFmt.format(crash.t)}</strong>
        </p>
        <CrashDetails crash={crash} />
      </div>
      <button
        className="btn btn-sm btn-ghost"
        aria-label="Masquer"
        onClick={() => {
          localStorage.setItem(key, String(crash.id));
          setCrash(null);
        }}
      >
        <X size={14} />
      </button>
    </div>
  );
}
