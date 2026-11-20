import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { ServerStatus, ServersResponse, ServerSummary } from '@mcd/shared';
import { api, ApiRequestError } from './api';

/**
 * Serveur sélectionné + son statut, rafraîchi en continu.
 * Multi-serveurs : la liste vient de Docker (labels mcd.*), le choix est mémorisé.
 */
interface ServerState {
  servers: ServerSummary[];
  dockerAvailable: boolean;
  listLoading: boolean;
  listError: string | null;
  serverId: string | null;
  select: (id: string) => void;
  status: ServerStatus | null;
  statusError: string | null;
  refreshStatus: () => Promise<void>;
  reloadList: () => Promise<void>;
}

const Ctx = createContext<ServerState | null>(null);
const STORAGE_KEY = 'mcd.server';
const POLL_MS = 4000;

function readStored() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function ServerProvider({ children }: { children: ReactNode }) {
  const [servers, setServers] = useState<ServerSummary[]>([]);
  const [dockerAvailable, setDockerAvailable] = useState(true);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [serverId, setServerId] = useState<string | null>(readStored());
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const current = useRef(serverId);
  current.current = serverId;

  const reloadList = useCallback(async () => {
    setListLoading(true);
    try {
      const res = await api<ServersResponse>('/api/servers');
      setServers(res.servers);
      setDockerAvailable(res.dockerAvailable);
      setListError(null);
      setServerId((id) => (id && res.servers.some((s) => s.id === id) ? id : (res.servers[0]?.id ?? null)));
    } catch (err) {
      setListError(err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');
    } finally {
      setListLoading(false);
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    const id = current.current;
    if (!id) return;
    try {
      const s = await api<ServerStatus>(`/api/servers/${encodeURIComponent(id)}/status`);
      if (current.current === id) {
        setStatus(s);
        setStatusError(null);
      }
    } catch (err) {
      if (current.current === id) setStatusError(err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');
    }
  }, []);

  useEffect(() => {
    reloadList();
  }, [reloadList]);

  useEffect(() => {
    setStatus(null);
    if (!serverId) return;
    refreshStatus();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') refreshStatus();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [serverId, refreshStatus]);

  const select = useCallback((id: string) => {
    setServerId(id);
    try {
      localStorage.setItem(STORAGE_KEY, id);
    } catch {
      /* navigation privée : pas grave */
    }
  }, []);

  return (
    <Ctx.Provider
      value={{ servers, dockerAvailable, listLoading, listError, serverId, select, status, statusError, refreshStatus, reloadList }}
    >
      {children}
    </Ctx.Provider>
  );
}

export function useServer() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useServer hors de ServerProvider');
  return ctx;
}
