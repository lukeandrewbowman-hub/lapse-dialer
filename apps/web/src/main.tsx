import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRootRouteWithContext, createRoute, createRouter, redirect, RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { hasRole, type Role } from '@npd/shared';
import { meQuery } from './lib/session';
import { Home } from './routes/home';
import { Login } from './routes/login';
import { Reset } from './routes/reset';
import { Settings } from './routes/settings';
import './styles.css';

const queryClient = new QueryClient();
const root = createRootRouteWithContext<{ queryClient: QueryClient }>()();

const signedIn = (role: Role) => async ({ context }: { context: { queryClient: QueryClient } }) => {
  const me = await context.queryClient.ensureQueryData(meQuery);
  if (!me) throw redirect({ to: '/login' });
  if (!hasRole(me.role, role)) throw redirect({ to: '/' });
};

const routeTree = root.addChildren([
  createRoute({ getParentRoute: () => root, path: '/', component: Home, beforeLoad: signedIn('agent') }),
  createRoute({ getParentRoute: () => root, path: '/settings', component: Settings, beforeLoad: signedIn('admin') }),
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
