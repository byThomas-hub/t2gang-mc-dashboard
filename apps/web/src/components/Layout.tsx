import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';
import { ArrowDown, ArrowUp, Eye, EyeOff, LogOut, Menu, SlidersHorizontal, X } from 'lucide-react';
import { ROLE_LABELS } from '@mcd/shared';
import { useAuth } from '../lib/auth';
import { useServer } from '../lib/server';
import { stateLabel, stateTone } from './ServerHeader';
import { Avatar } from './Crew';
import { crewFor } from '../lib/crew';
import { useToast } from '../lib/toast';
import { NAV } from '../nav';
import { useNavPrefs } from '../lib/navOrder';

export function Layout() {
  const { me, logout, can } = useAuth();
  const { servers, serverId, select, status } = useServer();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const nav = useNavPrefs(me?.user.username);
  const location = useLocation();

  useEffect(() => setOpen(false), [location.pathname]);

  // Petit mot d'accueil, une fois par session de navigateur
  const toast = useToast();
  useEffect(() => {
    if (!me) return;
    try {
      if (sessionStorage.getItem('mcd.greeted') === String(me.user.id)) return;
      sessionStorage.setItem('mcd.greeted', String(me.user.id));
    } catch {
      /* stockage indisponible : on salue quand même */
    }
    const member = crewFor(me.user.username);
    const hour = new Date().getHours();
    const hello = hour < 5 || hour >= 18 ? 'Bonsoir' : 'Salut';
    toast('success', `${hello} ${member?.name ?? me.user.username}, bienvenue au QG !`, { image: member?.face });
  }, [me, toast]);

  return (
    <div className="shell">
      <header className="topbar">
        <button className="icon-btn" onClick={() => setOpen(true)} aria-label="Ouvrir le menu">
          <Menu size={20} />
        </button>
        <span className="brand-name">T2GANG MC Dashboard</span>
      </header>

      {open && <div className="backdrop" onClick={() => setOpen(false)} />}

      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <div className="brand">
          <img src="/icon.svg" alt="" width={28} height={28} />
          <span className="brand-name">T2GANG MC Dashboard</span>
          <button className="icon-btn close" onClick={() => setOpen(false)} aria-label="Fermer le menu">
            <X size={18} />
          </button>
        </div>

        {servers.length > 0 && (
          <div className="server-switch">
            {servers.length > 1 ? (
              <select value={serverId ?? ''} onChange={(e) => select(e.target.value)} aria-label="Serveur">
                {servers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            ) : (
              <span className="server-switch-name">{servers[0]!.name}</span>
            )}
            {status && (
              <span className={`pill pill-${stateTone(status)} pill-xs`} title={stateLabel(status)}>
                <span className="dot" />
              </span>
            )}
          </div>
        )}

        <nav className={editing ? 'nav-editing' : ''}>
          {NAV.map((group) => {
            const allowed = group.items.filter((i) => can(i.permission));
            const items = nav.sorted(group, allowed).filter((i) => editing || !nav.hidden.includes(i.path));
            if (items.length === 0) return null;
            return (
              <div key={group.label} className="nav-group">
                <div className="nav-group-label">{group.label}</div>
                {items.map((item, idx) =>
                  editing ? (
                    <div key={item.path} className={`nav-item nav-edit ${nav.hidden.includes(item.path) ? 'is-hidden' : ''}`}>
                      <item.icon size={18} aria-hidden />
                      <span>{item.label}</span>
                      <span className="nav-edit-actions">
                        <button className="icon-btn xs" disabled={idx === 0} onClick={() => nav.move(group, allowed, item.path, -1)} aria-label={`Monter ${item.label}`}>
                          <ArrowUp size={13} />
                        </button>
                        <button className="icon-btn xs" disabled={idx === items.length - 1} onClick={() => nav.move(group, allowed, item.path, 1)} aria-label={`Descendre ${item.label}`}>
                          <ArrowDown size={13} />
                        </button>
                        {item.path !== '/' && (
                          <button className="icon-btn xs" onClick={() => nav.toggleHidden(item.path)} aria-label={nav.hidden.includes(item.path) ? `Afficher ${item.label}` : `Masquer ${item.label}`}>
                            {nav.hidden.includes(item.path) ? <EyeOff size={13} /> : <Eye size={13} />}
                          </button>
                        )}
                      </span>
                    </div>
                  ) : (
                    <NavLink key={item.path} to={item.path} end={item.path === '/'} className="nav-item">
                      <item.icon size={18} aria-hidden />
                      <span>{item.label}</span>
                      {item.step && <span className="nav-soon">É{item.step}</span>}
                    </NavLink>
                  ),
                )}
              </div>
            );
          })}
          <div className="nav-customize">
            <button className="link-btn small" onClick={() => setEditing(!editing)}>
              <SlidersHorizontal size={13} /> {editing ? 'Terminé' : 'Personnaliser le menu'}
            </button>
            {editing && nav.customized && (
              <button className="link-btn small" onClick={nav.reset}>
                Remettre par défaut
              </button>
            )}
          </div>
        </nav>

        <div className="sidebar-footer">
          <NavLink to="/compte" className="me" title="Mon compte : clés d’accès, mot de passe">
            {me && <Avatar username={me.user.username} size={34} />}
            <div>
              <div className="me-name">{(me && crewFor(me.user.username)?.name) ?? me?.user.username}</div>
              <div className="me-role">{me && ROLE_LABELS[me.user.role]}</div>
            </div>
          </NavLink>
          <button className="icon-btn" onClick={() => logout()} aria-label="Se déconnecter" title="Se déconnecter">
            <LogOut size={18} />
          </button>
        </div>
      </aside>

      <main className="content">
        <Outlet />
      </main>
    </div>
  );
}
