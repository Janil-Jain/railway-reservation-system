import '@fontsource/atkinson-hyperlegible/400.css';
import '@fontsource/atkinson-hyperlegible/700.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import './styles/app.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { ApiError } from './lib/api.js';
import { RequireAuth } from './features/auth/RequireAuth.js';
import { SignInPage } from './features/auth/SignInPage.js';
import { BookingPage } from './features/booking/BookingPage.js';
import { BookPage } from './features/booking/BookPage.js';
import { MyBookingsPage } from './features/booking/MyBookingsPage.js';
import { FakeCheckoutPage } from './features/checkout/FakeCheckoutPage.js';
import { SearchPage } from './features/search/SearchPage.js';
import { Layout } from './ui/Layout.js';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Retry only what the server says is worth retrying; never retry definite answers (4xx).
      retry: (count, err) => count < 2 && (!(err instanceof ApiError) || err.retryable),
      refetchOnWindowFocus: true,
    },
  },
});

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <SearchPage /> },
      { path: '/login', element: <SignInPage mode="login" /> },
      { path: '/register', element: <SignInPage mode="register" /> },
      {
        path: '/book/:runId',
        element: (
          <RequireAuth>
            <BookPage />
          </RequireAuth>
        ),
      },
      {
        path: '/bookings',
        element: (
          <RequireAuth>
            <MyBookingsPage />
          </RequireAuth>
        ),
      },
      {
        path: '/bookings/:pnr',
        element: (
          <RequireAuth>
            <BookingPage />
          </RequireAuth>
        ),
      },
      { path: '/fake-checkout/:intentId', element: <FakeCheckoutPage /> },
      {
        path: '*',
        element: <p>This page does not exist. Go to the search page to find a train.</p>,
      },
    ],
  },
]);

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
