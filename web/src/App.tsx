import { Link, NavLink, Route, Routes } from 'react-router';
import { brand } from './theme';
import { OpsPage } from './pages/OpsPage';
import { SearchPage } from './pages/SearchPage';

function NotFound() {
  return (
    <>
      <h1>Page not found</h1>
      <p className="lede">
        <Link to="/">Back to search</Link>
      </p>
    </>
  );
}

export function App() {
  return (
    <>
      <header className="site-header">
        <Link to="/" className="brand">
          {brand.name}
        </Link>
        <nav className="site-nav" aria-label="Main">
          <NavLink to="/" end>
            Search
          </NavLink>
          <NavLink to="/ops">Ops</NavLink>
        </nav>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<SearchPage />} />
          <Route path="/ops" element={<OpsPage />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>
    </>
  );
}
