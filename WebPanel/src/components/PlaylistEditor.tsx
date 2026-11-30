import { useEffect, useMemo, useState } from 'react';
import {
  Save,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  Sparkles,
  ArrowLeft,
  Clock,
  Layers,
  Search,
  Image as ImageIcon,
  Film,
  Globe,
  Copy,
  Monitor,
  Edit3,
} from 'lucide-react';
import { apiFetch } from '../api';
import type { Device, LayoutType, MediaItem, Playlist, TransitionType } from '../types';

interface Props {
  playlists: Playlist[];
  media: MediaItem[];
  devices: Device[];
  initialPlaylistId?: string | null;
  onClearInitial?: () => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}

interface DraftItem {
  media_id: string;
  duration_sec: number;
  transition: TransitionType;
  muted: boolean;
}

function formatDuration(totalSec: number) {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export function PlaylistEditor({
  playlists,
  media,
  devices,
  initialPlaylistId,
  onClearInitial,
  onRefresh,
  onToast,
}: Props) {
  const [editingId, setEditingId] = useState<string | null>(initialPlaylistId || null);
  const [listSearch, setListSearch] = useState('');
  const [mediaSearch, setMediaSearch] = useState('');
  const [previewSlideIdx, setPreviewSlideIdx] = useState(0);

  const active = playlists.find((p) => p.id === editingId) || null;

  const [name, setName] = useState('');
  const [layout, setLayout] = useState<LayoutType>('lbar');
  const [tickerText, setTickerText] = useState('');
  const [tickerSpeed, setTickerSpeed] = useState(35);
  const [bgColor, setBgColor] = useState('#09090b');
  const [accentColor, setAccentColor] = useState('#6366f1');
  const [showClock, setShowClock] = useState(true);
  const [showBranding, setShowBranding] = useState(true);
  const [brandingTitle, setBrandingTitle] = useState('');
  const [sidebarTitle, setSidebarTitle] = useState('');
  const [sidebarBody, setSidebarBody] = useState('');
  const [items, setItems] = useState<DraftItem[]>([]);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState('');

  useEffect(() => {
    if (initialPlaylistId) {
      setEditingId(initialPlaylistId);
      onClearInitial?.();
    }
  }, [initialPlaylistId]);

  useEffect(() => {
    if (!active) return;
    setName(active.name);
    setLayout(active.layout);
    setTickerText(active.ticker_text);
    setTickerSpeed(active.ticker_speed);
    setBgColor(active.bg_color);
    setAccentColor(active.accent_color);
    setShowClock(Boolean(active.show_clock));
    setShowBranding(Boolean(active.show_branding));
    setBrandingTitle(active.branding_title);
    setSidebarTitle(active.sidebar_title);
    setSidebarBody(active.sidebar_body);
    setItems(
      active.items.map((it) => ({
        media_id: it.media_id,
        duration_sec: it.duration_sec,
        transition: it.transition,
        muted: Boolean(it.muted),
      }))
    );
    setPreviewSlideIdx(0);
  }, [active?.id, active?.revision]);

  const createPlaylist = async () => {
    const created = await apiFetch<Playlist>('/api/admin/playlists', {
      method: 'POST',
      body: JSON.stringify({ name: `Playlist ${playlists.length + 1}`, layout: 'lbar' }),
    });
    setEditingId(created.id);
    onToast('New playlist created');
    onRefresh();
  };

  const duplicatePlaylist = async (p: Playlist) => {
    const created = await apiFetch<Playlist>('/api/admin/playlists', {
      method: 'POST',
      body: JSON.stringify({
        name: `${p.name} (Copy)`,
        layout: p.layout,
        ticker_text: p.ticker_text,
        ticker_speed: p.ticker_speed,
        bg_color: p.bg_color,
        accent_color: p.accent_color,
        show_clock: Boolean(p.show_clock),
        show_branding: Boolean(p.show_branding),
        branding_title: p.branding_title,
        sidebar_title: p.sidebar_title,
        sidebar_body: p.sidebar_body,
      }),
    });
    if (p.items.length > 0) {
      await apiFetch(`/api/admin/playlists/${created.id}/items`, {
        method: 'PUT',
        body: JSON.stringify({
          items: p.items.map((it) => ({
            media_id: it.media_id,
            duration_sec: it.duration_sec,
            transition: it.transition,
            muted: Boolean(it.muted),
          })),
        }),
      });
    }
    onToast(`Duplicated "${p.name}"`);
    onRefresh();
  };

  const deletePlaylist = async (p: Playlist) => {
    if (playlists.length <= 1) return;
    if (!confirm(`Delete playlist "${p.name}"?`)) return;
    await apiFetch(`/api/admin/playlists/${p.id}`, { method: 'DELETE' });
    if (editingId === p.id) setEditingId(null);
    onToast('Playlist deleted');
    onRefresh();
  };

  const saveAll = async () => {
    if (!active) return;
    setSaving(true);
    try {
      await apiFetch(`/api/admin/playlists/${active.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name,
          layout,
          ticker_text: tickerText,
          ticker_speed: tickerSpeed,
          bg_color: bgColor,
          accent_color: accentColor,
          show_clock: showClock,
          show_branding: showBranding,
          branding_title: brandingTitle,
          sidebar_title: sidebarTitle,
          sidebar_body: sidebarBody,
        }),
      });
      await apiFetch(`/api/admin/playlists/${active.id}/items`, {
        method: 'PUT',
        body: JSON.stringify({ items }),
      });
      setSavedMsg('Pushed live to TVs!');
      onToast('Playlist saved & pushed live to assigned TVs');
      setTimeout(() => setSavedMsg(''), 2500);
      onRefresh();
    } finally {
      setSaving(false);
    }
  };

  const addSlide = (mediaId: string) => {
    setItems((prev) => {
      const next = [...prev, { media_id: mediaId, duration_sec: 10, transition: 'fade' as TransitionType, muted: true }];
      setPreviewSlideIdx(next.length - 1);
      return next;
    });
  };

  const moveSlide = (idx: number, dir: -1 | 1) => {
    const next = [...items];
    const target = idx + dir;
    if (target < 0 || target >= next.length) return;
    [next[idx], next[target]] = [next[target], next[idx]];
    setItems(next);
    setPreviewSlideIdx(target);
  };

  const removeSlide = (idx: number) => {
    setItems((prev) => prev.filter((_, i) => i !== idx));
    setPreviewSlideIdx((prev) => Math.max(0, prev - 1));
  };

  const filteredPlaylists = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    return playlists.filter((p) => (!q ? true : p.name.toLowerCase().includes(q)));
  }, [playlists, listSearch]);

  const filteredMedia = useMemo(() => {
    const q = mediaSearch.trim().toLowerCase();
    return media.filter((m) => (!q ? true : m.title.toLowerCase().includes(q)));
  }, [media, mediaSearch]);

  const totalDuration = items.reduce((acc, it) => acc + (it.duration_sec || 0), 0);
  const previewItem = items[previewSlideIdx];
  const previewMedia = previewItem ? media.find((m) => m.id === previewItem.media_id) : undefined;

  // STAGE 1: Yodeck-style Playlists List View
  if (!active) {
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-white">Playlists</h1>
            <p className="text-sm text-slate-500 dark:text-zinc-400">
              Create media sequences, configure TV screen zones, and assign them to your screens.
            </p>
          </div>
          <button
            onClick={createPlaylist}
            className="inline-flex items-center gap-2 rounded-lg bg-orange-500 px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-orange-600"
          >
            <Plus className="h-4 w-4" />
            Create Playlist
          </button>
        </div>

        <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white p-3 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
          <div className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              value={listSearch}
              onChange={(e) => setListSearch(e.target.value)}
              placeholder="Search playlists..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-8 text-xs text-slate-900 placeholder-slate-400 focus:border-orange-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
            />
          </div>
          <span className="text-xs font-medium text-slate-400 dark:text-zinc-500">
            {filteredPlaylists.length} playlist{filteredPlaylists.length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500 uppercase dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400">
              <tr>
                <th className="px-5 py-3.5">Playlist Name</th>
                <th className="px-4 py-3.5">Layout</th>
                <th className="px-4 py-3.5">Slides</th>
                <th className="px-4 py-3.5">Duration</th>
                <th className="px-4 py-3.5">Assigned Screens</th>
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
              {filteredPlaylists.map((p) => {
                const dur = p.items.reduce((acc, it) => acc + (it.duration_sec || 0), 0);
                const screenCount = devices.filter((d) => d.playlist_id === p.id).length;
                return (
                  <tr
                    key={p.id}
                    onClick={() => setEditingId(p.id)}
                    className="cursor-pointer transition hover:bg-slate-50 dark:hover:bg-zinc-800/40"
                  >
                    <td className="px-5 py-4">
                      <div className="flex items-center gap-3">
                        <div
                          className="flex h-9 w-12 shrink-0 items-center justify-center rounded-md border border-slate-200 text-white shadow-2xs dark:border-zinc-700"
                          style={{ backgroundColor: p.bg_color }}
                        >
                          <Layers className="h-4 w-4" style={{ color: p.accent_color }} />
                        </div>
                        <div>
                          <div className="font-semibold text-slate-900 dark:text-white">{p.name}</div>
                          <div className="text-xs text-slate-400 dark:text-zinc-500">
                            {p.branding_title || 'No branding title'}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-4">
                      <span className="inline-flex rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700 capitalize dark:bg-zinc-800 dark:text-zinc-300">
                        {p.layout === 'lbar' ? 'L-Bar + Ticker' : p.layout}
                      </span>
                    </td>
                    <td className="px-4 py-4 text-xs font-medium text-slate-600 dark:text-zinc-300">
                      {p.items.length} slide{p.items.length === 1 ? '' : 's'}
                    </td>
                    <td className="px-4 py-4 text-xs font-medium text-slate-600 dark:text-zinc-300">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3.5 w-3.5 text-slate-400" />
                        {formatDuration(dur)}
                      </span>
                    </td>
                    <td className="px-4 py-4">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          screenCount > 0
                            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400'
                            : 'bg-slate-100 text-slate-500 dark:bg-zinc-800 dark:text-zinc-400'
                        }`}
                      >
                        <Monitor className="h-3 w-3" /> {screenCount}
                      </span>
                    </td>
                    <td className="px-5 py-4 text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center gap-1">
                        <button
                          onClick={() => setEditingId(p.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                        >
                          <Edit3 className="h-3 w-3" /> Edit
                        </button>
                        <button
                          onClick={() => duplicatePlaylist(p)}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800 dark:hover:text-white"
                          title="Duplicate playlist"
                        >
                          <Copy className="h-4 w-4" />
                        </button>
                        {playlists.length > 1 && (
                          <button
                            onClick={() => deletePlaylist(p)}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                            title="Delete playlist"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  // STAGE 2: Yodeck-style Visual Playlist Editor
  return (
    <div className="space-y-5">
      {/* Editor Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-3.5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="flex items-center gap-3">
          <button
            onClick={() => setEditingId(null)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Playlists
          </button>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="rounded-lg border border-transparent bg-transparent px-2 py-1 text-base font-bold text-slate-900 hover:border-slate-200 focus:border-orange-500 focus:bg-slate-50 focus:outline-none dark:text-white dark:hover:border-zinc-700 dark:focus:bg-zinc-950"
          />
          <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600 dark:bg-zinc-800 dark:text-zinc-300">
            <Clock className="h-3 w-3" /> {items.length} slides · {formatDuration(totalDuration)}
          </span>
        </div>

        <div className="flex items-center gap-3">
          {savedMsg && (
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
              <Sparkles className="h-4 w-4" /> {savedMsg}
            </span>
          )}
          <button
            onClick={saveAll}
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-orange-500 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-orange-600 disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            {saving ? 'Publishing...' : 'Save & Push Live'}
          </button>
        </div>
      </div>

      {/* 3-Column Yodeck Editor Workspace */}
      <div className="grid gap-5 lg:grid-cols-12">
        {/* Left: Media Picker */}
        <div className="flex flex-col rounded-xl border border-slate-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70 lg:col-span-3">
          <div className="border-b border-slate-100 p-4 dark:border-zinc-800">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Media Library</h3>
            <p className="text-xs text-slate-400 dark:text-zinc-500">Click an asset to add it as a slide</p>
            <div className="relative mt-2.5">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                value={mediaSearch}
                onChange={(e) => setMediaSearch(e.target.value)}
                placeholder="Filter media..."
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-2.5 pl-8 text-xs text-slate-900 focus:border-orange-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
              />
            </div>
          </div>

          <div className="max-h-[540px] space-y-2 overflow-y-auto p-3">
            {filteredMedia.length === 0 && (
              <div className="py-8 text-center text-xs text-slate-400">No media assets available.</div>
            )}
            {filteredMedia.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => addSlide(m.id)}
                className="group flex w-full items-center gap-2.5 rounded-lg border border-slate-100 bg-slate-50/70 p-2 text-left transition hover:border-orange-400 hover:bg-orange-50/40 dark:border-zinc-800 dark:bg-zinc-950 dark:hover:border-orange-500/60"
              >
                <div className="h-10 w-14 shrink-0 overflow-hidden rounded bg-slate-900">
                  {m.type === 'image' ? (
                    <img src={m.url} alt={m.title} className="h-full w-full object-cover" />
                  ) : m.type === 'video' ? (
                    <div className="flex h-full w-full items-center justify-center text-indigo-400">
                      <Film className="h-4 w-4" />
                    </div>
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-amber-400">
                      <Globe className="h-4 w-4" />
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-semibold text-slate-800 dark:text-zinc-100">{m.title}</div>
                  <div className="text-[10px] font-medium text-slate-400 uppercase">{m.type}</div>
                </div>
                <Plus className="h-4 w-4 shrink-0 text-slate-300 group-hover:text-orange-500" />
              </button>
            ))}
          </div>
        </div>

        {/* Center: Slides Timeline */}
        <div className="flex flex-col rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70 lg:col-span-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Playlist Queue ({items.length})
            </h3>
            <span className="text-xs text-slate-400">Click a slide to preview</span>
          </div>

          <div className="max-h-[560px] space-y-2.5 overflow-y-auto pr-1">
            {items.length === 0 && (
              <div className="rounded-xl border border-dashed border-slate-300 p-10 text-center text-xs text-slate-400 dark:border-zinc-700">
                Your playlist is empty. Click any media asset on the left to add it.
              </div>
            )}
            {items.map((item, idx) => {
              const m = media.find((x) => x.id === item.media_id);
              const isSelected = idx === previewSlideIdx;
              return (
                <div
                  key={`${item.media_id}-${idx}`}
                  onClick={() => setPreviewSlideIdx(idx)}
                  className={`cursor-pointer rounded-xl border p-3 transition ${
                    isSelected
                      ? 'border-orange-500 bg-orange-50/40 dark:border-orange-500/70 dark:bg-orange-500/10'
                      : 'border-slate-200 bg-slate-50/60 hover:border-slate-300 dark:border-zinc-800 dark:bg-zinc-950'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-slate-200 font-mono text-[11px] font-bold text-slate-700 dark:bg-zinc-800 dark:text-zinc-300">
                        {idx + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-slate-900 dark:text-white">
                          {m?.title || item.media_id}
                        </div>
                        <div className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-400 uppercase">
                          {m?.type === 'image' ? (
                            <ImageIcon className="h-2.5 w-2.5" />
                          ) : m?.type === 'video' ? (
                            <Film className="h-2.5 w-2.5" />
                          ) : (
                            <Globe className="h-2.5 w-2.5" />
                          )}
                          {m?.type || 'media'}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                      <button
                        onClick={() => moveSlide(idx, -1)}
                        disabled={idx === 0}
                        className="rounded p-1 text-slate-400 hover:bg-slate-200 disabled:opacity-30 dark:hover:bg-zinc-800"
                        title="Move up"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={() => moveSlide(idx, 1)}
                        disabled={idx === items.length - 1}
                        className="rounded p-1 text-slate-400 hover:bg-slate-200 disabled:opacity-30 dark:hover:bg-zinc-800"
                        title="Move down"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={() => removeSlide(idx)}
                        className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                        title="Remove slide"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-slate-200/70 pt-2 dark:border-zinc-800" onClick={(e) => e.stopPropagation()}>
                    <label className="flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                      Duration (s):
                      <input
                        type="number"
                        min={2}
                        max={3600}
                        value={item.duration_sec}
                        onChange={(e) => {
                          const next = [...items];
                          next[idx] = { ...next[idx], duration_sec: Number(e.target.value) };
                          setItems(next);
                        }}
                        className="w-14 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-xs text-slate-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-white"
                      />
                    </label>

                    <select
                      value={item.transition}
                      onChange={(e) => {
                        const next = [...items];
                        next[idx] = { ...next[idx], transition: e.target.value as TransitionType };
                        setItems(next);
                      }}
                      className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-xs text-slate-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-white"
                    >
                      <option value="fade">Fade</option>
                      <option value="slide">Slide</option>
                      <option value="zoom">Zoom</option>
                      <option value="none">None</option>
                    </select>

                    {m?.type === 'video' && (
                      <label className="flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                        <input
                          type="checkbox"
                          checked={item.muted}
                          onChange={(e) => {
                            const next = [...items];
                            next[idx] = { ...next[idx], muted: e.target.checked };
                            setItems(next);
                          }}
                        />
                        Muted
                      </label>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: Live 16:9 TV Preview & Layout Settings */}
        <div className="space-y-4 lg:col-span-4">
          {/* Live 16:9 TV Layout Preview */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-bold tracking-wider text-slate-500 uppercase dark:text-zinc-400">
                Live TV Preview
              </h3>
              <span className="text-[11px] font-medium text-slate-400">16:9</span>
            </div>
            <div
              className="relative flex aspect-video w-full flex-col overflow-hidden rounded-lg border border-slate-300 shadow-inner dark:border-zinc-700"
              style={{ backgroundColor: bgColor }}
            >
              <div className="flex min-h-0 flex-1">
                {/* Main Media Zone */}
                <div className="relative flex-1 bg-black/40">
                  {previewMedia ? (
                    previewMedia.type === 'image' ? (
                      <img src={previewMedia.url} alt={previewMedia.title} className="h-full w-full object-cover" />
                    ) : previewMedia.type === 'video' ? (
                      <video src={previewMedia.url} className="h-full w-full object-cover" muted />
                    ) : (
                      <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-white/70">
                        <Globe className="h-6 w-6" style={{ color: accentColor }} />
                        <span className="max-w-[80%] truncate text-[10px]">{previewMedia.title}</span>
                      </div>
                    )
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-[11px] text-white/40">
                      No slide selected
                    </div>
                  )}

                  {showBranding && brandingTitle && (
                    <div
                      className="absolute top-2 left-2 rounded px-2 py-0.5 text-[10px] font-bold text-white shadow"
                      style={{ backgroundColor: accentColor }}
                    >
                      {brandingTitle}
                    </div>
                  )}
                  {showClock && (
                    <div className="absolute top-2 right-2 rounded bg-black/60 px-2 py-0.5 font-mono text-[10px] text-white">
                      10:45 AM
                    </div>
                  )}
                </div>

                {/* Sidebar Zone (Split or L-Bar) */}
                {layout !== 'fullscreen' && (
                  <div className="flex w-[28%] flex-col justify-center border-l border-white/10 p-2.5 text-white">
                    <div className="truncate text-[11px] font-bold" style={{ color: accentColor }}>
                      {sidebarTitle || 'Sidebar Title'}
                    </div>
                    <div className="mt-1 line-clamp-4 text-[9px] leading-tight text-white/75">
                      {sidebarBody || 'Sidebar announcement text appears here.'}
                    </div>
                  </div>
                )}
              </div>

              {/* Bottom Ticker Zone (L-Bar) */}
              {layout === 'lbar' && (
                <div
                  className="flex h-6 shrink-0 items-center overflow-hidden px-2.5 text-[10px] font-semibold text-white"
                  style={{ backgroundColor: accentColor }}
                >
                  <span className="truncate">{tickerText || 'Scrolling ticker announcement text...'}</span>
                </div>
              )}
            </div>
          </div>

          {/* Layout & Theme Controls */}
          <div className="space-y-3.5 rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Layout & Theme</h3>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-500 dark:text-zinc-400">
                Screen Layout
              </label>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'fullscreen', label: 'Fullscreen' },
                    { id: 'split', label: 'Split' },
                    { id: 'lbar', label: 'L-Bar' },
                  ] as { id: LayoutType; label: string }[]
                ).map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    onClick={() => setLayout(l.id)}
                    className={`flex flex-col items-center gap-1.5 rounded-lg border p-2 text-xs font-semibold transition ${
                      layout === l.id
                        ? 'border-orange-500 bg-orange-50 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400'
                    }`}
                  >
                    <div className="flex h-6 w-10 overflow-hidden rounded border border-current/30">
                      <div className="flex-1 bg-current/15" />
                      {l.id !== 'fullscreen' && <div className="w-3 border-l border-current/30 bg-current/30" />}
                    </div>
                    {l.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-500 dark:text-zinc-400">
                  Background
                </label>
                <input
                  type="color"
                  value={bgColor}
                  onChange={(e) => setBgColor(e.target.value)}
                  className="h-8 w-full cursor-pointer rounded border border-slate-200 bg-white dark:border-zinc-700 dark:bg-zinc-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-500 dark:text-zinc-400">
                  Accent / Ticker
                </label>
                <input
                  type="color"
                  value={accentColor}
                  onChange={(e) => setAccentColor(e.target.value)}
                  className="h-8 w-full cursor-pointer rounded border border-slate-200 bg-white dark:border-zinc-700 dark:bg-zinc-950"
                />
              </div>
            </div>

            <div className="flex gap-5 pt-1">
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-zinc-200">
                <input type="checkbox" checked={showClock} onChange={(e) => setShowClock(e.target.checked)} />
                Show Clock
              </label>
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-zinc-200">
                <input type="checkbox" checked={showBranding} onChange={(e) => setShowBranding(e.target.checked)} />
                Show Branding
              </label>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-500 dark:text-zinc-400">
                Branding Title
              </label>
              <input
                value={brandingTitle}
                onChange={(e) => setBrandingTitle(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
              />
            </div>

            {layout !== 'fullscreen' && (
              <>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-500 dark:text-zinc-400">
                    Sidebar Title
                  </label>
                  <input
                    value={sidebarTitle}
                    onChange={(e) => setSidebarTitle(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-500 dark:text-zinc-400">
                    Sidebar Message
                  </label>
                  <textarea
                    rows={2}
                    value={sidebarBody}
                    onChange={(e) => setSidebarBody(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                  />
                </div>
              </>
            )}

            {layout === 'lbar' && (
              <div className="space-y-2.5">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-500 dark:text-zinc-400">
                    Scrolling Ticker Text
                  </label>
                  <input
                    value={tickerText}
                    onChange={(e) => setTickerText(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-500 dark:text-zinc-400">
                    Ticker Speed ({tickerSpeed}s — lower is faster)
                  </label>
                  <input
                    type="range"
                    min={10}
                    max={90}
                    value={tickerSpeed}
                    onChange={(e) => setTickerSpeed(Number(e.target.value))}
                    className="w-full accent-orange-500"
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
