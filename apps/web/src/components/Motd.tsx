import { useRef } from 'react';

/** Codes couleur et format de Minecraft (§). */
export const MC_COLORS: Record<string, { hex: string; name: string }> = {
  '0': { hex: '#000000', name: 'Noir' },
  '1': { hex: '#0000AA', name: 'Bleu foncé' },
  '2': { hex: '#00AA00', name: 'Vert foncé' },
  '3': { hex: '#00AAAA', name: 'Cyan foncé' },
  '4': { hex: '#AA0000', name: 'Rouge foncé' },
  '5': { hex: '#AA00AA', name: 'Violet' },
  '6': { hex: '#FFAA00', name: 'Or' },
  '7': { hex: '#AAAAAA', name: 'Gris' },
  '8': { hex: '#555555', name: 'Gris foncé' },
  '9': { hex: '#5555FF', name: 'Bleu' },
  a: { hex: '#55FF55', name: 'Vert' },
  b: { hex: '#55FFFF', name: 'Cyan' },
  c: { hex: '#FF5555', name: 'Rouge' },
  d: { hex: '#FF55FF', name: 'Rose' },
  e: { hex: '#FFFF55', name: 'Jaune' },
  f: { hex: '#FFFFFF', name: 'Blanc' },
};
const FORMATS = [
  { code: 'l', label: 'G', title: 'Gras' },
  { code: 'o', label: 'I', title: 'Italique' },
  { code: 'n', label: 'S', title: 'Souligné' },
  { code: 'm', label: 'B', title: 'Barré' },
  { code: 'k', label: '?', title: 'Brouillé' },
  { code: 'r', label: '⟲', title: 'Réinitialiser' },
];

interface Span {
  text: string;
  color: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  obf: boolean;
}

function parse(line: string): Span[] {
  const spans: Span[] = [];
  let cur: Omit<Span, 'text'> = { color: '#AAAAAA', bold: false, italic: false, underline: false, strike: false, obf: false };
  let buf = '';
  const flush = () => {
    if (buf) spans.push({ ...cur, text: buf });
    buf = '';
  };
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    const code = line[i + 1]?.toLowerCase();
    if ((ch === '§' || ch === '&') && code && (MC_COLORS[code] || 'lonmkr'.includes(code))) {
      flush();
      if (MC_COLORS[code]) cur = { color: MC_COLORS[code].hex, bold: false, italic: false, underline: false, strike: false, obf: false };
      else if (code === 'l') cur.bold = true;
      else if (code === 'o') cur.italic = true;
      else if (code === 'n') cur.underline = true;
      else if (code === 'm') cur.strike = true;
      else if (code === 'k') cur.obf = true;
      else if (code === 'r') cur = { color: '#AAAAAA', bold: false, italic: false, underline: false, strike: false, obf: false };
      i++;
      continue;
    }
    buf += ch;
  }
  flush();
  return spans;
}

/** Aperçu façon liste multijoueur. */
export function MotdPreview({ value, icon, name = 'T2GANG' }: { value: string; icon?: string | null; name?: string }) {
  const lines = value.replace(/&(?=[0-9a-fk-or])/gi, '§').split('\n').slice(0, 2);
  return (
    <div className="motd-preview" aria-label="Aperçu du MOTD">
      <img src={icon ?? '/icon.svg'} alt="" className="motd-icon" />
      <div className="motd-text">
        <div className="motd-name">{name}</div>
        {lines.map((l, i) => (
          <div key={i} className="motd-line">
            {parse(l).map((s, j) => (
              <span
                key={j}
                className={s.obf ? 'mc-obf' : undefined}
                style={{
                  color: s.color,
                  fontWeight: s.bold ? 700 : 400,
                  fontStyle: s.italic ? 'italic' : undefined,
                  textDecoration: [s.underline && 'underline', s.strike && 'line-through'].filter(Boolean).join(' ') || undefined,
                }}
              >
                {s.text}
              </span>
            ))}
            {l === '' && ' '}
          </div>
        ))}
      </div>
      <div className="motd-ping" aria-hidden>
        <i />
        <i />
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}

/** Champ MOTD : 2 lignes, palette de couleurs, insertion au curseur, aperçu. */
export function MotdEditor({ value, onChange, icon }: { value: string; onChange: (v: string) => void; icon?: string | null }) {
  const area = useRef<HTMLTextAreaElement>(null);

  const insert = (code: string) => {
    const el = area.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const next = value.slice(0, start) + `§${code}` + value.slice(end);
    onChange(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + 2, start + 2);
    });
  };

  return (
    <div className="motd-editor">
      <div className="motd-palette" role="toolbar" aria-label="Couleurs et styles">
        {Object.entries(MC_COLORS).map(([code, c]) => (
          <button key={code} type="button" className="swatch" style={{ background: c.hex }} title={`${c.name} (§${code})`} onClick={() => insert(code)} />
        ))}
        <span className="palette-sep" />
        {FORMATS.map((f) => (
          <button key={f.code} type="button" className="fmt" title={`${f.title} (§${f.code})`} onClick={() => insert(f.code)}>
            {f.label}
          </button>
        ))}
      </div>
      <textarea
        ref={area}
        rows={2}
        value={value}
        onChange={(e) => onChange(e.target.value.split('\n').slice(0, 2).join('\n'))}
        spellCheck={false}
        className="motd-input"
      />
      <MotdPreview value={value} icon={icon} />
      <p className="muted small">2 lignes maximum. Tu peux aussi taper les codes à la main avec § ou &amp;.</p>
    </div>
  );
}
