import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRootRouteWithContext, createRoute, createRouter, redirect, RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { hasRole, type Role } from '@npd/shared';
import { AppLayout } from './layout/AppLayout';
import { meQuery } from './lib/session';
import { CallbacksPage } from './pages/Callbacks';
import { CampaignPage } from './pages/Campaign';
import { ClientPage } from './pages/Client';
import { DealsPage } from './pages/Deals';
import { DoNotCallPage } from './pages/DoNotCall';
import { Home } from './pages/Home';
import { ImportPage } from './pages/Import';
import { ManageCampaigns } from './pages/ManageCampaigns';
import { SettingsPage } from './pages/Settings';
import { TeamPage } from './pages/Team';
import { TrackingPage } from './pages/Tracking';
import { Login } from './routes/login';
import { Reset } from './routes/reset';
import './styles.css';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1 } } });
const root = createRootRouteWithContext<{ queryClient: QueryClient }>()();

/** Every signed-in page shares one layout, so CTM's phone is created once and survives page changes. */
const app = createRoute({
  getParentRoute: () => root,
  id: 'app',
  component: AppLayout,
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!me) throw redirect({ to: '/login' });
    return { me };
  },
});
const needs = (role: Role) => ({ context }: { context: { me: { role: Role } } }) => {
  if (!hasRole(context.me.role, role)) throw redirect({ to: '/' });
};

const routeTree = root.addChildren([
  app.addChildren([
    createRoute({ getParentRoute: () => app, path: '/', component: Home }),
    createRoute({ getParentRoute: () => app, path: '/campaigns/manage', component: ManageCampaigns, beforeLoad: needs('manager') }),
    createRoute({ getParentRoute: () => app, path: '/campaigns/$id', component: CampaignPage, validateSearch: (s: Record<string, unknown>): { client?: string } => (typeof s.client === 'string' ? { client: s.client } : {}) }),
    createRoute({ getParentRoute: () => app, path: '/clients/$phone', component: ClientPage }),
    createRoute({ getParentRoute: () => app, path: '/dashboard', component: TeamPage }),
    createRoute({ getParentRoute: () => app, path: '/tracking', component: TrackingPage }),
    createRoute({ getParentRoute: () => app, path: '/deals', component: DealsPage }),
    createRoute({ getParentRoute: () => app, path: '/callbacks', component: CallbacksPage }),
    createRoute({ getParentRoute: () => app, path: '/do-not-call', component: DoNotCallPage }),
    createRoute({ getParentRoute: () => app, path: '/import', component: ImportPage, beforeLoad: needs('manager') }),
    createRoute({ getParentRoute: () => app, path: '/settings', component: SettingsPage }),
  ]),
  createRoute({ getParentRoute: () => root, path: '/login', component: Login }),
  createRoute({ getParentRoute: () => root, path: '/reset', component: Reset }),
]);

const router = createRouter({ routeTree, context: { queryClient } });
declare module '@tanstack/react-router' {
  interface Register { router: typeof router }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
