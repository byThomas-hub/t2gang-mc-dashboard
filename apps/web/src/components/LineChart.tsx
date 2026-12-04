import { useEffect, useMemo, useRef, useState } from 'react';

export interface Series {
  t: number;
  v: number | null;
}

interface Props {
  data: Series[];
  /** Écart (ms) au-delà duquel la courbe est coupée (serveur éteint) */
  gapMs: number;
  from: number;
  to: number;
  format: (v: number) => string;
  /** Texte complémentaire dans l'infobulle (ex. ms par tick) */
  extra?: (t: number) => string | null;
  min?: number;
  max?: number;
  /** Ligne de référence (limite de mémoire, 20 TPS…) */
  reference?: { value: number; label: string } | null;
  color?: string;
  height?: number;
  markers?: { t: number; kind: 'start' | 'stop' | 'crash' }[];
}

const PAD = { top: 10, right: 8, bottom: 20, left: 44 };
const timeFmt = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', hour: '2-digit', minute: '2-digit' });

/** Petit graphique SVG sans dépendance : courbe + aire, coupures, survol. */
export function LineChart({ data, gapMs, from, to, format, extra, min = 0, max, reference, color = 'var(--accent)', height = 160, markers = [] }: Props) {
  const ref = useRef<SVGSVGElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<Series | null>(null);
  // Le dessin suit la largeur réelle : le texte des axes n'est jamais déformé
  const [W, setW] = useState(600);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.round(e!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = height;
  const values = data.map((d) => d.v).filter((v): v is number => v !== null);
  const top = Math.max(max ?? 0, ...values, reference?.value ?? 0, min + 1) * (max === undefined ? 1.1 : 1);
  const x = (t: number) => PAD.left + ((t - from) / Math.max(1, to - from)) * (W - PAD.left - PAD.right);
  const y = (v: number) => PAD.top + (1 - (v - min) / Math.max(1e-9, top - min)) * (H - PAD.top - PAD.bottom);
  const long = to - from > 2 * 86400_000;

  const { line, area } = useMemo(() => {
    let line = '';
    let area = '';
    let seg: Series[] = [];
    const flush = () => {
      if (!seg.length) return;
      const pts = seg.map((p) => `${x(p.t).toFixed(1)},${y(p.v!).toFixed(1)}`);
      line += `M${pts.join('L')}`;
      area += `M${x(seg[0]!.t).toFixed(1)},${y(min)}L${pts.join('L')}L${x(seg[seg.length - 1]!.t).toFixed(1)},${y(min)}Z`;
      seg = [];
    };
    let prev: Series | null = null;
    for (const p of data) {
      if (p.v === null || (prev && p.t - prev.t > gapMs)) flush();
      if (p.v !== null) seg.push(p);
      prev = p;
    }
    flush();
    return { line, area };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, gapMs, from, to, top, min, H, W]);

  const onMove = (e: React.PointerEvent) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r || !data.length) return;
    const t = from + ((((e.clientX - r.left) / r.width) * W - PAD.left) / (W - PAD.left - PAD.right)) * (to - from);
    let best: Series | null = null;
    for (const p of data) if (p.v !== null && (!best || Math.abs(p.t - t) < Math.abs(best.t - t))) best = p;
    setHover(best && Math.abs(best.t - t) < gapMs ? best : null);
  };

  const ticks = [top, (top + min) / 2, min];
  return (
    <div className="chart" ref={box}>
      <svg ref={ref} viewBox={`0 0 ${W} ${H}`} style={{ height: H }} onPointerMove={onMove} onPointerLeave={() => setHover(null)} role="img">
        {ticks.map((v) => (
          <g key={v}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} className="chart-grid" />
            <text x={PAD.left - 6} y={y(v) + 4} className="chart-axis" textAnchor="end">
              {format(v)}
            </text>
          </g>
        ))}
        {reference && (
          <g>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(reference.value)} y2={y(reference.value)} className="chart-ref" />
            <text x={W - PAD.right - 4} y={y(reference.value) - 4} className="chart-axis" textAnchor="end">
              {reference.label}
            </text>
          </g>
        )}
        {markers.map((m) => (
          <line key={`${m.t}-${m.kind}`} x1={x(m.t)} x2={x(m.t)} y1={PAD.top} y2={H - PAD.bottom} className={`chart-marker ${m.kind}`} />
        ))}
        <path d={area} fill={color} opacity={0.14} />
        <path d={line} fill="none" stroke={color} strokeWidth={1.8} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        <text x={PAD.left} y={H - 4} className="chart-axis">
          {(long ? dayFmt : timeFmt).format(from)}
        </text>
        <text x={W - PAD.right} y={H - 4} className="chart-axis" textAnchor="end">
          maintenant
        </text>
        {hover && hover.v !== null && (
          <g>
            <line x1={x(hover.t)} x2={x(hover.t)} y1={PAD.top} y2={H - PAD.bottom} className="chart-cursor" />
            <circle cx={x(hover.t)} cy={y(hover.v)} r={3.5} fill={color} />
          </g>
        )}
      </svg>
      {hover && hover.v !== null && (
        <div className="chart-tip" style={{ left: `${Math.min(80, Math.max(8, (x(hover.t) / W) * 100))}%` }}>
          <strong>{format(hover.v)}</strong> {extra?.(hover.t)} <span className="muted">{(long ? dayFmt : timeFmt).format(hover.t)}</span>
        </div>
      )}
      {values.length === 0 && <div className="chart-empty muted small">Pas encore de données</div>}
    </div>
  );
}
