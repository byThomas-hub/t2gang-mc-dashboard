import { useCallback, useEffect, useState } from 'react';
import type { NavGroup, NavItem } from '../nav';

/** Ordre et éléments masqués du menu, propres à chaque compte (gardés sur cet appareil). */
interface NavPrefs {
  order: Record<string, string[]>; // groupe → chemins dans l'ordre voulu
  hidden: string[];
}

const empty: NavPrefs = { order: {}, hidden: [] };
const keyFor = (username: string) => `mcd-menu-${username}`;

function read(username: string): NavPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(keyFor(username)) ?? 'null') as Partial<NavPrefs> | null;
    return { order: raw?.order ?? {}, hidden: Array.isArray(raw?.hidden) ? raw.hidden : [] };
  } catch {
    return empty;
  }
}

export function useNavPrefs(username: string | undefined) {
  const [prefs, setPrefs] = useState<NavPrefs>(() => (username ? read(username) : empty));
  useEffect(() => {
    if (username) setPrefs(read(username));
  }, [username]);

  const save = useCallback(
    (next: NavPrefs) => {
      setPrefs(next);
      if (username) localStorage.setItem(keyFor(username), JSON.stringify(next));
    },
    [username],
  );

  /** Éléments d'un groupe dans l'ordre choisi (les nouveaux à la fin). */
  const sorted = useCallback(
    (group: NavGroup, items: NavItem[]) => {
      const order = prefs.order[group.label] ?? [];
      const rank = (p: string) => (order.indexOf(p) < 0 ? 1000 + items.findIndex((i) => i.path === p) : order.indexOf(p));
      return [...items].sort((a, b) => rank(a.path) - rank(b.path));
    },
    [prefs],
  );

  const move = (group: NavGroup, items: NavItem[], path: string, delta: -1 | 1) => {
    const list = sorted(group, items).map((i) => i.path);
    const i = list.indexOf(path);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j]!, list[i]!];
    save({ ...prefs, order: { ...prefs.order, [group.label]: list } });
  };

  const toggleHidden = (path: string) => {
    if (path === '/') return; // le tableau de bord reste toujours visible
    save({ ...prefs, hidden: prefs.hidden.includes(path) ? prefs.hidden.filter((p) => p !== path) : [...prefs.hidden, path] });
  };

  return { hidden: prefs.hidden, sorted, move, toggleHidden, reset: () => save(empty), customized: prefs.hidden.length > 0 || Object.keys(prefs.order).length > 0 };
}
