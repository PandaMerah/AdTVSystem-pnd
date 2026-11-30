import { useMemo, useState } from 'react';
import {
  Monitor,
  RefreshCw,
  Download,
  Plus,
  Trash2,
  ExternalLink,
  ShieldCheck,
  Search,
  LayoutGrid,
  List,
  X,
  Edit3,
} from 'lucide-react';
import { apiFetch } from '../api';
import type { Device, Playlist } from '../types';

interface Props {
  devices: Device[];
  playlists: Playlist[];
  onRefresh: () => void;
  onToast: (msg: string) => void;
}

type StatusFilter = 'all' | 'online' | 'offline';

export function ScreensTab({ devices, playlists, onRefresh, onToast }: Props) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [viewMode, setViewMode] = useState<'table' | 'cards'>('table');
  const [busyId, setBusyId] = useState<string | null>(null);

  const [showAddModal, setShowAddModal] = useState(false);
  const [newId, setNewId] = useState('');
  const [newName, setNewName] = useState('');
  const [newLocation, setNewLocation] = useState('');
  const [newPlaylistId, setNewPlaylistId] = useState('');

  const [editingDevice, setEditingDevice] = useState<Device | null>(null);
  const [editName, setEditName] = useState('');
  const [editLocation, setEditLocation] = useState('');
  const [editPlaylistId, setEditPlaylistId] = useState('');

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/api/admin/devices', {
      method: 'POST',
      body: JSON.stringify({
        id: newId.trim() || undefined,
        name: newName.trim() || newId.trim() || 'New TV Screen',
        location: newLocation.trim(),
        playlist_id: newPlaylistId || playlists[0]?.id || null,
      }),
    });
    setNewId('');
    setNewName('');
    setNewLocation('');
    setNewPlaylistId('');
    setShowAddModal(false);
    onToast('Screen registered');
    onRefresh();
  };

  const openEdit = (d: Device) => {
    setEditingDevice(d);
    setEditName(d.name);
    setEditLocation(d.location || '');
    setEditPlaylistId(d.playlist_id || '');
  };

  const handleEditSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDevice) return;
    await apiFetch(`/api/admin/devices/${encodeURIComponent(editingDevice.id)}`, {
      method: 'PUT',
      body: JSON.stringify({
        name: editName.trim() || editingDevice.name,
        location: editLocation.trim(),
        playlist_id: editPlaylistId || null,
      }),
    });
    setEditingDevice(null);
    onToast('Screen updated & pushed');
    onRefresh();
  };

  const assignPlaylist = async (deviceId: string, playlistId: string) => {
    await apiFetch(`/api/admin/devices/${encodeURIComponent(deviceId)}`, {
      method: 'PUT',
      body: JSON.stringify({ playlist_id: playlistId || null }),
    });
    onToast('Playlist assigned & pushed to screen');
    onRefresh();
  };

  const sendCommand = async (deviceId: string, command: 'reload' | 'apk-update') => {
    setBusyId(`${deviceId}-${command}`);
    try {
      await apiFetch(`/api/admin/devices/${encodeURIComponent(deviceId)}/command`, {
        method: 'POST',
        body: JSON.stringify({ command }),
      });
      onToast(
        command === 'reload'
          ? `Reload command sent to ${deviceId === 'all' ? 'all screens' : deviceId}`
          : `APK update check sent to ${deviceId === 'all' ? 'all screens' : deviceId}`
      );
    } finally {
      setTimeout(() => setBusyId(null), 600);
    }
  };

  const deleteDevice = async (deviceId: string) => {
    if (!confirm(`Remove screen "${deviceId}"?`)) return;
    await apiFetch(`/api/admin/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE' });
    onToast('Screen removed');
    onRefresh();
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return devices
      .filter((d) => {
        if (statusFilter === 'online') return Boolean(d.online);
        if (statusFilter === 'offline') return !d.online;
        return true;
      })
      .filter((d) => {
        if (!q) return true;
        return (
          d.name.toLowerCase().includes(q) ||
          d.id.toLowerCase().includes(q) ||
          (d.location || '').toLowerCase().includes(q)
        );
      });
  }, [devices, search, statusFilter]);

  const onlineCount = devices.filter((d) => d.online).length;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">Screens</h1>
          <p className="text-sm text-slate-500 dark:text-zinc-400">
            Monitor TV health, assign playlists, and push instant updates to your kiosk displays.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => sendCommand('all', 'reload')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyId === 'all-reload' ? 'animate-spin' : ''}`} />
            Reload All TVs
          </button>
          <button
            onClick={() => sendCommand('all', 'apk-update')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <Download className="h-3.5 w-3.5" />
            Push APK Check All
          </button>
          <button
            onClick={() => setShowAddModal(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-orange-500 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-orange-600"
          >
            <Plus className="h-4 w-4" />
            Add Screen
          </button>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="flex items-center gap-1.5">
          {(
            [
              { id: 'all', label: `All (${devices.length})` },
              { id: 'online', label: `Online (${onlineCount})` },
              { id: 'offline', label: `Offline (${devices.length - onlineCount})` },
            ] as { id: StatusFilter; label: string }[]
          ).map((s) => (
            <button
              key={s.id}
              onClick={() => setStatusFilter(s.id)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                statusFilter === s.id
                  ? 'bg-orange-500 text-white'
                  : 'text-slate-600 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-zinc-800'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search screens..."
              className="w-52 rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-8 text-xs text-slate-900 placeholder-slate-400 focus:border-orange-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
            />
          </div>

          <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-zinc-700 dark:bg-zinc-950">
            <button
              onClick={() => setViewMode('table')}
              className={`rounded-md p-1.5 ${
                viewMode === 'table'
                  ? 'bg-white text-slate-900 shadow-2xs dark:bg-zinc-800 dark:text-white'
                  : 'text-slate-400 hover:text-slate-600'
              }`}
              title="Table view"
            >
              <List className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => setViewMode('cards')}
              className={`rounded-md p-1.5 ${
                viewMode === 'cards'
                  ? 'bg-white text-slate-900 shadow-2xs dark:bg-zinc-800 dark:text-white'
                  : 'text-slate-400 hover:text-slate-600'
              }`}
              title="Cards view"
            >
              <LayoutGrid className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Empty State */}
      {filtered.length === 0 && (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white py-14 text-center dark:border-zinc-700 dark:bg-zinc-900/40">
          <Monitor className="h-10 w-10 text-slate-300 dark:text-zinc-600" />
          <p className="mt-3 text-sm font-semibold text-slate-700 dark:text-zinc-300">No screens found</p>
          <p className="mt-1 text-xs text-slate-400 dark:text-zinc-500">
            TVs auto-register on first connection, or click "Add Screen" to pre-register one.
          </p>
        </div>
      )}

      {/* Table View (Yodeck default) */}
      {viewMode === 'table' && filtered.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500 uppercase dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400">
              <tr>
                <th className="px-5 py-3.5">Screen</th>
                <th className="px-4 py-3.5">Status</th>
                <th className="px-4 py-3.5">Assigned Playlist</th>
                <th className="px-4 py-3.5">Playback / Info</th>
                <th className="px-4 py-3.5">APK</th>
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
              {filtered.map((d) => (
                <tr key={d.id} className="hover:bg-slate-50 dark:hover:bg-zinc-800/40">
                  <td className="px-5 py-3.5">
                    <div className="flex items-center gap-3">
                      <div
                        className={`rounded-lg p-2 ${
                          d.online
                            ? 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400'
                            : 'bg-slate-100 text-slate-400 dark:bg-zinc-800 dark:text-zinc-500'
                        }`}
                      >
                        <Monitor className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="font-semibold text-slate-900 dark:text-white">{d.name}</div>
                        <div className="text-xs text-slate-400 dark:text-zinc-500">
                          <span className="font-mono">{d.id}</span>
                          {d.location ? ` · ${d.location}` : ''}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3.5">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                        d.online
                          ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400'
                          : 'bg-slate-100 text-slate-500 dark:bg-zinc-800 dark:text-zinc-400'
                      }`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${d.online ? 'bg-emerald-500' : 'bg-slate-400'}`} />
                      {d.online ? 'Online' : 'Offline'}
                    </span>
                  </td>
                  <td className="px-4 py-3.5">
                    <select
                      value={d.playlist_id || ''}
                      onChange={(e) => assignPlaylist(d.id, e.target.value)}
                      className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-800 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
                    >
                      <option value="">— Unassigned —</option>
                      {playlists.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-4 py-3.5 text-xs text-slate-500 dark:text-zinc-400">
                    <div className="max-w-[180px] truncate text-slate-700 dark:text-zinc-200">
                      {d.current_slide || '—'}
                    </div>
                    <div className="text-[11px] text-slate-400">{d.resolution || '—'}</div>
                  </td>
                  <td className="px-4 py-3.5 text-xs">
                    <div className="font-mono text-slate-700 dark:text-zinc-300">
                      v{d.version_name} ({d.version_code})
                    </div>
                    {d.is_device_owner ? (
                      <span className="mt-0.5 inline-flex items-center gap-1 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
                        <ShieldCheck className="h-3 w-3" /> Device Owner
                      </span>
                    ) : null}
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    <div className="inline-flex items-center gap-1">
                      <button
                        onClick={() => openEdit(d)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800 dark:hover:text-white"
                        title="Edit screen"
                      >
                        <Edit3 className="h-4 w-4" />
                      </button>
                      <button
                        onClick={() => sendCommand(d.id, 'reload')}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800 dark:hover:text-white"
                        title="Reload screen"
                      >
                        <RefreshCw className={`h-4 w-4 ${busyId === `${d.id}-reload` ? 'animate-spin' : ''}`} />
                      </button>
                      <button
                        onClick={() => sendCommand(d.id, 'apk-update')}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800 dark:hover:text-white"
                        title="Push OTA check"
                      >
                        <Download className="h-4 w-4" />
                      </button>
                      <a
                        href={`/player/${encodeURIComponent(d.id)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-orange-600 dark:hover:bg-zinc-800"
                        title="Preview TV player"
                      >
                        <ExternalLink className="h-4 w-4" />
                      </a>
                      <button
                        onClick={() => deleteDevice(d.id)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                        title="Delete screen"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Cards View */}
      {viewMode === 'cards' && filtered.length > 0 && (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((d) => (
            <div
              key={d.id}
              className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <div
                      className={`rounded-lg p-2.5 ${
                        d.online
                          ? 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400'
                          : 'bg-slate-100 text-slate-400 dark:bg-zinc-800 dark:text-zinc-500'
                      }`}
                    >
                      <Monitor className="h-5 w-5" />
                    </div>
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-white">{d.name}</div>
                      <div className="font-mono text-xs text-slate-400 dark:text-zinc-400">{d.id}</div>
                    </div>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      d.online
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400'
                        : 'bg-slate-100 text-slate-500 dark:bg-zinc-800 dark:text-zinc-400'
                    }`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${d.online ? 'bg-emerald-500' : 'bg-slate-400'}`} />
                    {d.online ? 'Online' : 'Offline'}
                  </span>
                </div>

                <div className="mt-4 space-y-1.5 text-xs text-slate-500 dark:text-zinc-400">
                  <div>
                    Location: <span className="text-slate-800 dark:text-zinc-200">{d.location || '—'}</span>
                  </div>
                  <div>
                    Resolution: <span className="text-slate-800 dark:text-zinc-200">{d.resolution || '—'}</span>
                  </div>
                  <div>
                    Current Slide: <span className="text-slate-800 dark:text-zinc-200">{d.current_slide || '—'}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span>
                      APK:{' '}
                      <span className="font-mono text-slate-800 dark:text-zinc-200">
                        v{d.version_name} ({d.version_code})
                      </span>
                    </span>
                    {d.is_device_owner ? (
                      <span className="inline-flex items-center gap-1 rounded bg-indigo-50 px-1.5 py-0.5 text-[11px] text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
                        <ShieldCheck className="h-3 w-3" /> Device Owner
                      </span>
                    ) : null}
                  </div>
                </div>

                <div className="mt-4">
                  <label className="mb-1 block text-xs font-semibold text-slate-500 dark:text-zinc-400">
                    Assigned Playlist
                  </label>
                  <select
                    value={d.playlist_id || ''}
                    onChange={(e) => assignPlaylist(d.id, e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                  >
                    <option value="">— Unassigned —</option>
                    {playlists.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.layout})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4 dark:border-zinc-800">
                <div className="flex gap-1.5">
                  <button
                    onClick={() => sendCommand(d.id, 'reload')}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${busyId === `${d.id}-reload` ? 'animate-spin' : ''}`} />
                    Reload
                  </button>
                  <button
                    onClick={() => sendCommand(d.id, 'apk-update')}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <Download className="h-3.5 w-3.5" />
                    OTA
                  </button>
                  <a
                    href={`/player/${encodeURIComponent(d.id)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-orange-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-orange-400 dark:hover:bg-zinc-800"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Preview
                  </a>
                </div>
                <button
                  onClick={() => deleteDevice(d.id)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                  title="Delete device"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Add Screen Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-zinc-800">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Register New Screen</h3>
              <button
                onClick={() => setShowAddModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleAdd} className="space-y-4 p-5">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                  Device ID (optional)
                </label>
                <input
                  value={newId}
                  onChange={(e) => setNewId(e.target.value)}
                  placeholder="e.g. tv-lobby-02"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                  Display Name
                </label>
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Main Lobby TV"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                  required
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                  Location
                </label>
                <input
                  value={newLocation}
                  onChange={(e) => setNewLocation(e.target.value)}
                  placeholder="e.g. Reception Desk"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                  Initial Playlist
                </label>
                <select
                  value={newPlaylistId}
                  onChange={(e) => setNewPlaylistId(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                >
                  <option value="">Default ({playlists[0]?.name || 'None'})</option>
                  {playlists.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-orange-500 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-600"
                >
                  Add Screen
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Screen Modal */}
      {editingDevice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-zinc-800">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Edit Screen</h3>
              <button
                onClick={() => setEditingDevice(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleEditSave} className="space-y-4 p-5">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                  Display Name
                </label>
                <input
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                  required
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                  Location
                </label>
                <input
                  value={editLocation}
                  onChange={(e) => setEditLocation(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                  Assigned Playlist
                </label>
                <select
                  value={editPlaylistId}
                  onChange={(e) => setEditPlaylistId(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                >
                  <option value="">— Unassigned —</option>
                  {playlists.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingDevice(null)}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-orange-500 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-600"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
