const DAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

const time = (h: string, m: string) => `${Number(h)} h${m === '0' ? '' : ` ${m.padStart(2, '0')}`}`;

/** Traduit les expressions cron courantes en français ; sinon, renvoie l'expression telle quelle. */
export function describeCron(expr: string): string {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return expr;
  const [m, h, dom, mon, dow] = parts as [string, string, string, string, string];
  const num = (s: string) => /^\d+$/.test(s);

  if (m === '*' && h === '*' && dom === '*' && mon === '*' && dow === '*') return 'Toutes les minutes';
  if (num(m) && h === '*' && dom === '*' && mon === '*' && dow === '*') return m === '0' ? 'Toutes les heures' : `Toutes les heures à ${m} min`;
  const everyH = /^\*\/(\d+)$/.exec(h);
  if (num(m) && everyH && dom === '*' && mon === '*' && dow === '*') return `Toutes les ${everyH[1]} heures${m !== '0' ? ` (à ${m} min)` : ''}`;
  const everyM = /^\*\/(\d+)$/.exec(m);
  if (everyM && h === '*' && dom === '*' && mon === '*' && dow === '*') return `Toutes les ${everyM[1]} minutes`;
  if (num(m) && num(h)) {
    const at = `à ${time(h, m)}`;
    if (dom === '*' && mon === '*' && dow === '*') return `Tous les jours ${at}`;
    if (dom === '*' && mon === '*' && num(dow)) return `Chaque ${DAYS[Number(dow) % 7]} ${at}`;
    if (dom === '*' && mon === '*' && dow === '1-5') return `Du lundi au vendredi ${at}`;
    if (dom === '*' && mon === '*' && (dow === '0,6' || dow === '6,0')) return `Le week-end ${at}`;
    if (num(dom) && mon === '*' && dow === '*') return `Le ${dom === '1' ? '1er' : dom} de chaque mois ${at}`;
    if (num(dom) && num(mon) && dow === '*') return `Chaque ${dom === '1' ? '1er' : dom} ${MONTHS[Number(mon) - 1] ?? mon} ${at}`;
  }
  return expr;
}
