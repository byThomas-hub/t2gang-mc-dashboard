import { getCsrfToken } from './api';

export interface UploadResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  message: string | null;
}

/**
 * Envoi de fichiers avec suivi de progression (fetch ne sait pas suivre l'envoi).
 * Ajoute le jeton CSRF comme toutes les requêtes qui modifient quelque chose.
 */
export function uploadFiles<T>(url: string, files: { field: string; file: File }[], onProgress?: (ratio: number) => void): Promise<UploadResult<T>> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    const form = new FormData();
    for (const f of files) form.append(f.field, f.file, f.file.name);
    xhr.open('POST', url);
    xhr.withCredentials = true;
    const csrf = getCsrfToken();
    if (csrf) xhr.setRequestHeader('x-csrf-token', csrf);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => {
      let data: (T & { message?: string }) | null = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* réponse vide */
      }
      const ok = xhr.status >= 200 && xhr.status < 300;
      resolve({ ok, status: xhr.status, data: ok ? data : null, message: ok ? null : (data?.message ?? `Erreur ${xhr.status}`) });
    };
    xhr.onerror = () => resolve({ ok: false, status: 0, data: null, message: 'Connexion perdue pendant l’envoi.' });
    xhr.send(form);
  });
}
