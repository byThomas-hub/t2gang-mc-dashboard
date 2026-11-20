import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';
import { LogOut, Menu, X } from 'lucide-react';
import { ROLE_LABELS } from '@mcd/shared';
import { useAuth } from '../lib/auth';
import { NAV } from '../nav';

export function Layout() {
  const { me, logout, can } = useAuth();
  const [open, setOpen] = useState(false);
  const location = useLocation();

  useEffect(() => setOpen(false), [location.pathname]);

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

        <nav>
          {NAV.map((group) => {
            const items = group.items.filter((i) => can(i.permission));
            if (items.length === 0) return null;
            return (
              <div key={group.label} className="nav-group">
                <div className="nav-group-label">{group.label}</div>
                {items.map((item) => (
                  <NavLink key={item.path} to={item.path} end={item.path === '/'} className="nav-item">
                    <item.icon size={18} aria-hidden />
                    <span>{item.label}</span>
                    {item.step && <span className="nav-soon">É{item.step}</span>}
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <div className="me">
            <div className="avatar">{me?.user.username.slice(0, 1).toUpperCase()}</div>
            <div>
              <div className="me-name">{me?.user.username}</div>
              <div className="me-role">{me && ROLE_LABELS[me.user.role]}</div>
            </div>
          </div>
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
