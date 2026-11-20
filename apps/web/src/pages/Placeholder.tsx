import type { NavItem } from '../nav';
import { CREW } from '../lib/crew';
import { CrewSays } from '../components/Crew';

export function Placeholder({ item }: { item: NavItem }) {
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{item.label}</h1>
        </div>
      </div>
      <div className="card">
        <CrewSays member={CREW[(item.step ?? 0) % CREW.length]}>
          « {item.label} » arrive à l’étape {item.step} du plan. On s’en occupe !
        </CrewSays>
      </div>
    </div>
  );
}

export function NotFound() {
  return (
    <div className="page">
      <div className="card">
        <CrewSays member={CREW[1]}>Page introuvable… Tu t’es perdu dans le Nether ?</CrewSays>
      </div>
    </div>
  );
}
