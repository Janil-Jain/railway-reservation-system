import { Link, NavLink, Outlet } from 'react-router';
import { useMe, useSignOut } from '../lib/session.js';

export function Layout() {
  const me = useMe();
  const signOut = useSignOut();
  return (
    <>
      <header className="topbar">
        <nav className="topbar-inner" aria-label="Main">
          <Link to="/" className="wordmark" aria-label="Railway Reservations, home">
            <span className="long">Railway Reservations</span>
            <span className="short">Rail</span>
          </Link>
          <NavLink to="/" end>
            Search
          </NavLink>
          {me.data ? (
            <>
              <NavLink to="/bookings">My bookings</NavLink>
              <button type="button" onClick={() => signOut.mutate()}>
                Sign out
              </button>
            </>
          ) : (
            <NavLink to="/login">Sign in</NavLink>
          )}
        </nav>
      </header>
      <main className="page">
        <Outlet />
      </main>
    </>
  );
}
