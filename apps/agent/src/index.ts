/**
 * mcd-agent : la SEULE pièce qui a accès au vrai socket Docker.
 *
 * Elle ne fait qu'une chose : (re)créer les conteneurs des serveurs Minecraft
 * à partir d'une configuration typée et validée, via Docker Compose, pour que
 * le fichier Compose reste la source de vérité (un `docker compose up` manuel
 * ne défait jamais un changement de version).
 *
 * - joignable seulement sur un réseau Docker interne, avec un jeton secret ;
 * - n'accepte jamais de texte libre (env, YAML, commande) ;
 * - ne touche qu'aux services `mc-<id>` (toujours avec --no-deps) ;
 * - aucune dépendance npm.
 */
import { spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { SERVER_SPEC_ID_RE, validateServerSpec, type ServerSpec } from '@mcd/shared';
import { renderCompose } from './render.js';

const PROJECT = process.env.HOST_PROJECT_DIR ?? '';
const GENERATED = join(PROJECT, 'deploy', 'generated');
const SPECS_FILE = join(GENERATED, 'servers.json');
const COMPOSE_FILE = join(GENERATED, 'servers.yml');
const CF_KEY_FILE = join(PROJECT, 'secrets', 'curseforge_api_key.txt');
const PORT = Number(process.env.PORT ?? 8080);
const MAX_SERVERS = 10;

function token(): string {
  const file = process.env.AGENT_TOKEN_FILE;
  const t = file ? readFileSync(file, 'utf8').trim() : '';
  if (t.length < 32) throw new Error('Jeton de l’agent absent ou trop court (AGENT_TOKEN_FILE).');
  return t;
}
const TOKEN = token();

const log = (msg: string, extra: Record<string, unknown> = {}) =>
  process.stdout.write(JSON.stringify({ time: new Date().toISOString(), msg, ...extra }) + '\n');

// ── Fichiers ────────────────────────────────────────────────────────────
async function readSpecs(): Promise<ServerSpec[]> {
  const raw = JSON.parse(await readFile(SPECS_FILE, 'utf8')) as unknown[];
  const out: ServerSpec[] = [];
  for (const r of raw) {
    const v = validateServerSpec(r);
    if (!v.ok) throw new Error(`servers.json invalide : ${v.error}`);
    out.push(v.spec);
  }
  return out;
}

function curseforgeKey(): boolean {
  try {
    return statSync(CF_KEY_FILE).size > 10;
  } catch {
    return false;
  }
}

/** Écriture atomique (fichier temporaire + renommage). */
async function atomicWrite(file: string, content: string) {
  const tmp = `${file}.tmp-${process.pid}`;
  await writeFile(tmp, content, { mode: 0o644 });
  await rename(tmp, file);
}

async function saveSpecs(specs: ServerSpec[]) {
  await mkdir(GENERATED, { recursive: true });
  await atomicWrite(COMPOSE_FILE, renderCompose(specs, { curseforgeKey: curseforgeKey() }));
  await atomicWrite(SPECS_FILE, JSON.stringify(specs, null, 2) + '\n');
}

// ── Docker Compose (sans shell, arguments fixes) ────────────────────────
function compose(args: string[]): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    // cwd = projet : COMPOSE_FILE (dans .env) est résolu à partir du dossier courant
    const child = spawn('docker', ['compose', '--project-directory', PROJECT, ...args], { cwd: PROJECT, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const add = (d: Buffer) => {
      output = (output + d.toString()).slice(-6000);
    };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const timer = setTimeout(() => child.kill('SIGTERM'), 15 * 60_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, output });
    });
    child.on('error', (e) => resolve({ code: 1, output: e.message }));
  });
}

let busy = false;

async function apply(spec: ServerSpec) {
  // Toujours le dossier du serveur d'abord, puis seulement ce service (jamais les autres)
  const init = await compose(['run', '--rm', '--no-deps', 'servers-init']);
  if (init.code !== 0) return { ok: false, log: init.output };
  const up = await compose(['up', '-d', '--no-deps', '--remove-orphans=false', `mc-${spec.id}`]);
  return { ok: up.code === 0, log: up.output };
}

// ── HTTP ────────────────────────────────────────────────────────────────
function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > 64 * 1024) throw new Error('Requête trop grosse.');
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

function authorized(req: IncomingMessage): boolean {
  const h = req.headers['x-agent-token'];
  if (typeof h !== 'string') return false;
  const a = Buffer.from(h);
  const b = Buffer.from(TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://agent');
    if (url.pathname === '/health') return send(res, 200, { ok: true });
    if (!authorized(req)) return send(res, 401, { error: 'Jeton invalide.' });

    if (req.method === 'GET' && url.pathname === '/servers') {
      return send(res, 200, { servers: await readSpecs(), curseforgeKey: curseforgeKey() });
    }

    const m = /^\/servers\/([a-z0-9-]+)$/.exec(url.pathname);
    if (m && (req.method === 'PUT' || req.method === 'POST')) {
      const id = m[1]!;
      if (!SERVER_SPEC_ID_RE.test(id)) return send(res, 400, { error: 'Identifiant invalide.' });
      if (busy) return send(res, 409, { error: 'Une autre opération est en cours.' });
      const v = validateServerSpec({ ...((await readBody(req)) as object), id });
      if (!v.ok) return send(res, 400, { error: v.error });
      busy = true;
      try {
        const specs = await readSpecs();
        const i = specs.findIndex((s) => s.id === id);
        if (req.method === 'PUT' && i < 0) return send(res, 404, { error: 'Serveur inconnu.' });
        if (req.method === 'POST' && i >= 0) return send(res, 409, { error: 'Ce serveur existe déjà.' });
        if (req.method === 'POST' && specs.length >= MAX_SERVERS) return send(res, 409, { error: `${MAX_SERVERS} serveurs au maximum.` });
        // Ports uniques entre serveurs
        const others = specs.filter((s) => s.id !== id);
        const taken = new Set(others.flatMap((s) => [`${s.port}/tcp`, ...s.extraPorts.map((p) => `${p.port}/${p.protocol}`)]));
        const wanted = [`${v.spec.port}/tcp`, ...v.spec.extraPorts.map((p) => `${p.port}/${p.protocol}`)];
        const clash = wanted.find((p) => taken.has(p));
        if (clash) return send(res, 409, { error: `Le port ${clash} est déjà utilisé par un autre serveur.` });

        const next = i >= 0 ? specs.map((s) => (s.id === id ? v.spec : s)) : [...specs, v.spec];
        const before = JSON.stringify(specs);
        await saveSpecs(next);
        log('configuration appliquée', { id, type: v.spec.type, version: v.spec.version, modpack: v.spec.modpack?.platform ?? null });
        const result = await apply(v.spec);
        if (!result.ok) {
          // Échec : on remet l'ancienne configuration en place
          await saveSpecs(JSON.parse(before) as ServerSpec[]);
          await apply(specs[i] ?? v.spec).catch(() => undefined);
          log('échec, configuration précédente restaurée', { id });
          return send(res, 500, { error: 'Docker Compose a échoué, l’ancienne configuration est remise.', log: result.log });
        }
        return send(res, 200, { ok: true, spec: v.spec, log: result.log });
      } finally {
        busy = false;
      }
    }
    // Suppression : le conteneur est arrêté puis retiré ; les fichiers restent (le dashboard les archive)
    if (m && req.method === 'DELETE') {
      const id = m[1]!;
      if (!SERVER_SPEC_ID_RE.test(id)) return send(res, 400, { error: 'Identifiant invalide.' });
      if (busy) return send(res, 409, { error: 'Une autre opération est en cours.' });
      busy = true;
      try {
        const specs = await readSpecs();
        if (!specs.some((s) => s.id === id)) return send(res, 404, { error: 'Serveur inconnu.' });
        if (specs.length <= 1) return send(res, 409, { error: 'Impossible de supprimer le dernier serveur.' });
        const rm = await compose(['rm', '--stop', '--force', `mc-${id}`]);
        if (rm.code !== 0) return send(res, 500, { error: 'Docker Compose n’a pas pu retirer le serveur.', log: rm.output });
        await saveSpecs(specs.filter((s) => s.id !== id));
        log('serveur supprimé', { id });
        return send(res, 200, { ok: true });
      } finally {
        busy = false;
      }
    }
    return send(res, 404, { error: 'Inconnu.' });
  } catch (err) {
    log('erreur', { err: (err as Error).message });
    return send(res, 500, { error: (err as Error).message });
  }
});

server.listen(PORT, '0.0.0.0', () => log('mcd-agent prêt', { port: PORT, project: PROJECT }));
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => server.close(() => process.exit(0)));
