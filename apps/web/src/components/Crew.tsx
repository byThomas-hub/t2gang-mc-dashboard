import { useEffect, useRef, useState } from 'react';
import { CREW, crewFor, type CrewMember } from '../lib/crew';

/** Tête ronde d'un utilisateur : avatar de l'équipe s'il y en a un, sinon son initiale. */
export function Avatar({ username, size = 32 }: { username: string; size?: number }) {
  const member = crewFor(username);
  if (member) {
    return (
      <img
        className="avatar avatar-img"
        src={member.face}
        alt=""
        width={size}
        height={size}
        style={{ width: size, height: size, boxShadow: `0 0 0 2px ${member.color}` }}
      />
    );
  }
  return (
    <div className="avatar" style={{ width: size, height: size }}>
      {username.slice(0, 1).toUpperCase()}
    </div>
  );
}

export type SpriteMood = 'idle' | 'busy' | 'alert' | 'sleep';

/**
 * Personnage en pied. L'humeur suit l'état du serveur :
 * idle = en ligne, busy = démarrage, alert = compte à rebours, sleep = arrêté.
 * Un clic le fait sauter et dire une phrase.
 */
export function CrewSprite({ member, mood, height = 104, delay = 0 }: { member: CrewMember; mood: SpriteMood; height?: number; delay?: number }) {
  const [line, setLine] = useState<string | null>(null);
  const [jump, setJump] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const poke = () => {
    setJump((j) => j + 1);
    setLine(member.lines[Math.floor(Math.random() * member.lines.length)] ?? null);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setLine(null), 2600);
  };

  return (
    <button
      type="button"
      className={`sprite sprite-${mood}`}
      onClick={poke}
      aria-label={`${member.name} (${member.title})`}
      title={member.name}
      style={{ ['--delay' as string]: `${delay}ms` }}
    >
      {line && (
        <span className="bubble" role="status">
          {line}
        </span>
      )}
      {mood === 'alert' && !line && <span className="sprite-mark">!</span>}
      {mood === 'sleep' && !line && (
        <span className="zzz" aria-hidden>
          <i>z</i>
          <i>z</i>
          <i>Z</i>
        </span>
      )}
      <span key={jump} className={`sprite-body ${jump ? 'sprite-jump' : ''}`}>
        <img src={member.sprite} alt="" style={{ height }} draggable={false} />
      </span>
      <span className="sprite-shadow" />
    </button>
  );
}

/** Les deux personnages côte à côte. */
export function CrewStage({ mood, height }: { mood: SpriteMood; height?: number }) {
  return (
    <div className="crew-stage">
      {CREW.map((m, i) => (
        <CrewSprite key={m.id} member={m} mood={mood} height={height} delay={i * 420} />
      ))}
    </div>
  );
}

/** Carte portrait flottante (page de connexion). */
export function PortraitCard({ member, side, mood }: { member: CrewMember; side: 'left' | 'right'; mood: 'calm' | 'nope' }) {
  return (
    <figure className={`portrait-card portrait-${side} ${mood === 'nope' ? 'portrait-nope' : ''}`} style={{ ['--crew' as string]: member.color }}>
      <div className="portrait-frame">
        <img src={member.portrait} alt={`Avatar de ${member.name}`} draggable={false} />
      </div>
      <figcaption>
        <span className="portrait-name">{member.name}</span>
        <span className="portrait-title">{member.title}</span>
      </figcaption>
    </figure>
  );
}

/** Petit personnage avec une bulle (pages pas encore construites, états vides). */
export function CrewSays({ member, children }: { member?: CrewMember; children: React.ReactNode }) {
  const m = member ?? CREW[0]!;
  return (
    <div className="crew-says">
      <CrewSprite member={m} mood="idle" height={96} />
      <div className="crew-says-bubble">
        <strong>{m.name}</strong>
        <div>{children}</div>
      </div>
    </div>
  );
}

/** Chargement : les deux têtes rebondissent à tour de rôle. */
export function CrewLoader() {
  return (
    <div className="crew-loader" aria-label="Chargement" role="status">
      {CREW.map((m) => (
        <img key={m.id} src={m.face} alt="" />
      ))}
    </div>
  );
}
