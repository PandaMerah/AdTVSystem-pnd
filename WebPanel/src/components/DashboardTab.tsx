import {
  Monitor,
  Layers,
  Image as ImageIcon,
  Package,
  Plus,
  RefreshCw,
  ArrowRight,
  CheckCircle2,
  Wifi,
  WifiOff,
  ExternalLink,
  Upload,
  Film,
  Globe,
  FileText,
  Play,
  ShieldCheck,
  Clock,
} from 'lucide-react';
import { sendDeviceCommand, updateDevice } from '../api';
import type { ApkRelease, DashboardStats, Device, MediaItem, Playlist } from '../types';

export type NavTab = 'dashboard' | 'screens' | 'playlists' | 'media' | 'apk';

interface Props {
  devices: Device[];
  stats?: DashboardStats | null;
  playlists: Playlist[];
  media: MediaItem[];
  apks: ApkRelease[];
  onNavigate: (tab: NavTab, playlistId?: string) => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}

export function DashboardTab({
  devices,
  stats,
  playlists,
  media,
  apks,
  onNavigate,
  onRefresh,
  onToast,
}: Props) {
  const fallbackOnline = devices.filter((d) => Boolean(d.online)).length;
  const fallbackRegistered = devices.filter((d) => Number(d.registered) === 1).length;
  const summary: DashboardStats = stats ?? {
    total: devices.length,
    online: fallbackOnline,
    offline: Math.max(0, devices.length - fallbackOnline),
    registered: fallbackRegistered,
    unregistered: Math.max(0, devices.length - fallbackRegistered),
  };

  const latestApk = apks[0];

  const imageCount = media.filter((m) => m.type === 'image').length;
  const videoCount = media.filter((m) => m.type === 'video').length;
  const documentCount = media.filter((m) => m.type === 'document').length;
  const webCount = media.filter((m) => m.type === 'web').length;
  const socialCount = media.filter(
    (m) => m.type === 'youtube' || m.type === 'tiktok' || m.type === 'instagram'
  ).length;

  const assignedPlaylistIds = new Set(devices.map((d) => d.playlist_id).filter(Boolean));

  const pushAll = async () => {
    try {
      await sendDeviceCommand('all', 'reload');
      onToast('Reload command pushed to all connected screens');
    } catch (err) {
      onToast(err instanceof Error ? `Failed to push reload: ${err.message}` : 'Failed to push reload');
    }
  };

  const assignPlaylist = async (deviceId: string, playlistId: string) => {
    try {
      await updateDevice(deviceId, { playlist_id: playlistId || null });
      onToast('Screen playlist updated & pushed');
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? `Failed to assign playlist: ${err.message}` : 'Failed to assign playlist');
    }
  };

  return (
    <div className="space-y-6">
      {/* Welcome & Quick Actions */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">Welcome to AdTV Signage</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-zinc-400">
            Manage your media assets, build multi-zone playlists, and push content live to your TV screens.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={() => onNavigate('media')}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
          >
            <Upload className="h-4 w-4 text-orange-500" />
            Add Media
          </button>
          <button
            onClick={() => onNavigate('playlists')}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
          >
            <Plus className="h-4 w-4 text-orange-500" />
            New Playlist
          </button>
          <button
            onClick={pushAll}
            className="inline-flex items-center gap-2 rounded-lg bg-orange-500 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-orange-600"
          >
            <RefreshCw className="h-4 w-4" />
            Push to All Screens
          </button>
        </div>
      </div>

      {/* Screen Status Summary Strip (Online / Offline / Registered / Unregistered) */}
      <div
        data-testid="dashboard-screen-status-summary"
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5"
      >
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
          <div className="text-xs font-semibold tracking-wider text-slate-500 uppercase dark:text-zinc-400">
            Total Screens
          </div>
          <div
            data-testid="dashboard-total-screens"
            className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-white"
          >
            {summary.total}
          </div>
        </div>

        <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/40 p-4 shadow-xs dark:border-emerald-500/25 dark:bg-emerald-950/20">
          <div className="flex items-center justify-between text-xs font-semibold tracking-wider text-emerald-700 uppercase dark:text-emerald-400">
            <span>Online</span>
            <Wifi className="h-3.5 w-3.5" />
          </div>
          <div
            data-testid="dashboard-online-screens"
            className="mt-1.5 text-2xl font-bold text-emerald-700 dark:text-emerald-300"
          >
            {summary.online}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
          <div className="flex items-center justify-between text-xs font-semibold tracking-wider text-slate-500 uppercase dark:text-zinc-400">
            <span>Offline</span>
            <WifiOff className="h-3.5 w-3.5" />
          </div>
          <div
            data-testid="dashboard-offline-screens"
            className="mt-1.5 text-2xl font-bold text-slate-700 dark:text-zinc-200"
          >
            {summary.offline}
          </div>
        </div>

        <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/40 p-4 shadow-xs dark:border-indigo-500/25 dark:bg-indigo-950/20">
          <div className="flex items-center justify-between text-xs font-semibold tracking-wider text-indigo-700 uppercase dark:text-indigo-400">
            <span>Registered</span>
            <ShieldCheck className="h-3.5 w-3.5" />
          </div>
          <div
            data-testid="dashboard-registered-screens"
            className="mt-1.5 text-2xl font-bold text-indigo-700 dark:text-indigo-300"
          >
            {summary.registered}
          </div>
        </div>

        <div className="rounded-xl border border-amber-200/80 bg-amber-50/40 p-4 shadow-xs dark:border-amber-500/25 dark:bg-amber-950/20">
          <div className="flex items-center justify-between text-xs font-semibold tracking-wider text-amber-700 uppercase dark:text-amber-400">
            <span>Unregistered</span>
            <Clock className="h-3.5 w-3.5" />
          </div>
          <div
            data-testid="dashboard-unregistered-screens"
            className="mt-1.5 text-2xl font-bold text-amber-700 dark:text-amber-300"
          >
            {summary.unregistered}
          </div>
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <button
          onClick={() => onNavigate('screens')}
          className="group flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 text-left shadow-xs transition hover:border-orange-300 dark:border-zinc-800 dark:bg-zinc-900/70 dark:hover:border-orange-500/50"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold tracking-wider text-slate-500 uppercase dark:text-zinc-400">
              Screens Health
            </span>
            <div className="rounded-lg bg-emerald-50 p-2 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400">
              <Monitor className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-baseline gap-2">
            <span className="text-3xl font-bold text-slate-900 dark:text-white">{summary.total}</span>
            <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
              {summary.online} online
            </span>
            <span className="text-xs text-slate-400 dark:text-zinc-500">· {summary.offline} offline</span>
          </div>
          <div className="mt-2 flex items-center gap-3 text-xs text-slate-500 dark:text-zinc-400">
            <span>{summary.registered} registered</span>
            <span>·</span>
            <span>{summary.unregistered} unregistered</span>
          </div>
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-zinc-800">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all"
              style={{ width: summary.total ? `${(summary.online / summary.total) * 100}%` : '0%' }}
            />
          </div>
        </button>

        <button
          onClick={() => onNavigate('playlists')}
          className="group flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 text-left shadow-xs transition hover:border-orange-300 dark:border-zinc-800 dark:bg-zinc-900/70 dark:hover:border-orange-500/50"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold tracking-wider text-slate-500 uppercase dark:text-zinc-400">
              Playlists
            </span>
            <div className="rounded-lg bg-orange-50 p-2 text-orange-600 dark:bg-orange-500/15 dark:text-orange-400">
              <Layers className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-bold text-slate-900 dark:text-white">{playlists.length}</span>
            <span className="text-xs text-slate-500 dark:text-zinc-400">
              {assignedPlaylistIds.size} active on TVs
            </span>
          </div>
          <div className="mt-3 flex items-center gap-1 text-xs font-medium text-orange-600 group-hover:underline dark:text-orange-400">
            Manage playlists <ArrowRight className="h-3 w-3" />
          </div>
        </button>

        <button
          onClick={() => onNavigate('media')}
          className="group flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 text-left shadow-xs transition hover:border-orange-300 dark:border-zinc-800 dark:bg-zinc-900/70 dark:hover:border-orange-500/50"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold tracking-wider text-slate-500 uppercase dark:text-zinc-400">
              Media Library
            </span>
            <div className="rounded-lg bg-indigo-50 p-2 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400">
              <ImageIcon className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-bold text-slate-900 dark:text-white">{media.length}</span>
            <span className="text-xs text-slate-500 dark:text-zinc-400">assets</span>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2.5 text-xs text-slate-500 dark:text-zinc-400">
            <span className="inline-flex items-center gap-1" title="Images">
              <ImageIcon className="h-3 w-3" /> {imageCount}
            </span>
            <span className="inline-flex items-center gap-1" title="Videos">
              <Film className="h-3 w-3" /> {videoCount}
            </span>
            <span className="inline-flex items-center gap-1" title="PDF Documents">
              <FileText className="h-3 w-3" /> {documentCount}
            </span>
            <span className="inline-flex items-center gap-1" title="Web Pages">
              <Globe className="h-3 w-3" /> {webCount}
            </span>
            <span className="inline-flex items-center gap-1" title="YouTube / TikTok / Instagram">
              <Play className="h-3 w-3" /> {socialCount}
            </span>
          </div>
        </button>

        <button
          onClick={() => onNavigate('apk')}
          className="group flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 text-left shadow-xs transition hover:border-orange-300 dark:border-zinc-800 dark:bg-zinc-900/70 dark:hover:border-orange-500/50"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold tracking-wider text-slate-500 uppercase dark:text-zinc-400">
              Kiosk APK OTA
            </span>
            <div className="rounded-lg bg-sky-50 p-2 text-sky-600 dark:bg-sky-500/15 dark:text-sky-400">
              <Package className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-900 dark:text-white">
              {latestApk ? `v${latestApk.version_name}` : 'None'}
            </span>
            {latestApk && (
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-600 dark:bg-zinc-800 dark:text-zinc-300">
                #{latestApk.version_code}
              </span>
            )}
          </div>
          <div className="mt-3 flex items-center gap-1 text-xs font-medium text-sky-600 group-hover:underline dark:text-sky-400">
            {apks.length} release{apks.length === 1 ? '' : 's'} published <ArrowRight className="h-3 w-3" />
          </div>
        </button>
      </div>

      {/* 3-Step Signage Workflow */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">Quick Signage Workflow</h2>
          <span className="text-xs text-slate-400 dark:text-zinc-500">3 simple steps to go live</span>
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          {[
            {
              step: 1,
              title: 'Upload Media',
              desc: 'Add images, videos, PDFs, web pages, or social video links to your library.',
              done: media.length > 0,
              tab: 'media' as NavTab,
              cta: 'Open Media',
            },
            {
              step: 2,
              title: 'Build a Playlist',
              desc: 'Drag media from the bottom library into your timeline & customize layout.',
              done: playlists.some((p) => p.items.length > 0),
              tab: 'playlists' as NavTab,
              cta: 'Open Playlists',
            },
            {
              step: 3,
              title: 'Pair & Assign Screens',
              desc: 'Enter the TV registration code, configure controls, and push live.',
              done: devices.some((d) => Number(d.registered) === 1 && Boolean(d.playlist_id)),
              tab: 'screens' as NavTab,
              cta: 'Open Screens',
            },
          ].map((s) => (
            <div
              key={s.step}
              className="flex items-start justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-950/60"
            >
              <div className="flex items-start gap-3">
                <div
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                    s.done
                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400'
                      : 'bg-orange-100 text-orange-700 dark:bg-orange-500/20 dark:text-orange-400'
                  }`}
                >
                  {s.done ? <CheckCircle2 className="h-4 w-4" /> : s.step}
                </div>
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-white">{s.title}</div>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">{s.desc}</p>
                  <button
                    onClick={() => onNavigate(s.tab)}
                    className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-orange-600 hover:underline dark:text-orange-400"
                  >
                    {s.cta} <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Bottom Split: Screen Health & Active Playlists */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="rounded-xl border border-slate-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70 lg:col-span-7">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-zinc-800">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">Screens Overview</h2>
            <button
              onClick={() => onNavigate('screens')}
              className="text-xs font-semibold text-orange-600 hover:underline dark:text-orange-400"
            >
              View all ({devices.length})
            </button>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-zinc-800">
            {devices.length === 0 && (
              <div className="p-8 text-center text-sm text-slate-400 dark:text-zinc-500">
                No screens connected yet. Open the TV Player to get a registration code or pair a screen in Screens.
              </div>
            )}
            {devices.slice(0, 6).map((d) => {
              const isRegistered = Number(d.registered) === 1;
              return (
                <div key={d.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                  <div className="flex min-w-0 items-center gap-3">
                    <div
                      className={`rounded-lg p-2 ${
                        d.online
                          ? 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400'
                          : 'bg-slate-100 text-slate-400 dark:bg-zinc-800 dark:text-zinc-500'
                      }`}
                    >
                      {d.online ? <Wifi className="h-4 w-4" /> : <WifiOff className="h-4 w-4" />}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                          {d.name}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            isRegistered
                              ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300'
                              : 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                          }`}
                        >
                          {isRegistered ? 'Registered' : `Unregistered${d.registration_code ? ` (${d.registration_code})` : ''}`}
                        </span>
                      </div>
                      <div className="truncate text-xs text-slate-500 dark:text-zinc-400">
                        {d.location || d.id} {d.resolution ? `· ${d.resolution}` : ''}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <select
                      value={d.playlist_id || ''}
                      onChange={(e) => assignPlaylist(d.id, e.target.value)}
                      className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
                    >
                      <option value="">Unassigned</option>
                      {playlists.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    <a
                      href={`/player/${encodeURIComponent(d.id)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 hover:text-orange-600 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                      title="Preview screen"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70 lg:col-span-5">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-zinc-800">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">Playlists</h2>
            <button
              onClick={() => onNavigate('playlists')}
              className="text-xs font-semibold text-orange-600 hover:underline dark:text-orange-400"
            >
              Manage all
            </button>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-zinc-800">
            {playlists.map((p) => {
              const totalSec = p.items.reduce((acc, it) => acc + (it.duration_sec || 0), 0);
              const screenCount = devices.filter((d) => d.playlist_id === p.id).length;
              return (
                <button
                  key={p.id}
                  onClick={() => onNavigate('playlists', p.id)}
                  className="flex w-full items-center justify-between px-5 py-3.5 text-left transition hover:bg-slate-50 dark:hover:bg-zinc-800/50"
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-slate-900 dark:text-white">{p.name}</div>
                    <div className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
                      {p.items.length} slides · {totalSec}s ·{' '}
                      <span className="uppercase">{p.layout === 'lbar' ? 'L-Bar' : p.layout}</span>
                    </div>
                  </div>
                  <span className="shrink-0 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600 dark:bg-zinc-800 dark:text-zinc-300">
                    {screenCount} TV{screenCount === 1 ? '' : 's'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
