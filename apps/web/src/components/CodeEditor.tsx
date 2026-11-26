import { useEffect, useRef } from 'react';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { basicSetup } from 'codemirror';
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { json } from '@codemirror/lang-json';
import { yaml } from '@codemirror/lang-yaml';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import { tags as t } from '@lezer/highlight';

function languageFor(path: string): Extension[] {
  const ext = path.toLowerCase().split('.').pop() ?? '';
  if (ext === 'json' || ext === 'mcmeta' || ext === 'json5') return [json()];
  if (ext === 'yml' || ext === 'yaml') return [yaml()];
  if (ext === 'toml') return [StreamLanguage.define(toml)];
  if (ext === 'properties' || ext === 'cfg' || ext === 'conf' || ext === 'ini' || ext === 'lang' || ext === 'env') {
    return [StreamLanguage.define(properties)];
  }
  return [];
}

const theme = EditorView.theme(
  {
    '&': { height: '100%', backgroundColor: '#090b0e', color: '#d7dbe2', fontSize: '13px' },
    '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.6' },
    '.cm-gutters': { backgroundColor: '#0e1014', color: '#5b6372', border: 'none' },
    '.cm-activeLine': { backgroundColor: 'rgba(255,120,73,0.06)' },
    '.cm-activeLineGutter': { backgroundColor: 'rgba(255,120,73,0.1)', color: '#ff9467' },
    '&.cm-focused .cm-cursor': { borderLeftColor: '#ff7849' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'rgba(255,120,73,0.25) !important' },
    '.cm-searchMatch': { backgroundColor: 'rgba(245,181,68,0.3)' },
    '.cm-panels': { backgroundColor: '#15181e', color: '#e8eaee' },
    '.cm-tooltip': { backgroundColor: '#1a1e25', border: '1px solid #2a303a' },
  },
  { dark: true },
);

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.propertyName, t.definition(t.propertyName)], color: '#ff9467' },
  { tag: [t.string, t.special(t.string)], color: '#a5d6a7' },
  { tag: [t.number, t.bool, t.null, t.atom], color: '#8fd7ff' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: '#6b7380', fontStyle: 'italic' },
  { tag: [t.heading, t.typeName, t.labelName], color: '#f5c46a', fontWeight: '600' },
  { tag: [t.punctuation, t.separator, t.bracket], color: '#949cab' },
  { tag: t.invalid, color: '#ff7b80' },
]);

/** Éditeur CodeMirror. `onSave` est appelé avec Ctrl/Cmd+S. */
export default function CodeEditor({
  path,
  value,
  onChange,
  onSave,
}: {
  path: string;
  value: string;
  onChange: (v: string) => void;
  onSave: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const callbacks = useRef({ onChange, onSave });
  callbacks.current = { onChange, onSave };

  useEffect(() => {
    if (!host.current) return;
    const v = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          theme,
          syntaxHighlighting(highlight),
          ...languageFor(path),
          EditorView.lineWrapping,
          keymap.of([{ key: 'Mod-s', preventDefault: true, run: () => (callbacks.current.onSave(), true) }]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) callbacks.current.onChange(u.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = v;
    return () => v.destroy();
    // On recrée l'éditeur seulement quand on change de fichier.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  // Rechargement depuis le disque : on remplace le contenu sans recréer l'éditeur
  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== value) {
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } });
    }
  }, [value]);

  return <div className="code-editor" ref={host} />;
}
