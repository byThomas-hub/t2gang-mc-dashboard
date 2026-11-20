import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowDown, Copy, ExternalLink, Send, Trash2 } from 'lucide-react';
import type { CommandResponse, ConsoleLine, ConsoleServerMessage } from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { applySuggestion, suggest } from '../lib/commands';
import { useToast } from '../lib/toast';

type Kind = 'error' | 'warn' | 'chat' | 'player' | 'command' | 'response' | 'info';
interface Line extends ConsoleLine {
  id: number;
  kind: Kind;
}

const FILTERS: { id: 'all' | Kind; label: string }[] = [
  { id: 'all', label: 'Tout' },
  { id: 'error', label: 'Erreurs' },
  { id: 'warn', label: 'Avertissements' },
  { id: 'chat', label: 'Chat' },
  { id: 'player', label: 'Joueurs' },
];

const MAX_LINES = 2000;
const HISTORY_KEY = 'mcd.console.history';

function classify(text: string): Kind {
  if (/\/(ERROR|FATAL)\]|^\s*at |Exception|Caused by:/.test(text)) return 'error';
  if (/\/WARN\]/.test(text)) return 'warn';
  if (/joined the game|left the game|logged in with entity|lost connection|UUID of player|was kicked|Banned /.test(text)) return 'player';
  if (/\]: (<[^>]+>|\[Server\]|\[Not Secure\]|\* )/.test(text)) return 'chat';
  return 'info';
}

let nextId = 1;
const toLines = (lines: ConsoleLine[], kind?: Kind): Line[] =>
  lines.map((l) => ({ ...l, id: nextId++, kind: kind ?? classify(l.text) }));

function loadHistory(): string[] {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]') as string[];
  } catch {
    return [];
  }
}

export function Console({ serverId, players, running, popout }: { serverId: string; players: string[]; running: boolean; popout?: boolean }) {
  const { can } = useAuth();
  const toast = useToast();
  const [lines, setLines] = useState<Line[]>([]);
  const [filter, setFilter] = useState<'all' | Kind>('all');
  const [connection, setConnection] = useState<'connecting' | 'open' | 'closed'>('connecting');
  const [atBottom, setAtBottom] = useState(true);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [suggestionIndex, setSuggestionIndex] = useState(0);
  const history = useRef<string[]>(loadHistory());
  const historyPos = useRef(-1);
  const scroller = useRef<HTMLDivElement>(null);
  const canWrite = can('console.write');

  // ── Connexion WebSocket avec reconnexion automatique ───────────────────
  useEffect(() => {
    let ws: WebSocket | null = null;
    let stopped = false;
    let retry = 1000;
    let timer: ReturnType<typeof setTimeout>;

    const connect = () => {
      setConnection('connecting');
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${proto}://${location.host}/api/servers/${encodeURIComponent(serverId)}/console`);
      ws.onopen = () => {
        setConnection('open');
        retry = 1000;
      };
      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data as string) as ConsoleServerMessage;
        if (msg.type === 'backlog') setLines(toLines(msg.lines));
        else if (msg.type === 'lines') setLines((prev) => [...prev, ...toLines(msg.lines)].slice(-MAX_LINES));
      };
      ws.onclose = (e) => {
        setConnection('closed');
        if (stopped || e.code === 4001) return; // 4001 : session expirée
        timer = setTimeout(connect, retry);
        retry = Math.min(retry * 2, 15_000);
      };
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      ws?.close();
    };
  }, [serverId]);

  const visible = useMemo(() => (filter === 'all' ? lines : lines.filter((l) => l.kind === filter)), [lines, filter]);

  // Défilement automatique seulement si on est déjà en bas
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && atBottom) el.scrollTop = el.scrollHeight;
  }, [visible, atBottom]);

  const onScroll = () => {
    const el = scroller.current;
    if (el) setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
  };

  // ── Commandes ───────────────────────────────────────────────────────
  const suggestions = useMemo(() => (canWrite && input ? suggest(input, players) : []), [input, players, canWrite]);
  useEffect(() => setSuggestionIndex(0), [input]);

  const send = useCallback(async () => {
    const command = input.trim();
    if (!command || sending) return;
    setSending(true);
    const now = new Date().toISOString();
    setLines((prev) => [...prev, ...toLines([{ ts: now, text: `> ${command}` }], 'command')].slice(-MAX_LINES));
    history.current = [command, ...history.current.filter((h) => h !== command)].slice(0, 100);
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(history.current));
    } catch {
      /* rien */
    }
    historyPos.current = -1;
    setInput('');
    setAtBottom(true);
    try {
      const res = await api<CommandResponse>(`/api/servers/${encodeURIComponent(serverId)}/command`, { method: 'POST', body: { command } });
      const text = res.response.trim() || '(commande exécutée, pas de réponse)';
      setLines((prev) => [...prev, ...toLines(text.split('\n').map((t) => ({ ts: new Date().toISOString(), text: t })), 'response')].slice(-MAX_LINES));
    } catch (err) {
      const msg = err instanceof ApiRequestError ? err.message : 'Erreur inattendue.';
      setLines((prev) => [...prev, ...toLines([{ ts: new Date().toISOString(), text: msg }], 'error')]);
    } finally {
      setSending(false);
    }
  }, [input, sending, serverId]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Tab' && suggestions.length > 0) {
      e.preventDefault();
      setInput(applySuggestion(input, suggestions[suggestionIndex] ?? suggestions[0]!));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      void send();
      return;
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      if (suggestions.length > 0 && !e.altKey && historyPos.current === -1 && input) {
        e.preventDefault();
        setSuggestionIndex((i) => (i + (e.key === 'ArrowDown' ? 1 : suggestions.length - 1)) % suggestions.length);
        return;
      }
      e.preventDefault();
      const h = history.current;
      if (e.key === 'ArrowUp' && historyPos.current < h.length - 1) historyPos.current++;
      if (e.key === 'ArrowDown') historyPos.current = Math.max(-1, historyPos.current - 1);
      setInput(historyPos.current === -1 ? '' : (h[historyPos.current] ?? ''));
    }
    if (e.key === 'Escape') setInput('');
  };

  const copy = async () => {
    await navigator.clipboard.writeText(visible.map((l) => l.text).join('\n'));
    toast('info', `${visible.length} lignes copiées.`);
  };

  const openPopout = () => {
    window.open(`/console/fenetre?serveur=${encodeURIComponent(serverId)}`, `console-${serverId}`, 'width=1000,height=700');
  };

  return (
    <div className={`console ${popout ? 'console-popout' : ''}`}>
      <div className="console-toolbar">
        <div className="chips" role="tablist" aria-label="Filtrer la console">
          {FILTERS.map((f) => (
            <button key={f.id} role="tab" aria-selected={filter === f.id} className={`chip ${filter === f.id ? 'active' : ''}`} onClick={() => setFilter(f.id)}>
              {f.label}
              {f.id !== 'all' && <span className="chip-count">{lines.filter((l) => l.kind === f.id).length}</span>}
            </button>
          ))}
        </div>
        <div className="console-actions">
          <span className={`conn conn-${connection}`} title={connection === 'open' ? 'Console connectée' : 'Reconnexion…'}>
            <span className="dot" /> {connection === 'open' ? 'En direct' : connection === 'connecting' ? 'Connexion…' : 'Déconnectée'}
          </span>
          <button className="icon-btn" onClick={copy} title="Copier les lignes affichées" aria-label="Copier">
            <Copy size={16} />
          </button>
          <button className="icon-btn" onClick={() => setLines([])} title="Vider l'affichage" aria-label="Vider">
            <Trash2 size={16} />
          </button>
          {!popout && (
            <button className="icon-btn" onClick={openPopout} title="Ouvrir dans une fenêtre" aria-label="Ouvrir dans une fenêtre">
              <ExternalLink size={16} />
            </button>
          )}
        </div>
      </div>

      <div className="console-screen" ref={scroller} onScroll={onScroll} role="log" aria-live="off">
        {visible.length === 0 && (
          <div className="console-empty">{connection === 'open' ? 'Aucune ligne pour ce filtre.' : 'Connexion à la console…'}</div>
        )}
        {visible.map((l) => (
          <div key={l.id} className={`cl cl-${l.kind}`}>
            {l.text}
          </div>
        ))}
      </div>
      {!atBottom && (
        <button className="console-bottom btn btn-sm btn-ghost" onClick={() => setAtBottom(true)}>
          <ArrowDown size={14} /> Aller en bas
        </button>
      )}

      {canWrite && (
        <div className="console-input">
          {suggestions.length > 0 && (
            <ul className="suggestions" role="listbox">
              {suggestions.map((s, i) => (
                <li key={s} role="option" aria-selected={i === suggestionIndex}>
                  <button type="button" onMouseDown={(e) => (e.preventDefault(), setInput(applySuggestion(input, s)))}>
                    {s}
                  </button>
                </li>
              ))}
              <li className="suggestions-hint">Tab pour compléter</li>
            </ul>
          )}
          <span className="prompt">/</span>
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={running ? 'Commande (↑/↓ historique, Tab compléter)' : 'Serveur arrêté'}
            disabled={!running}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            aria-label="Commande serveur"
            maxLength={1000}
          />
          <button className="btn btn-primary btn-sm" onClick={() => void send()} disabled={!running || !input.trim() || sending} aria-label="Envoyer">
            <Send size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
