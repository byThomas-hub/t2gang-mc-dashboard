import { useCallback, useEffect, useState } from 'react';
import { Activity, Clock, Cpu, HardDrive, MemoryStick } from 'lucide-react';
import { METRIC_RANGE_MS, type HostStats, type MetricRange } from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { formatBytes, formatDuration } from '../lib/format';
import { LineChart } from '../components/LineChart';
import { RangePicker } from './Monitoring';

/** Ressources de la machine (le VPS) : processeur, mémoire, disques. */
export function HostPage() {
  const [range, setRange] = useState<MetricRange>('24h');
  const [data, setData] = useState<HostStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    try {
      setData(await api<HostStats>(`/api/host?range=${range}`));
      setNow(Date.now());
      setError(null);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');
    }
  }, [range]);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [load]);

  const from = now - METRIC_RANGE_MS[range];
  const gap = 2.5 * Math.max(30_000, METRIC_RANGE_MS[range] / 300);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Ressources du VPS</h1>
          <p className="muted">Toute la machine : le serveur Minecraft, le dashboard, les sauvegardes.</p>
        </div>
        <RangePicker value={range} onChange={setRange} />
      </div>
      {error && <p className="form-error">{error}</p>}
      {!data && !error && <div className="card skeleton" style={{ height: 320 }} />}
      {data && (
        <>
          <div className="stat-row">
            <div className="card stat-card">
              <span className="stat-label">
                <Cpu size={16} /> Processeur
              </span>
              <strong className="stat-value">{data.cpuPercent != null ? `${data.cpuPercent.toFixed(0)} %` : '—'}</strong>
              <span className="muted small">{data.cores} cœurs</span>
            </div>
            <div className="card stat-card">
              <span className="stat-label">
                <MemoryStick size={16} /> Mémoire
              </span>
              <strong className="stat-value">{formatBytes(data.memUsed)}</strong>
              <span className="muted small">sur {formatBytes(data.memTotal)}</span>
            </div>
            <div className="card stat-card">
              <span className="stat-label">
                <Activity size={16} /> Charge
              </span>
              <strong className="stat-value">{data.load[0]}</strong>
              <span className="muted small">
                5 min {data.load[1]} · 15 min {data.load[2]}
              </span>
            </div>
            <div className="card stat-card">
              <span className="stat-label">
                <Clock size={16} /> Allumé depuis
              </span>
              <strong className="stat-value">{formatDuration(data.uptimeSeconds * 1000)}</strong>
            </div>
          </div>

          <section className="card">
            <h2>
              <HardDrive size={15} /> Disques
            </h2>
            <div className="disk-list">
              {data.disks.map((d) => {
                const pct = Math.round((d.used / d.total) * 100);
                return (
                  <div key={d.label} className="disk">
                    <div className="disk-head">
                      <strong>{d.label}</strong>
                      <span className="muted small">
                        {formatBytes(d.used)} / {formatBytes(d.total)} · reste {formatBytes(d.total - d.used)}
                      </span>
                    </div>
                    <div className={`bar ${pct >= 90 ? 'bad' : pct >= 75 ? 'warn' : ''}`}>
                      <span style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <div className="chart-grid-2">
            <section className="card chart-card">
              <h2>
                <Cpu size={15} /> Processeur (toute la machine)
              </h2>
              <LineChart data={data.points.map((p) => ({ t: p.t, v: p.cpu }))} gapMs={gap} from={from} to={now} min={0} max={100} format={(v) => `${v.toFixed(0)} %`} />
            </section>
            <section className="card chart-card">
              <h2>
                <MemoryStick size={15} /> Mémoire
              </h2>
              <LineChart
                data={data.points.map((p) => ({ t: p.t, v: p.mem }))}
                gapMs={gap}
                from={from}
                to={now}
                max={data.memTotal}
                format={(v) => formatBytes(v)}
                reference={{ value: data.memTotal, label: 'total' }}
                color="#7aa2ff"
              />
            </section>
          </div>
        </>
      )}
    </div>
  );
}
