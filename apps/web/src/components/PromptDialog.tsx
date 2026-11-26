import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';

interface Props {
  open: boolean;
  title: string;
  label: string;
  initial?: string;
  confirmLabel: string;
  help?: ReactNode;
  children?: ReactNode;
  onConfirm: (value: string) => void;
  onCancel: () => void;
}

/** Petite boîte de saisie (nouveau fichier, renommer, déplacer…). */
export function PromptDialog({ open, title, label, initial = '', confirmLabel, help, children, onConfirm, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(initial);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open) {
      setValue(initial);
      if (!d.open) d.showModal();
      setTimeout(() => {
        const el = input.current;
        if (!el) return;
        el.focus();
        // sélectionne le nom sans l'extension, comme dans un explorateur de fichiers
        const dot = initial.lastIndexOf('.');
        el.setSelectionRange(initial.lastIndexOf('/') + 1, dot > initial.lastIndexOf('/') ? dot : initial.length);
      }, 20);
    } else if (d.open) d.close();
  }, [open, initial]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (value.trim()) onConfirm(value.trim());
  };

  return (
    <dialog ref={ref} className="dialog" onCancel={(e) => (e.preventDefault(), onCancel())}>
      <form onSubmit={submit}>
        <div className="dialog-head">
          <h2>{title}</h2>
        </div>
        <div className="dialog-body form compact" style={{ marginTop: '1rem' }}>
          <label>
            {label}
            <input ref={input} value={value} onChange={(e) => setValue(e.target.value)} spellCheck={false} autoComplete="off" />
          </label>
          {children}
          {help && <p className="muted small">{help}</p>}
        </div>
        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Annuler
          </button>
          <button className="btn btn-primary" disabled={!value.trim()}>
            {confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}
