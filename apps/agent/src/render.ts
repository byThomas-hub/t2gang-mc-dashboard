import { specEnvironment, type ServerSpec } from '@mcd/shared';

/**
 * Génère le fichier Compose des serveurs Minecraft. On écrit du JSON (qui est du
 * YAML valide) : aucune valeur ne peut « casser » la syntaxe, contrairement à un
 * YAML fabriqué à la main.
 */
export function renderCompose(specs: ServerSpec[], opts: { curseforgeKey: boolean }): string {
  const services: Record<string, unknown> = {};

  // Le service d'initialisation crée le dossier de chaque serveur dans le volume
  const dirs = specs.map((s) => `/srv/servers/${s.id}`);
  services['servers-init'] = {
    command: ['sh', '-c', `mkdir -p ${dirs.join(' ')} && chown 1000:1000 /srv/servers ${dirs.join(' ')}`],
  };

  for (const spec of specs) {
    const env = specEnvironment(spec, opts);
    const secrets = ['rcon_password'];
    if (env.CF_API_KEY_FILE) secrets.push('curseforge_api_key');
    const ports = [`${spec.port}:25565`, ...spec.extraPorts.map((p) => `${p.port}:${p.port}/${p.protocol}`)];
    services[`mc-${spec.id}`] = {
      image: `itzg/minecraft-server:${spec.javaTag}`,
      restart: 'unless-stopped',
      tty: true,
      stdin_open: true,
      ports,
      environment: env,
      secrets,
      volumes: [{ type: 'volume', source: 'servers', target: '/data', volume: { subpath: spec.id } }],
      labels: {
        'mcd.managed': 'true',
        'mcd.server-id': spec.id,
        'mcd.server-name': spec.name,
        'mcd.extra-ports': JSON.stringify(spec.extraPorts),
      },
      depends_on: { 'servers-init': { condition: 'service_completed_successfully' } },
      networks: ['game'],
    };
  }

  const header = [
    '# FICHIER GÉNÉRÉ par mcd-agent à partir de servers.json : ne pas modifier à la main.',
    '# Il est chargé automatiquement grâce à COMPOSE_FILE dans .env.',
    '',
  ].join('\n');
  return header + JSON.stringify({ services }, null, 2) + '\n';
}
