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
      { path: '/', label: "Vue d'ensemble", icon: LayoutDashboard, permission: 'server.view' },
      { path: '/console', label: 'Console', icon: SquareTerminal, permission: 'console.read', step: 2 },
      { path: '/joueurs', label: 'Joueurs', icon: Users, permission: 'players.view', step: 4 },
      { path: '/logs', label: 'Logs', icon: FileText, permission: 'logs.read', step: 4 },
      { path: '/monitoring', label: 'Monitoring', icon: Gauge, permission: 'server.view', step: 8 },
      { path: '/livemap', label: 'Livemap', icon: Map, permission: 'server.view', step: 9 },
    ],
  },
  {
    label: 'Configuration',
    items: [
      { path: '/parametres', label: 'Paramètres', icon: Settings, permission: 'settings.manage', step: 3 },
      { path: '/fichiers', label: 'Fichiers', icon: FolderOpen, permission: 'files.manage', step: 3 },
      { path: '/versions', label: 'Versions', icon: Tags, permission: 'versions.manage', step: 6 },
      { path: '/modpacks', label: 'Modpacks', icon: Package, permission: 'versions.manage', step: 6 },
      { path: '/marketplace', label: 'Marketplace', icon: Puzzle, permission: 'marketplace.manage', step: 7 },
      { path: '/acces', label: 'Accès', icon: Network, permission: 'settings.manage', step: 9 },
    ],
  },
  {
    label: 'Maintenance',
    items: [
      { path: '/sauvegardes', label: 'Sauvegardes', icon: Archive, permission: 'backups.manage', step: 5 },
      { path: '/taches', label: 'Tâches planifiées', icon: CalendarClock, permission: 'schedules.manage', step: 5 },
      { path: '/activite', label: 'Activité', icon: History, permission: 'audit.read', step: 4 },
    ],
  },
  {
    label: 'Administration',
    items: [
      { path: '/utilisateurs', label: 'Utilisateurs', icon: ShieldCheck, permission: 'users.manage', step: 9 },
      { path: '/vps', label: 'Ressources du VPS', icon: Activity, permission: 'servers.manage', step: 8 },
    ],
  },
];
