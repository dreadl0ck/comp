'use client';

import { AppShellNav } from '@trycompai/design-system';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

interface SettingsSidebarProps {
  orgId: string;
  showBrowserTab: boolean;
  showBillingTab?: boolean;
}

type SettingsNavItem = {
  id: string;
  label: string;
  path: string;
  hidden?: boolean;
};

export function SettingsSidebar({ orgId, showBrowserTab, showBillingTab }: SettingsSidebarProps) {
  const pathname = usePathname() ?? '';

  const items: SettingsNavItem[] = [
    { id: 'general', label: 'General', path: `/${orgId}/settings` },
    {
      id: 'billing',
      label: 'Billing',
      path: `/${orgId}/settings/billing`,
      hidden: !showBillingTab,
    },
    { id: 'context', label: 'Context', path: `/${orgId}/settings/context-hub` },
    { id: 'api', label: 'API Keys', path: `/${orgId}/settings/api-keys` },
    { id: 'portal', label: 'Portal', path: `/${orgId}/settings/portal` },
    { id: 'secrets', label: 'Secrets', path: `/${orgId}/settings/secrets` },
    { id: 'roles', label: 'Roles', path: `/${orgId}/settings/roles` },
    { id: 'notifications', label: 'Notifications', path: `/${orgId}/settings/notifications` },
    {
      id: 'browser',
      label: 'Browser connections',
      path: `/${orgId}/settings/browser-connection`,
      hidden: !showBrowserTab,
    },
    { id: 'user', label: 'User Settings', path: `/${orgId}/settings/user` },
  ];

  const isPathActive = (path: string) => {
    if (path === `/${orgId}/settings`) {
      return pathname === path;
    }
    return pathname === path || pathname.startsWith(`${path}/`);
  };

  const visibleItems = items.filter((item) => !item.hidden);

  return (
    <AppShellNav aria-label="Settings navigation">
      {visibleItems.map((item) => {
        const active = isPathActive(item.path);
        return (
          <Link
            key={item.id}
            href={item.path}
            aria-current={active ? (pathname === item.path ? 'page' : 'location') : undefined}
            data-active={active}
            className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring ${active ? 'bg-muted text-foreground font-medium' : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'}`}
          >
            {item.label}
          </Link>
        );
      })}
    </AppShellNav>
  );
}
