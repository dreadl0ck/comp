import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SettingsSidebar } from './SettingsSidebar';

vi.mock('next/navigation', () => ({
  usePathname: () => '/org-1/settings',
}));

vi.mock('@trycompai/design-system', () => ({
  AppShellNav: (props: React.ComponentProps<'nav'>) => <nav {...props} />,
}));

describe('SettingsSidebar', () => {
  it('places Billing directly after General when visible', () => {
    render(<SettingsSidebar orgId="org-1" showBillingTab={true} showBrowserTab={false} />);

    const links = screen.getAllByRole('link').map((link) => link.textContent);
    expect(links.slice(0, 3)).toEqual(['General', 'Billing', 'Context']);
    expect(screen.getByRole('link', { name: 'General' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Context' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('navigation', { name: 'Settings navigation' })).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('hides Billing when the billing tab is disabled', () => {
    render(<SettingsSidebar orgId="org-1" showBillingTab={false} showBrowserTab={false} />);

    expect(screen.queryByRole('link', { name: 'Billing' })).not.toBeInTheDocument();
  });

  it('hides Browser even when the browser tab flag is enabled', () => {
    render(<SettingsSidebar orgId="org-1" showBillingTab={true} showBrowserTab={true} />);

    expect(screen.queryByRole('link', { name: 'Browser' })).not.toBeInTheDocument();
  });
});
