import { Navigate, Route, Routes } from 'react-router';
import { Layout } from './components/Layout';
import { useAuth } from './lib/auth';
import { NAV } from './nav';
import { Login } from './pages/Login';
import { Overview } from './pages/Overview';
import { NotFound, Placeholder } from './pages/Placeholder';
import { TotpSetup, TotpVerify } from './pages/Totp';

export function App() {
  const { loading, me, can } = useAuth();

  if (loading) {
    return (
      <div className="auth-page">
        <div className="spinner" aria-label="Chargement" />
      </div>
    );
  }
  if (!me) return <Login />;
  if (me.stage === 'totp-setup') return <TotpSetup />;
  if (me.stage === 'totp-verify') return <TotpVerify />;

  const items = NAV.flatMap((g) => g.items).filter((i) => i.path !== '/' && can(i.permission));

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Overview />} />
        {items.map((item) => (
          <Route key={item.path} path={item.path} element={<Placeholder item={item} />} />
        ))}
        <Route path="/login" element={<Navigate to="/" replace />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
