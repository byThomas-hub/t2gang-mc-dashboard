import { Navigate, Route, Routes } from 'react-router';
import { Layout } from './components/Layout';
import { CrewLoader } from './components/Crew';
import { useAuth } from './lib/auth';
import { ServerProvider } from './lib/server';
import { NAV } from './nav';
import { ConsolePage } from './pages/ConsolePage';
import { Dashboard } from './pages/Dashboard';
import { FilesPage } from './pages/Files';
import { SettingsPage } from './pages/Settings';
import { AccountPage } from './pages/Account';
import { PlayersPage } from './pages/Players';
import { LogsPage } from './pages/Logs';
import { ActivityPage } from './pages/Activity';
import { BackupsPage } from './pages/Backups';
import { SchedulesPage } from './pages/Schedules';
import { VersionsPage } from './pages/Versions';
import { ModpacksPage } from './pages/Modpacks';
import { MarketplacePage } from './pages/Marketplace';
import { MonitoringPage } from './pages/Monitoring';
import { HostPage } from './pages/Host';
import { UsersPage } from './pages/Users';
import { ServersAdminPage } from './pages/ServersAdmin';
import { LivemapPage } from './pages/Livemap';
import { AccessPage } from './pages/Access';
import { Login } from './pages/Login';
import { NotFound, Placeholder } from './pages/Placeholder';
import { TotpSetup, TotpVerify } from './pages/Totp';

/** Pages déjà construites ; les autres sections affichent « arrive à l'étape N ». */
const BUILT: Record<string, React.ReactNode> = {
  '/console': <ConsolePage />,
  '/fichiers': <FilesPage />,
  '/parametres': <SettingsPage />,
  '/joueurs': <PlayersPage />,
  '/logs': <LogsPage />,
  '/activite': <ActivityPage />,
  '/sauvegardes': <BackupsPage />,
  '/taches': <SchedulesPage />,
  '/versions': <VersionsPage />,
  '/modpacks': <ModpacksPage />,
  '/marketplace': <MarketplacePage />,
  '/monitoring': <MonitoringPage />,
  '/vps': <HostPage />,
  '/utilisateurs': <UsersPage />,
  '/serveurs': <ServersAdminPage />,
  '/livemap': <LivemapPage />,
  '/acces': <AccessPage />,
};

export function App() {
  const { loading, me, can } = useAuth();

  if (loading) {
    return (
      <div className="auth-page">
        <CrewLoader />
      </div>
    );
  }
  if (!me) return <Login />;
  if (me.stage === 'totp-setup') return <TotpSetup />;
  if (me.stage === 'totp-verify') return <TotpVerify />;

  const items = NAV.flatMap((g) => g.items).filter((i) => i.path !== '/' && can(i.permission));

  return (
    <ServerProvider>
      <Routes>
        {can('console.read') && <Route path="/console/fenetre" element={<ConsolePage popout />} />}
        <Route element={<Layout />}>
          <Route index element={<Dashboard />} />
          <Route path="/compte" element={<AccountPage />} />
          {items.map((item) => (
            <Route key={item.path} path={item.path} element={BUILT[item.path] ?? <Placeholder item={item} />} />
          ))}
          <Route path="/login" element={<Navigate to="/" replace />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </ServerProvider>
  );
}
