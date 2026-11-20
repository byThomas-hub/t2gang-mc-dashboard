import { Hammer } from 'lucide-react';
import type { NavItem } from '../nav';

export function Placeholder({ item }: { item: NavItem }) {
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{item.label}</h1>
        </div>
      </div>
      <div className="card empty">
        <Hammer size={28} />
        <p>Cette section arrive à l'étape {item.step} du plan.</p>
      </div>
    </div>
  );
}

export function NotFound() {
  return (
    <div className="page">
      <div className="card empty">
        <p>Page introuvable.</p>
      </div>
    </div>
  );
}
