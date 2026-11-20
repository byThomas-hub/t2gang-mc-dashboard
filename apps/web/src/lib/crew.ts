/** L'équipe du T2GANG : avatars de Thomas et Téo utilisés dans tout le dashboard. */
export interface CrewMember {
  id: 'thomas' | 'teo';
  name: string;
  title: string;
  color: string;
  portrait: string;
  sprite: string;
  face: string;
  /** Phrases quand on clique sur le personnage */
  lines: string[];
}

export const CREW: CrewMember[] = [
  {
    id: 'thomas',
    name: 'Thomas',
    title: 'Admin',
    color: '#b3363a',
    portrait: '/avatars/thomas-portrait.png',
    sprite: '/avatars/thomas-sprite.png',
    face: '/avatars/thomas-face.png',
    lines: ['On lance une partie ?', 'Le serveur tient le choc.', 'Qui a encore creusé sous le spawn ?', 'Hardcore, pas de deuxième chance.'],
  },
  {
    id: 'teo',
    name: 'Téo',
    title: 'Modo',
    color: '#d9c39a',
    portrait: '/avatars/teo-portrait.png',
    sprite: '/avatars/teo-sprite.png',
    face: '/avatars/teo-face.png',
    lines: ['J’arrive, je finis ma ferme.', 'Quelqu’un a vu mes diamants ?', 'Restart dans 10 s, sauvegardez !', 'Le Nether, c’est par où ?'],
  },
];

const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

/** Retrouve le membre de l'équipe correspondant à un nom d'utilisateur du dashboard. */
export function crewFor(username: string | undefined | null): CrewMember | undefined {
  if (!username) return undefined;
  const n = normalize(username);
  return CREW.find((c) => n === c.id || n.startsWith(c.id));
}
