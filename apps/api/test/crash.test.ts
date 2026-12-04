import { describe, expect, it } from 'vitest';
import { diagnose } from '../src/lib/crash.js';

describe('diagnostic des plantages', () => {
  it('reconnaît le plantage de ce matin (monde converti par Paper)', () => {
    const log = `[10:05:00] [ServerMain/WARN]: Missing data pack paper
[10:05:00] [Worker-Main-1/ERROR]: Unable to read or access the world gen settings file!
[10:05:00] [ServerMain/WARN]: Failed to load datapacks, can't proceed with server load.
java.util.concurrent.ExecutionException: java.lang.IllegalStateException: Overworld settings missing
Caused by: java.lang.IllegalStateException: Overworld settings missing`;
    const d = diagnose(log);
    expect(d.cause).toBe('world-format');
    expect(d.fix).toMatch(/Restaure/);
    expect(d.evidence).toContain('Missing data pack paper');
    expect(d.causedBy).toBe('Caused by: java.lang.IllegalStateException: Overworld settings missing');
  });

  it.each([
    ['java.lang.OutOfMemoryError: Java heap space', 'out-of-memory'],
    ['Exception in thread "main" java.lang.UnsupportedClassVersionError: net/minecraft/server/Main has been compiled by a more recent version of the Java Runtime', 'java-version'],
    ['[Server thread/WARN]: **** FAILED TO BIND TO PORT!', 'port-in-use'],
    ['Mod sodium requires version 0.16 or later of fabric-api, which is missing!', 'mod-dependency'],
    ['Description: Exception in server tick loop', 'tick-exception'],
    ["[Server thread/ERROR]: Could not load 'plugins/Broken.jar' in folder 'plugins'", 'plugin-error'],
    ['[Server Watchdog/ERROR]: A single server tick took 60.00 seconds (should be max 0.05)', 'watchdog'],
    ['java.io.IOException: No space left on device', 'disk-full'],
  ])('%s → %s', (line, cause) => {
    expect(diagnose(`[10:00:00] [Server thread/INFO]: Starting\n${line}\n`).cause).toBe(cause);
  });

  it('tué par le système (code 137) sans autre indice', () => {
    expect(diagnose('[10:00:00] [Server thread/INFO]: Done (3.2s)!', 137).cause).toBe('killed');
  });

  it('cause inconnue : on garde les lignes d’erreur comme indice', () => {
    const d = diagnose('[x] [Server thread/ERROR]: Something weird happened\nCaused by: java.lang.RuntimeException: boom');
    expect(d.cause).toBe('unknown');
    expect(d.evidence).toContain('Something weird');
    expect(d.causedBy).toContain('boom');
  });
});
