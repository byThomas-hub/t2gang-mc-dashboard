import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { CrashAnalysis } from '@mcd/shared';
import type { DockerClient } from './docker.js';
import type { FileService } from './files.js';
import { readAllLines } from './logs.js';

interface Rule {
  id: string;
  test: RegExp;
  title: string;
  explanation: string;
  fix: string;
}

/**
 * Causes connues, de la plus précise à la plus générale. Le texte vient des logs
 * ou d'un crash-report ; on garde la ligne qui a déclenché la règle comme preuve.
 */
const RULES: Rule[] = [
  {
    id: 'eula',
    test: /You need to agree to the EULA/i,
    title: 'EULA non acceptée',
    explanation: 'Minecraft refuse de démarrer tant que la licence (EULA) n’est pas acceptée.',
    fix: 'Mets EULA=TRUE dans la configuration du serveur (c’est le cas par défaut avec le dashboard).',
  },
  {
    id: 'java-version',
    test: /UnsupportedClassVersionError|compiled by a more recent version of the Java Runtime|requires Java \d+|Java \d+ or newer is required/i,
    title: 'Mauvaise version de Java',
    explanation: 'Le serveur, un mod ou un plugin a besoin d’une version de Java plus récente (ou plus ancienne) que celle installée.',
    fix: 'Change Java dans Paramètres › Hébergement (Java 21 pour Minecraft 1.20.5–1.21, Java 25 pour 26.x, Java 8 pour 1.12 et avant).',
  },
  {
    id: 'out-of-memory',
    test: /OutOfMemoryError|Java heap space|GC overhead limit exceeded|Cannot reserve enough space for object heap/i,
    title: 'Mémoire insuffisante',
    explanation: 'Java a manqué de mémoire. Fréquent avec des mods, une grande carte ou beaucoup de joueurs.',
    fix: 'Augmente la mémoire dans Paramètres › Hébergement (4 Go minimum pour un modpack), ou retire des mods lourds.',
  },
  {
    id: 'port-in-use',
    test: /FAILED TO BIND TO PORT|Address already in use|BindException/i,
    title: 'Port déjà utilisé',
    explanation: 'Un autre programme (ou un autre serveur) utilise déjà le port du serveur.',
    fix: 'Arrête l’autre serveur, ou change le port de celui-ci dans Accès.',
  },
  {
    id: 'disk-full',
    test: /No space left on device|disk quota exceeded/i,
    title: 'Disque plein',
    explanation: 'Plus de place sur le disque : le serveur ne peut plus sauvegarder le monde.',
    fix: 'Libère de la place (vieux logs, sauvegardes, corbeille) : regarde Ressources du VPS.',
  },
  {
    id: 'world-format',
    test: /Overworld settings missing|Missing data pack paper|Failed to load datapacks, can't proceed/i,
    title: 'Monde converti par un autre type de serveur',
    explanation: 'Le monde a été ouvert par Paper/Purpur (ou un datapack a changé) et ce type de serveur ne sait plus le relire.',
    fix: 'Restaure depuis Sauvegardes la sauvegarde « Avant : … » prise avant le changement de type, ou repasse sur le type d’avant. Si c’est un datapack, retire-le du dossier world/datapacks.',
  },
  {
    id: 'mod-dependency',
    test: /Missing or unsupported mandatory dependencies|requires (?:any version|version [^ ]+) of [\w-]+|ModResolutionException|Mod [\w-]+ requires|missing dependency|Unmet dependency listing/i,
    title: 'Dépendance de mod manquante',
    explanation: 'Un mod a besoin d’un autre mod (ou d’une autre version) qui n’est pas installé.',
    fix: 'Installe la dépendance indiquée depuis le Marketplace (il ajoute les dépendances tout seul), ou retire le mod en cause.',
  },
  {
    id: 'mod-duplicate',
    test: /Duplicate mod|Found duplicate mods|Incompatible mods found|Incompatible mod set|is incompatible with/i,
    title: 'Mods en double ou incompatibles',
    explanation: 'Deux versions du même mod, ou deux mods qui ne peuvent pas tourner ensemble.',
    fix: 'Dans Marketplace › Installés, retire le doublon ou l’un des deux mods incompatibles.',
  },
  {
    id: 'wrong-loader',
    test: /is a Fabric mod|requires Forge|NeoForge mod|not a valid mod file|Mod file .* is not a valid|Attempted to load class .* for invalid dist/i,
    title: 'Mod pour un autre chargeur',
    explanation: 'Un mod est fait pour un autre chargeur (Fabric / Forge / NeoForge) ou uniquement pour le jeu (côté client).',
    fix: 'Retire-le et prends la version faite pour ce serveur (le Marketplace ne propose que les versions compatibles).',
  },
  {
    id: 'world-corrupt',
    test: /Corrupted|Failed to (?:read|load) level\.dat|Couldn't load chunk|Region file .* is truncated|Chunk file at .* is in the wrong location|Exception reading .*level\.dat/i,
    title: 'Monde abîmé',
    explanation: 'Un fichier du monde est corrompu (coupure pendant une sauvegarde, disque plein…).',
    fix: 'Restaure le monde depuis la dernière sauvegarde qui fonctionnait (Sauvegardes › Restaurer › world).',
  },
  {
    id: 'watchdog',
    test: /A single server tick took [\d.]+ seconds|Considering it to be crashed, server will forcibly shutdown|The server has stopped responding/i,
    title: 'Serveur bloqué (watchdog)',
    explanation: 'Un tick a duré plus de 60 s : le serveur s’est arrêté de lui-même. Souvent un mod/plugin bloqué ou une énorme machine redstone.',
    fix: 'Regarde dans le rapport quel mod/plugin apparaît dans la pile d’appels ; pour une carte trop chargée, essaie de prégénérer (Chunky).',
  },
  {
    id: 'plugin-error',
    test: /Could not load '?plugins\/[^']+'?|Error occurred while enabling [\w-]+|Plugin [\w-]+ v[\d.]+ generated an exception/i,
    title: 'Plugin en erreur',
    explanation: 'Un plugin n’a pas pu se charger ou a planté.',
    fix: 'Mets-le à jour ou désactive-le dans Marketplace › Installés, puis redémarre.',
  },
  {
    id: 'tick-exception',
    test: /Exception in server tick loop|Encountered an unexpected exception|Ticking (?:entity|block entity|player|world)/i,
    title: 'Erreur pendant le jeu',
    explanation: 'Le serveur a rencontré une erreur pendant qu’il tournait (entité, bloc ou mod défectueux).',
    fix: 'Lis la ligne « Caused by » ci-dessous : elle nomme souvent le mod ou le bloc en cause. Mets-le à jour ou retire-le.',
  },
];

const KILLED: Rule = {
  id: 'killed',
  test: /^$/,
  title: 'Arrêté par le système (mémoire de la machine)',
  explanation: 'Le conteneur a été tué brutalement (code 137) : la machine n’avait plus assez de RAM, ou quelqu’un l’a forcé à s’arrêter.',
  fix: 'Baisse la mémoire allouée au serveur ou passe sur un VPS avec plus de RAM (regarde Ressources du VPS).',
};

/** Cherche la cause la plus probable dans un texte (logs ou crash-report). */
export function diagnose(text: string, exitCode: number | null = null): Omit<CrashAnalysis, 'id' | 't' | 'source'> {
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/\x1b\[[0-9;]*m/g, '');
  const lines = clean.split(/\r?\n/);
  for (const r of RULES) {
    const idx = lines.findIndex((l) => r.test.test(l));
    if (idx >= 0) return { cause: r.id, title: r.title, explanation: r.explanation, fix: r.fix, evidence: evidenceAround(lines, idx), causedBy: causedBy(lines) };
  }
  if (exitCode === 137) return { cause: KILLED.id, title: KILLED.title, explanation: KILLED.explanation, fix: KILLED.fix, evidence: null, causedBy: null };
  const desc = lines.find((l) => /^Description: /.test(l));
  return {
    cause: 'unknown',
    title: desc ? desc.replace(/^Description: /, '') : 'Cause non reconnue',
    explanation: 'Aucune cause connue trouvée automatiquement.',
    fix: 'Regarde la fin des logs ci-dessous, ou partage-les (Logs › Partager) pour demander de l’aide.',
    evidence: lines.filter((l) => /ERROR|Exception|FATAL/i.test(l)).slice(-6).join('\n').slice(0, 1500) || null,
    causedBy: causedBy(lines),
  };
}

function evidenceAround(lines: string[], idx: number) {
  return lines
    .slice(Math.max(0, idx - 1), idx + 3)
    .join('\n')
    .slice(0, 1500);
}

/** Dernière ligne « Caused by » (la cause la plus profonde d'une exception Java). */
function causedBy(lines: string[]): string | null {
  const c = lines.filter((l) => /^\s*Caused by: /.test(l)).pop();
  return c ? c.trim().slice(0, 400) : null;
}

/**
 * Rassemble ce qu'il faut pour diagnostiquer : le crash-report le plus récent
 * (s'il date de cet arrêt) et la fin des logs du conteneur.
 */
export async function collectCrashText(serverId: string, files: FileService, docker: DockerClient, since: number): Promise<{ text: string; source: string; exitCode: number | null }> {
  let report = '';
  let source = 'logs';
  try {
    const { abs } = await files.jail(serverId).resolve('crash-reports');
    const names = (await readdir(abs)).filter((n) => n.endsWith('.txt'));
    let newest: { name: string; mtime: number } | null = null;
    for (const n of names) {
      const s = await stat(join(abs, n));
      if (!newest || s.mtimeMs > newest.mtime) newest = { name: n, mtime: s.mtimeMs };
    }
    if (newest && newest.mtime >= since) {
      report = (await readFile(join(abs, newest.name), 'utf8')).slice(0, 200_000);
      source = `crash-reports/${newest.name}`;
    }
  } catch {
    // pas de dossier crash-reports : normal tant que rien n'a planté
  }
  let logs = '';
  let exitCode: number | null = null;
  const found = await docker.findServer(serverId).catch(() => null);
  if (found) {
    const d = await docker.inspect(found.containerId).catch(() => null);
    exitCode = d?.exitCode ?? null;
    // Seulement les logs depuis `since` : Docker garde ceux de tous les démarrages précédents
    const stream = await docker.logs(found.containerId, { follow: false, tail: 400, since: String(Math.floor(since / 1000)) }).catch(() => null);
    if (stream) logs = (await readAllLines(stream, !d?.tty)).map((l) => l.text).join('\n');
  }
  return { text: `${report}\n${logs}`, source: report ? `${source} + logs` : source, exitCode };
}
