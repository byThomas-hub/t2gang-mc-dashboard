/** Commandes serveur Minecraft (vanilla) pour l'autocomplétion de la console. */
export const COMMANDS = [
  'advancement', 'attribute', 'ban', 'ban-ip', 'banlist', 'bossbar', 'clear', 'clone', 'damage', 'data',
  'datapack', 'debug', 'defaultgamemode', 'deop', 'difficulty', 'effect', 'enchant', 'execute', 'experience',
  'fill', 'fillbiome', 'forceload', 'function', 'gamemode', 'gamerule', 'give', 'help', 'item', 'kick', 'kill',
  'list', 'locate', 'loot', 'me', 'msg', 'op', 'pardon', 'pardon-ip', 'particle', 'perf', 'place', 'playsound',
  'random', 'recipe', 'reload', 'ride', 'rotate', 'save-all', 'save-off', 'save-on', 'say', 'schedule',
  'scoreboard', 'seed', 'setblock', 'setidletimeout', 'setworldspawn', 'spawnpoint', 'spectate',
  'spreadplayers', 'stop', 'stopsound', 'summon', 'tag', 'team', 'teammsg', 'teleport', 'tell', 'tellraw',
  'tick', 'time', 'title', 'tp', 'transfer', 'trigger', 'w', 'weather', 'whitelist', 'worldborder', 'xp',
];

/** Arguments fixes connus (2e mot). Pour le reste : pseudos des joueurs en ligne. */
const SUBARGS: Record<string, string[]> = {
  whitelist: ['add', 'remove', 'list', 'on', 'off', 'reload'],
  gamemode: ['survival', 'creative', 'adventure', 'spectator'],
  defaultgamemode: ['survival', 'creative', 'adventure', 'spectator'],
  difficulty: ['peaceful', 'easy', 'normal', 'hard'],
  weather: ['clear', 'rain', 'thunder'],
  time: ['set', 'add', 'query'],
  gamerule: ['keepInventory', 'doDaylightCycle', 'doWeatherCycle', 'doMobSpawning', 'playersSleepingPercentage', 'mobGriefing', 'doInsomnia'],
  'save-all': ['flush'],
  worldborder: ['set', 'add', 'center', 'get', 'damage', 'warning'],
  tick: ['query', 'rate', 'freeze', 'unfreeze', 'step', 'sprint'],
};

const PLAYER_ARGS = new Set(['ban', 'kick', 'op', 'deop', 'msg', 'tell', 'w', 'tp', 'teleport', 'pardon', 'give', 'clear', 'kill', 'spectate', 'effect', 'xp', 'experience', 'gamemode']);

/** Suggestions pour le dernier mot tapé. */
export function suggest(input: string, players: string[]): string[] {
  const text = input.replace(/^\//, '');
  const tokens = text.split(' ');
  const last = (tokens[tokens.length - 1] ?? '').toLowerCase();
  let pool: string[];
  if (tokens.length === 1) pool = COMMANDS;
  else {
    const cmd = tokens[0]!.toLowerCase();
    const sub = tokens.length === 2 ? SUBARGS[cmd] : undefined;
    if (sub) pool = sub;
    else if (PLAYER_ARGS.has(cmd) || (cmd === 'whitelist' && tokens.length === 3) || tokens.length >= 2) pool = players;
    else pool = [];
  }
  return pool.filter((s) => s.toLowerCase().startsWith(last) && s.toLowerCase() !== last).slice(0, 8);
}

/** Remplace le dernier mot par la suggestion choisie. */
export function applySuggestion(input: string, value: string): string {
  const i = input.lastIndexOf(' ');
  return (i === -1 ? (input.startsWith('/') ? '/' : '') : input.slice(0, i + 1)) + value + ' ';
}
