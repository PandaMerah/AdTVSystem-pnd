import { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Monitor,
  Layers,
  Image as ImageIcon,
  Package,
  LogOut,
  Tv,
  ExternalLink,
  Sun,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
  X,
  CheckCircle2,
  RefreshCw,
} from 'lucide-react';
import { apiFetch, clearToken, fetchDashboard, fetchMedia, fetchPlaylists } from '../api';
import type { ApkRelease, DashboardStats, Device, MediaItem, Playlist } from '../types';
import { DashboardTab, type NavTab } from '../components/DashboardTab';
import { ScreensTab } from '../components/ScreensTab';
import { PlaylistEditor } from '../components/PlaylistEditor';
import { MediaTab } from '../components/MediaTab';
import { ApkReleasesTab } from '../components/ApkReleasesTab';

export function AdminPage({ onLogout }: { onLogout: () => void }) {
  const [tab, setTab] = useState<NavTab>('dashboard');
  const [initialPlaylistId, setInitialPlaylistId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [dark, setDark] = useState(() => localStorage.getItem('adtv_theme') === 'dark');
  const [toast, setToast] = useState<string | null>(null);

  const [devices, setDevices] = useState<Device[]>([]);
  const [dashboardStats, setDashboardStats] = useState<DashboardStats | null>(null);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [apks, setApks] = useState<ApkRelease[]>([]);

  useEffect(() => {
    const html = document.documentElement;
    if (dark) {
      html.classList.add('dark');
      localStorage.setItem('adtv_theme', 'dark');
    } else {
      html.classList.remove('dark');
      localStorage.setItem('adtv_theme', 'light');
    }
  }, [dark]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 3000);
  };

  const loadAll = async () => {
    try {
      const [dash, p, m, a] = await Promise.all([
        fetchDashboard(),
        fetchPlaylists(),
        fetchMedia(),
        apiFetch<ApkRelease[]>('/api/admin/apk'),
      ]);
      setDevices(dash.devices || []);
      setDashboardStats(dash.stats || null);
      setPlaylists(p);
      setMedia(m);
      setApks(a);
    } catch (err) {
      if (err instanceof Error && err.message === 'Unauthorized') {
        onLogout();
      }
    }
  };

  useEffect(() => {
    loadAll();
    const timer = setInterval(loadAll, 15000);
    return () => clearInterval(timer);
  }, []);

  const navigate = (nextTab: NavTab, playlistId?: string) => {
    setTab(nextTab);
    if (playlistId) setInitialPlaylistId(playlistId);
    setMobileOpen(false);
  };

  const navItems: { id: NavTab; label: string; icon: typeof Monitor; count?: number }[] = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'media', label: 'Media', icon: ImageIcon, count: media.length },
    { id: 'playlists', label: 'Playlists', icon: Layers, count: playlists.length },
    { id: 'screens', label: 'Screens', icon: Monitor, count: devices.length },
    { id: 'apk', label: 'Kiosk APK OTA', icon: Package, count: apks.length },
  ];

  const activeLabel = navItems.find((n) => n.id === tab)?.label || 'Dashboard';

  const SidebarContent = (
    <div className="flex h-full flex-col bg-[#1b2230] text-slate-200">
      {/* Brand */}
      <div className="flex h-16 items-center justify-between border-b border-white/10 px-4">
        <div className="flex items-center gap-2.5 overflow-hidden">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-orange-500 text-white shadow-sm">
            <Tv className="h-5 w-5" />
          </div>
          {!collapsed && (
            <div className="truncate">
              <div className="text-sm font-bold tracking-tight text-white">AdTV Signage</div>
              <div className="text-[11px] text-slate-400">Digital Signage Portal</div>
            </div>
          )}
        </div>
        <button
          onClick={() => setMobileOpen(false)}
          className="rounded-lg p-1 text-slate-400 hover:bg-white/10 lg:hidden"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Nav Links */}
      <nav className="flex-1 space-y-1 p-3">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => navigate(item.id)}
              title={collapsed ? item.label : undefined}
              className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition ${
                active
                  ? 'bg-orange-500 text-white shadow-xs'
                  : 'text-slate-300 hover:bg-white/8 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-3 overflow-hidden">
                <Icon className="h-4 w-4 shrink-0" />
                {!collapsed && <span className="truncate">{item.label}</span>}
              </span>
              {!collapsed && item.count !== undefined && (
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                    active ? 'bg-white/20 text-white' : 'bg-white/10 text-slate-300'
                  }`}
                >
                  {item.count}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Bottom Collapse & Sign Out */}
      <div className="space-y-1 border-t border-white/10 p-3">
        <button
          onClick={() => setCollapsed((c) => !c)}
          className="hidden w-full items-center gap-3 rounded-lg px-3 py-2 text-xs font-medium text-slate-400 hover:bg-white/8 hover:text-white lg:flex"
        >
          {collapsed ? <PanelLeftOpen className="h-4 w-4 shrink-0" /> : <PanelLeftClose className="h-4 w-4 shrink-0" />}
          {!collapsed && <span>Collapse sidebar</span>}
        </button>
        <button
          onClick={() => {
            clearToken();
            onLogout();
          }}
          className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-xs font-medium text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
        >
          <LogOut className="h-4 w-4 shrink-0" />
          {!collapsed && <span>Sign Out</span>}
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900 dark:bg-zinc-950 dark:text-zinc-100">
      {/* Desktop Left Sidebar */}
      <aside
        className={`hidden shrink-0 transition-all duration-200 lg:block ${collapsed ? 'w-16' : 'w-60'}`}
      >
        <div className="sticky top-0 h-screen">{SidebarContent}</div>
      </aside>

      {/* Mobile Sidebar Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="fixed inset-0 bg-black/50" onClick={() => setMobileOpen(false)} />
          <div className="relative z-10 w-64">{SidebarContent}</div>
        </div>
      )}

      {/* Main Content Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between border-b border-slate-200 bg-white/90 px-4 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/90 sm:px-6">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setMobileOpen(true)}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-zinc-800 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-sm">
              <span className="hidden text-slate-400 sm:inline dark:text-zinc-500">AdTV Portal</span>
              <span className="hidden text-slate-300 sm:inline dark:text-zinc-700">/</span>
              <span className="font-bold text-slate-900 dark:text-white">{activeLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              onClick={() => {
                loadAll();
                showToast('Synced latest status');
              }}
              className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-slate-50 hover:text-slate-800 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-white"
              title="Refresh data"
            >
              <RefreshCw className="h-4 w-4" />
            </button>

            <button
              onClick={() => setDark((d) => !d)}
              className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-slate-50 hover:text-slate-800 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-white"
              title={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            <a
              href="/player"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-orange-600 hover:bg-orange-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-orange-400 dark:hover:bg-zinc-800"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Open TV Player</span>
            </a>
          </div>
        </header>

        {/* Page Body */}
        <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6">
          {tab === 'dashboard' && (
            <DashboardTab
              devices={devices}
              stats={dashboardStats}
              playlists={playlists}
              media={media}
              apks={apks}
              onNavigate={navigate}
              onRefresh={loadAll}
              onToast={showToast}
            />
          )}
          {tab === 'media' && <MediaTab media={media} devices={devices} onRefresh={loadAll} onToast={showToast} />}
          {tab === 'playlists' && (
            <PlaylistEditor
              playlists={playlists}
              media={media}
              devices={devices}
              initialPlaylistId={initialPlaylistId}
              onClearInitial={() => setInitialPlaylistId(null)}
              onRefresh={loadAll}
              onToast={showToast}
            />
          )}
          {tab === 'screens' && (
            <ScreensTab devices={devices} playlists={playlists} onRefresh={loadAll} onToast={showToast} />
          )}
          {tab === 'apk' && <ApkReleasesTab releases={apks} onRefresh={loadAll} onToast={showToast} />}
        </main>
      </div>

      {/* Toast Notification */}
      {toast && (
        <div className="fixed right-5 bottom-5 z-50 flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white shadow-lg dark:bg-zinc-800">
          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          {toast}
        </div>
      )}
    </div>
  );
}
