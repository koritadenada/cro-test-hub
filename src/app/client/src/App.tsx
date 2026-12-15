import { createBrowserRouter, Link, NavLink, Outlet, RouterProvider } from 'react-router';
import { CalendarRange, FlaskConical, LayoutDashboard, Rocket } from 'lucide-react';
import { ConfigProvider, useConfig } from './lib/api';
import { OverviewPage } from './pages/overview';
import { TestsPage } from './pages/tests';
import { TestPage } from './pages/test';
import { LaunchPage } from './pages/launch';
import { RoadmapPage } from './pages/roadmap';
import { GenieBubble } from './components/genie-bubble';

const active = ({ isActive }: { isActive: boolean }) => (isActive ? 'active' : '');

function Header() {
  const { user, email, teams } = useConfig();
  // the user's teams, from their group memberships; no team means their own access, usually every product
  const teamLabel = teams.length ? teams.map((t) => t.label).join(', ') : 'All products';
  const initials = user.split(' ').map((part) => part[0]).slice(0, 2).join('').toUpperCase();
  return (
    <header className="top">
      <div className="wrap">
        <Link to="/" className="brand" aria-label="CRO Test Hub, go to the overview">
          <img src="/logo.svg" alt="" />
          <span>CRO Test Hub</span>
        </Link>
        <nav className="nav" aria-label="Main">
          <NavLink to="/" end className={active}><LayoutDashboard />Overview</NavLink>
          <NavLink to="/tests" className={active}><FlaskConical />Tests</NavLink>
          <NavLink to="/roadmap" className={active}><CalendarRange />Roadmap</NavLink>
          <NavLink to="/launch" className={active}><Rocket />Launch a test</NavLink>
        </nav>
        <div className="who" title={`${email} · Unity Catalog sees ${teamLabel}`}>
          <span className="avatar" aria-hidden="true">{initials}</span>
          <span className="who-text">{user}{teamLabel && <small>{teamLabel}</small>}</span>
        </div>
      </div>
    </header>
  );
}

function Layout() {
  return (
    <ConfigProvider>
      <Header />
      <main><div className="wrap"><Outlet /></div></main>
      <GenieBubble />
    </ConfigProvider>
  );
}

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <OverviewPage /> },
      { path: '/tests', element: <TestsPage /> },
      { path: '/tests/:key', element: <TestPage /> },
      { path: '/roadmap', element: <RoadmapPage /> },
      { path: '/launch', element: <LaunchPage /> },
    ],
  },
]);

export default function App() {
  return <RouterProvider router={router} />;
}
