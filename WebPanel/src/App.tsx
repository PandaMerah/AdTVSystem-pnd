import { useState } from 'react';
import { getToken } from './api';
import { LoginPage } from './pages/LoginPage';
import { AdminPage } from './pages/AdminPage';
import { PlayerPage } from './pages/PlayerPage';

export function App() {
  const [authed, setAuthed] = useState(() => Boolean(getToken()));
  const pathname = window.location.pathname;

  const isPlayerPath =
    pathname === '/player' ||
    pathname.startsWith('/player/') ||
    pathname === '/tv' ||
    pathname.startsWith('/tv/');

  if (isPlayerPath) {
    const parts = pathname.split('/').filter(Boolean);
    let deviceIdParam: string | undefined;
    if (parts.length > 1) {
      try {
        deviceIdParam = decodeURIComponent(parts[1]);
      } catch {
        deviceIdParam = parts[1];
      }
    }
    return <PlayerPage deviceIdParam={deviceIdParam} />;
  }

  if (!authed) {
    return <LoginPage onSuccess={() => setAuthed(true)} />;
  }

  return <AdminPage onLogout={() => setAuthed(false)} />;
}
