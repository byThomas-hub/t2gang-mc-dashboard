import { readFileSync } from 'node:fs';
import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default('0.0.0.0'),
  DATA_DIR: z.string().default('/var/lib/mcd'),
  WEB_DIST: z.string().optional(),
  PUBLIC_ORIGIN: z.url(),
  /** IP(s) ou CIDR du reverse proxy autorisé à fournir X-Forwarded-For. */
  TRUST_PROXY: z.string().optional(),
  COOKIE_SECURE: z.enum(['true', 'false']).default('true'),
  DOCKER_HOST: z.url().optional(),
  RCON_PASSWORD_FILE: z.string().optional(),
  PUBLIC_GAME_HOST: z.string().default('localhost'),
  SERVERS_DIR: z.string().default('/srv/servers'),
  RESTIC_REPOSITORY: z.string().optional(),
  RESTIC_PASSWORD_FILE: z.string().optional(),
  EXTERNAL_RESTIC_REPOSITORY: z.string().optional(),
  AGENT_URL: z.url().optional(),
  AGENT_TOKEN_FILE: z.string().optional(),
  CURSEFORGE_API_KEY_FILE: z.string().optional(),
  UPLOAD_MAX_MB: z.coerce.number().int().min(1).max(10240).default(512),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type Config = {
  env: 'development' | 'production' | 'test';
  port: number;
  host: string;
  dataDir: string;
  webDist?: string;
  publicOrigin: string;
  trustProxy: string[] | false;
  cookieSecure: boolean;
  dockerHost?: string;
  rconPasswordFile?: string;
  publicGameHost: string;
  serversDir: string;
  uploadMaxBytes: number;
  restic: { repository: string; passwordFile: string } | null;
  externalRepository: string | null;
  agent: { url: string; tokenFile: string } | null;
  curseforgeKeyFile?: string;
  logLevel: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')} : ${i.message}`).join('\n');
    throw new Error(`Configuration invalide :\n${issues}`);
  }
  const e = parsed.data;
  const cookieSecure = e.COOKIE_SECURE === 'true';
  if (!cookieSecure && e.NODE_ENV === 'production') {
    throw new Error('COOKIE_SECURE=false est interdit en production.');
  }
  return {
    env: e.NODE_ENV,
    port: e.PORT,
    host: e.HOST,
    dataDir: e.DATA_DIR,
    webDist: e.WEB_DIST,
    publicOrigin: new URL(e.PUBLIC_ORIGIN).origin,
    trustProxy: e.TRUST_PROXY ? e.TRUST_PROXY.split(',').map((s) => s.trim()).filter(Boolean) : false,
    cookieSecure,
    dockerHost: e.DOCKER_HOST,
    rconPasswordFile: e.RCON_PASSWORD_FILE,
    publicGameHost: e.PUBLIC_GAME_HOST,
    serversDir: e.SERVERS_DIR,
    uploadMaxBytes: e.UPLOAD_MAX_MB * 1024 * 1024,
    restic: e.RESTIC_REPOSITORY && e.RESTIC_PASSWORD_FILE ? { repository: e.RESTIC_REPOSITORY, passwordFile: e.RESTIC_PASSWORD_FILE } : null,
    externalRepository: e.EXTERNAL_RESTIC_REPOSITORY || null,
    agent: e.AGENT_URL && e.AGENT_TOKEN_FILE ? { url: e.AGENT_URL, tokenFile: e.AGENT_TOKEN_FILE } : null,
    curseforgeKeyFile: e.CURSEFORGE_API_KEY_FILE,
    logLevel: e.LOG_LEVEL,
  };
}

/** Lit un secret Docker (fichier) sans jamais le journaliser. */
export function readSecretFile(path: string | undefined): string | undefined {
  if (!path) return undefined;
  return readFileSync(path, 'utf8').trim();
}
