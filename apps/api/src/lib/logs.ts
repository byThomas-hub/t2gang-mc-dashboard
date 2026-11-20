import type { ConsoleLine } from '@mcd/shared';

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[()][A-Za-z0-9]|\r/g;

/**
 * Décode le flux de logs Docker en lignes horodatées.
 * - conteneur sans TTY : flux multiplexé (en-tête de 8 octets par trame) ;
 * - conteneur avec TTY (cas de itzg avec `tty: true`) : texte brut.
 */
export class LogDecoder {
  private pending = Buffer.alloc(0);
  private partial = '';
  private text = new TextDecoder();

  constructor(private multiplexed: boolean) {}

  push(chunk: Uint8Array): ConsoleLine[] {
    let text = '';
    if (this.multiplexed) {
      this.pending = Buffer.concat([this.pending, chunk]);
      while (this.pending.length >= 8) {
        const size = this.pending.readUInt32BE(4);
        if (this.pending.length < 8 + size) break;
        text += this.text.decode(this.pending.subarray(8, 8 + size), { stream: true });
        this.pending = this.pending.subarray(8 + size);
      }
    } else {
      text = this.text.decode(chunk, { stream: true });
    }
    const all = this.partial + text;
    const parts = all.split('\n');
    this.partial = parts.pop() ?? '';
    return parts.map(parseLine).filter((l): l is ConsoleLine => l !== null);
  }

  flush(): ConsoleLine[] {
    const rest = this.partial;
    this.partial = '';
    const line = rest ? parseLine(rest) : null;
    return line ? [line] : [];
  }
}

/** « 2026-11-20T10:07:26.123456789Z [10:07:26] [Server thread/INFO]: Done » */
export function parseLine(raw: string): ConsoleLine | null {
  // Nettoyer AVANT d'analyser : avec un TTY, les lignes finissent par \r, que « . » ne reconnaît pas.
  const clean = raw.replace(ANSI, '');
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) ?(.*)$/s.exec(clean);
  const ts = m ? m[1]! : new Date().toISOString();
  const text = (m ? m[2]! : clean).replace(/^>\s?/, '').trimEnd();
  if (!text) return null;
  return { ts, text };
}

/** Lit tout un flux (non suivi) et renvoie les lignes. */
export async function readAllLines(stream: ReadableStream<Uint8Array>, multiplexed: boolean): Promise<ConsoleLine[]> {
  const decoder = new LogDecoder(multiplexed);
  const lines: ConsoleLine[] = [];
  for await (const chunk of stream) lines.push(...decoder.push(chunk));
  lines.push(...decoder.flush());
  return lines;
}

/** Version réelle annoncée au démarrage (Vanilla, Paper, Fabric…). */
export function detectVersion(lines: ConsoleLine[]): string | null {
  for (const { text } of lines) {
    const m = /Starting minecraft server version (\S+)/i.exec(text);
    if (m) return m[1]!;
  }
  return null;
}
