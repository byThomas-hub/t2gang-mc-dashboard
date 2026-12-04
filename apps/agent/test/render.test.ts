import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { specEnvironment, validateServerSpec, type ServerSpec } from '@mcd/shared';
import { renderCompose } from '../src/render.js';

const base: ServerSpec = {
  id: 'main',
  name: 'Serveur principal',
  type: 'VANILLA',
  version: '26.3',
  loaderVersion: null,
  arclightType: null,
  javaTag: 'latest',
  memory: '2G',
  aikarFlags: false,
  jvmXXOpts: [],
  modpack: null,
  port: 25565,
  extraPorts: [],
};

describe('validation de la configuration (agent et dashboard)', () => {
  it('accepte une configuration correcte', () => {
    expect(validateServerSpec(base).ok).toBe(true);
  });

  it('refuse tout ce qui pourrait injecter du YAML, de l’env ou une commande', () => {
    const bad: Partial<Record<keyof ServerSpec, unknown>>[] = [
      { version: '26.3\n    privileged: true' },
      { version: 'LATEST' },
      { name: 'x"\nprivileged: true' },
      { memory: '64G' },
      { memory: '2G; rm -rf /' },
      { javaTag: 'latest@sha256:evil' },
      { type: 'CUSTOM' },
      { jvmXXOpts: ['-javaagent:/tmp/x.jar'] },
      { jvmXXOpts: ['-XX:OnOutOfMemoryError=sh -c evil'] },
      { port: 22 },
      { extraPorts: [{ port: 2375, protocol: 'tcp', label: 'docker' }, { port: 2375, protocol: 'tcp', label: 'x' }] },
      { modpack: { platform: 'modrinth', project: '../../etc', version: null } },
      { modpack: { platform: 'curseforge', slug: 'ok', fileId: -1 } },
      { id: 'Main_1' },
    ];
    for (const b of bad) expect(validateServerSpec({ ...base, ...b }).ok, JSON.stringify(b)).toBe(false);
  });
});

describe('génération du fichier Compose', () => {
  it('JSON valide = YAML valide, avec volume, labels, ports et secret RCON', () => {
    const out = renderCompose([{ ...base, extraPorts: [{ port: 24454, protocol: 'udp', label: 'Simple Voice Chat' }] }], { curseforgeKey: false });
    const doc = parse(out) as { services: Record<string, Record<string, unknown>> };
    const mc = doc.services['mc-main']!;
    expect(mc.image).toBe('itzg/minecraft-server:latest');
    expect(mc.ports).toEqual(['25565:25565', '24454:24454/udp']);
    expect(mc.volumes).toEqual([{ type: 'volume', source: 'servers', target: '/data', volume: { subpath: 'main' } }]);
    expect((mc.labels as Record<string, string>)['mcd.server-id']).toBe('main');
    expect(mc.secrets).toEqual(['rcon_password']);
    expect((mc.environment as Record<string, string>).VERSION).toBe('26.3');
    expect(doc.services['servers-init']!.command).toEqual(['sh', '-c', 'mkdir -p /srv/servers/main && chown 1000:1000 /srv/servers /srv/servers/main']);
  });

  it('modpacks : variables itzg, clé CurseForge seulement si fournie', () => {
    expect(specEnvironment({ ...base, modpack: { platform: 'modrinth', project: 'cobblemon-fabric', version: 'abcdEF12' } }, { curseforgeKey: false })).toMatchObject({
      TYPE: 'MODRINTH',
      MODRINTH_MODPACK: 'cobblemon-fabric',
      MODRINTH_VERSION: 'abcdEF12',
    });
    const cf = specEnvironment({ ...base, modpack: { platform: 'curseforge', slug: 'all-the-mods-10', fileId: 123 } }, { curseforgeKey: true });
    expect(cf).toMatchObject({ TYPE: 'AUTO_CURSEFORGE', CF_SLUG: 'all-the-mods-10', CF_FILE_ID: '123', CF_API_KEY_FILE: '/run/secrets/curseforge_api_key' });
    const out = parse(renderCompose([{ ...base, modpack: { platform: 'curseforge', slug: 'atm', fileId: null } }], { curseforgeKey: true })) as {
      services: Record<string, { secrets: string[] }>;
    };
    expect(out.services['mc-main']!.secrets).toEqual(['rcon_password', 'curseforge_api_key']);
    const ftb = specEnvironment({ ...base, modpack: { platform: 'ftb', packId: 100, versionId: null } }, { curseforgeKey: false });
    expect(ftb.TYPE).toBe('FTBA');
    expect(ftb.VERSION).toBeUndefined();
  });

  it('chargeurs : la bonne variable pour chaque type', () => {
    expect(specEnvironment({ ...base, type: 'NEOFORGE', loaderVersion: '26.3.0.119' }, { curseforgeKey: false }).NEOFORGE_VERSION).toBe('26.3.0.119');
    expect(specEnvironment({ ...base, type: 'FABRIC', loaderVersion: '0.18.4' }, { curseforgeKey: false }).FABRIC_LOADER_VERSION).toBe('0.18.4');
    expect(specEnvironment({ ...base, type: 'ARCLIGHT', arclightType: 'NEOFORGE' }, { curseforgeKey: false }).ARCLIGHT_TYPE).toBe('NEOFORGE');
  });
});
