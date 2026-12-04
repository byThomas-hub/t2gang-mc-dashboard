import type { Permission } from '@mcd/shared';
import {
  Activity,
  Archive,
  CalendarClock,
  FileText,
  FolderOpen,
  Gauge,
  History,
  LayoutDashboard,
  Map,
  Network,
  Package,
  Puzzle,
  Server,
  Settings,
  ShieldCheck,
  SquareTerminal,
  Tags,
  Users,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  path: string;
  label: string;
  icon: LucideIcon;
  permission: Permission;
  /** Étape du plan où la section arrive (affichée tant qu'elle n'est pas prête). */
  step?: number;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAV: NavGroup[] = [
  {
    label: 'Serveur',
    items: [
      { path: '/', label: 'Tableau de bord', icon: LayoutDashboard, permission: 'server.view' },
      { path: '/console', label: 'Console', icon: SquareTerminal, permission: 'console.read' },
      { path: '/joueurs', label: 'Joueurs', icon: Users, permission: 'players.view' },
      { path: '/logs', label: 'Logs', icon: FileText, permission: 'logs.read' },
      { path: '/monitoring', label: 'Monitoring', icon: Gauge, permission: 'server.view' },
      { path: '/livemap', label: 'Livemap', icon: Map, permission: 'server.view', step: 9 },
    ],
  },
  {
    label: 'Configuration',
    items: [
      { path: '/parametres', label: 'Paramètres', icon: Settings, permission: 'settings.manage' },
      { path: '/fichiers', label: 'Fichiers', icon: FolderOpen, permission: 'files.manage' },
      { path: '/versions', label: 'Versions', icon: Tags, permission: 'versions.manage' },
      { path: '/modpacks', label: 'Modpacks', icon: Package, permission: 'versions.manage' },
      { path: '/marketplace', label: 'Marketplace', icon: Puzzle, permission: 'marketplace.manage' },
      { path: '/acces', label: 'Accès', icon: Network, permission: 'settings.manage', step: 9 },
    ],
  },
  {
    label: 'Maintenance',
    items: [
      { path: '/sauvegardes', label: 'Sauvegardes', icon: Archive, permission: 'backups.manage' },
      { path: '/taches', label: 'Tâches planifiées', icon: CalendarClock, permission: 'schedules.manage' },
      { path: '/activite', label: 'Activité', icon: History, permission: 'audit.read' },
    ],
  },
  {
    label: 'Administration',
    items: [
      { path: '/serveurs', label: 'Serveurs', icon: Server, permission: 'servers.manage' },
      { path: '/utilisateurs', label: 'Utilisateurs', icon: ShieldCheck, permission: 'users.manage' },
      { path: '/vps', label: 'Ressources du VPS', icon: Activity, permission: 'servers.manage' },
    ],
  },
];
