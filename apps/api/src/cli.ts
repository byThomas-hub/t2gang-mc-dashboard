/**
 * Outil d'administration en ligne de commande (à lancer DANS le conteneur) :
 *   node apps/api/dist/cli.js create-user <nom> <admin|moderator|viewer>
 *   node apps/api/dist/cli.js set-password <nom>
 *   node apps/api/dist/cli.js reset-2fa <nom>      (téléphone perdu)
 *   node apps/api/dist/cli.js list-users
 *
 * Les mots de passe sont saisis de façon masquée, jamais passés en argument
 * (sinon ils finiraient dans l'historique du shell).
 */
import { createInterface } from 'node:readline';
import { isRole } from '@mcd/shared';
import { openDb } from './db.js';
import { audit } from './lib/audit.js';
import { createUser, findUserByName, listUsers, resetTotp, setPassword } from './auth/users.js';

/** Lit plusieurs réponses masquées avec UNE seule interface (sinon la 1re avale toute l'entrée). */
async function askHidden(questions: string[]): Promise<string[]> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
  const internal = rl as unknown as { _writeToOutput: (s: string) => void };
  let muted = false;
  internal._writeToOutput = (s: string) => {
    if (!muted) process.stdout.write(s);
    else if (s.includes('\n') || s.includes('\r')) process.stdout.write('\n');
  };
  const lines = rl[Symbol.asyncIterator]();
  const answers: string[] = [];
  try {
    for (const q of questions) {
      muted = false;
      process.stdout.write(q);
      muted = true;
      const next = await lines.next();
      if (next.done) throw new Error('Saisie interrompue.');
      answers.push(next.value);
      if (!process.stdin.isTTY) process.stdout.write('\n');
    }
  } finally {
    rl.close();
  }
  return answers;
}

async function askNewPassword(): Promise<string> {
  const [a, b] = await askHidden(['Mot de passe (12 caractères min.) : ', 'Confirme le mot de passe : ']);
  if (a !== b) throw new Error('Les deux mots de passe ne correspondent pas.');
  return a!;
}

async function main() {
  const [cmd, name, role] = process.argv.slice(2);
  const db = openDb(process.env.DATA_DIR ?? '/var/lib/mcd');
  const need = () => {
    if (!name) throw new Error("Nom d'utilisateur manquant.");
    const user = findUserByName(db, name);
    if (!user) throw new Error(`Utilisateur « ${name} » introuvable.`);
    return user;
  };

  switch (cmd) {
    case 'create-user': {
      if (!name || !isRole(role)) throw new Error('Usage : create-user <nom> <admin|moderator|viewer>');
      const id = await createUser(db, name, await askNewPassword(), role);
      audit(db, { category: 'users', action: 'user_created', username: name, details: { role, via: 'cli', id } });
      console.log(`✓ Compte « ${name} » créé (${role}).${role === 'admin' ? ' La 2FA sera demandée à la première connexion.' : ''}`);
      break;
    }
    case 'set-password': {
      const user = need();
      await setPassword(db, user.id, await askNewPassword());
      audit(db, { category: 'users', action: 'password_reset', userId: user.id, username: user.username, details: { via: 'cli' } });
      console.log('✓ Mot de passe changé, sessions fermées.');
      break;
    }
    case 'reset-2fa': {
      const user = need();
      resetTotp(db, user.id);
      audit(db, { category: 'users', action: 'totp_reset', userId: user.id, username: user.username, details: { via: 'cli' } });
      console.log('✓ 2FA réinitialisée : elle sera reconfigurée à la prochaine connexion.');
      break;
    }
    case 'list-users': {
      for (const u of listUsers(db)) {
        console.log(`${u.id}\t${u.username}\t${u.role}\t2FA ${u.totp_enabled ? 'oui' : 'non'}`);
      }
      break;
    }
    default:
      console.log('Commandes : create-user <nom> <rôle> | set-password <nom> | reset-2fa <nom> | list-users');
      process.exitCode = cmd ? 1 : 0;
  }
  db.close();
}

main().catch((err: Error) => {
  console.error(`✗ ${err.message}`);
  process.exit(1);
});
