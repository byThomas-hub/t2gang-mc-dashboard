/**
 * Lecture/écriture du format Java .properties (server.properties), en conservant
 * l'ordre, les commentaires et les lignes qu'on ne touche pas.
 */

type Line = { kind: 'raw'; text: string } | { kind: 'entry'; key: string; value: string; text: string };

function unescape(s: string): string {
  return s.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_m, c: string) => {
    if (c.length === 5) return String.fromCharCode(parseInt(c.slice(1), 16));
    return ({ t: '\t', n: '\n', r: '\r', f: '\f' } as Record<string, string>)[c] ?? c;
  });
}

/** Échappe une valeur. Non-ASCII → \uXXXX : lisible par toutes les versions de Minecraft. */
export function escapeValue(s: string, isKey = false): string {
  let out = '';
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (ch === ':' || ch === '=' || (isKey && ch === ' ')) out += '\\' + ch;
    else if (code > 0x7e || code < 0x20) {
      // un caractère hors BMP (emoji…) donne deux \uXXXX (paire UTF-16)
      for (const unit of ch.split('')) out += '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0');
    } else out += ch;
  }
  return out;
}

export class PropertiesFile {
  private lines: Line[] = [];

  constructor(text: string) {
    const physical = text.replace(/\r\n?/g, '\n').split('\n');
    if (physical[physical.length - 1] === '') physical.pop();
    for (let i = 0; i < physical.length; i++) {
      let text = physical[i]!;
      const trimmed = text.trimStart();
      if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith('!')) {
        this.lines.push({ kind: 'raw', text });
        continue;
      }
      // continuation de ligne (« \ » final non échappé)
      let logical = trimmed;
      while (/(^|[^\\])(\\\\)*\\$/.test(logical) && i + 1 < physical.length) {
        i++;
        logical = logical.slice(0, -1) + physical[i]!.trimStart();
        text += '\n' + physical[i];
      }
      const m = /^((?:\\.|[^=:\s\\])*)\s*[=:\s]?\s*(.*)$/s.exec(logical);
      const key = unescape(m?.[1] ?? logical);
      const value = unescape(m?.[2] ?? '');
      this.lines.push({ kind: 'entry', key, value, text });
    }
  }

  get(key: string): string | undefined {
    for (let i = this.lines.length - 1; i >= 0; i--) {
      const l = this.lines[i]!;
      if (l.kind === 'entry' && l.key === key) return l.value;
    }
    return undefined;
  }

  entries(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const l of this.lines) if (l.kind === 'entry') out[l.key] = l.value;
    return out;
  }

  set(key: string, value: string) {
    const text = `${escapeValue(key, true)}=${escapeValue(value)}`;
    const existing = this.lines.findIndex((l) => l.kind === 'entry' && l.key === key);
    if (existing >= 0) this.lines[existing] = { kind: 'entry', key, value, text };
    else this.lines.push({ kind: 'entry', key, value, text });
  }

  toString(): string {
    return this.lines.map((l) => l.text).join('\n') + '\n';
  }
}
