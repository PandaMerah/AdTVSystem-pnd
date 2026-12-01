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
  Power,
  Bell,
  KeyRound,
  AlertCircle,
  Cpu,
  HardDrive,
} from 'lucide-react';
import {
  createDevice,
  deleteDevice as apiDeleteDevice,
  registerScreenByCode,
  sendDeviceCommand,
  triggerOfflineAlertsCheck,
  updateDevice,
} from '../api';
import type {
  Device,
  DeviceCommandType,
  DriveConfigSummary,
  EmergencyContact,
  NetworkSettings,
  Playlist,
  SoundDisplaySettings,
  WorkingHoursConfig,
} from '../types';

interface Props {
  devices: Device[];
  playlists: Playlist[];
  onRefresh: () => void;
  onToast: (msg: string) => void;
}

type StatusFilter = 'all' | 'online' | 'offline' | 'registered' | 'unregistered';
type EditTab = 'general' | 'display' | 'network' | 'alerts' | 'drive' | 'details';

const ALLOWED_ORIENTATIONS = [
  { value: 'landscape', label: 'Landscape (0°)' },
  { value: 'portrait', label: 'Portrait (90°)' },
  { value: 'reverse-landscape', label: 'Reverse Landscape (180°)' },
  { value: 'reverse-portrait', label: 'Reverse Portrait (270°)' },
];

const WEEKDAYS = [
  { day: 1, label: 'Mon' },
  { day: 2, label: 'Tue' },
  { day: 3, label: 'Wed' },
  { day: 4, label: 'Thu' },
  { day: 5, label: 'Fri' },
  { day: 6, label: 'Sat' },
  { day: 7, label: 'Sun' },
];

function formatUptime(sec?: number): string {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) return '—';
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m ${Math.floor(sec % 60)}s`;
}

function formatMb(freeMb?: number, totalMb?: number): string {
  if (!totalMb && !freeMb) return '—';
  if (totalMb && freeMb !== undefined) return `${freeMb} / ${totalMb} MB`;
  if (totalMb) return `${totalMb} MB`;
  return `${freeMb} MB free`;
}

export function ScreensTab({ devices, playlists, onRefresh, onToast }: Props) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [viewMode, setViewMode] = useState<'table' | 'cards'>('table');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [checkingAlerts, setCheckingAlerts] = useState(false);

  // Add / Pair Screen Modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [addMode, setAddMode] = useState<'code' | 'id'>('code');
  const [regCode, setRegCode] = useState('');
  const [newId, setNewId] = useState('');
  const [newName, setNewName] = useState('');
  const [newLocation, setNewLocation] = useState('');
  const [newPlaylistId, setNewPlaylistId] = useState('');
  const [addError, setAddError] = useState('');
  const [addSubmitting, setAddSubmitting] = useState(false);

  // Tabbed Edit Screen & Telemetry Modal
  const [editingDevice, setEditingDevice] = useState<Device | null>(null);
  const [editTab, setEditTab] = useState<EditTab>('general');
  const [editError, setEditError] = useState('');
  const [editSaving, setEditSaving] = useState(false);

  const [editName, setEditName] = useState('');
  const [editLocation, setEditLocation] = useState('');
  const [editPlaylistId, setEditPlaylistId] = useState('');
  const [editPowerOn, setEditPowerOn] = useState(true);

  const [editSoundDisplay, setEditSoundDisplay] = useState<SoundDisplaySettings>({
    volume: 100,
    muted: false,
    brightness: 100,
    orientation: 'landscape',
  });
  const [editNetwork, setEditNetwork] = useState<NetworkSettings>({
    mode: 'dhcp',
    wifiSsid: '',
    ipAddress: '',
    gateway: '',
    dns: '',
    proxyUrl: '',
  });
  const [editWorkingHours, setEditWorkingHours] = useState<WorkingHoursConfig>({
    enabled: false,
    start: '08:00',
    end: '22:00',
    days: [1, 2, 3, 4, 5, 6, 7],
    timezone: 'UTC',
  });
  const [editOfflineMinutes, setEditOfflineMinutes] = useState(0);
  const [editOfflineEmail, setEditOfflineEmail] = useState('');
  const [editEmergency, setEditEmergency] = useState<EmergencyContact>({
    enabled: false,
    name: '',
    phone: '',
    email: '',
    message: '',
  });
  const [editDrive, setEditDrive] = useState<DriveConfigSummary | null>(null);
  const [hadPriorDriveSecret, setHadPriorDriveSecret] = useState(false);
  const [hadPriorDriveToken, setHadPriorDriveToken] = useState(false);

  const openPairModal = (prefillCode = '') => {
    setAddMode('code');
    setRegCode(prefillCode);
    setNewId('');
    setNewName('');
    setNewLocation('');
    setNewPlaylistId('');
    setAddError('');
    setShowAddModal(true);
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError('');
    setAddSubmitting(true);
    try {
      if (addMode === 'code') {
        const normalized = regCode.trim().toUpperCase().replace(/[\s-]+/g, '');
        if (!normalized) {
          setAddError('Please enter the registration code shown on the TV screen');
          return;
        }
        await registerScreenByCode({
          registrationCode: normalized,
          name: newName.trim() || undefined,
          location: newLocation.trim(),
          playlist_id: newPlaylistId || undefined,
        });
        onToast(`Screen paired with code ${normalized}`);
      } else {
        await createDevice({
          id: newId.trim() || undefined,
          name: newName.trim() || newId.trim() || 'New TV Screen',
          location: newLocation.trim(),
          playlist_id: newPlaylistId || playlists[0]?.id || null,
        });
        onToast('Screen pre-registered');
      }
      setRegCode('');
      setNewId('');
      setNewName('');
      setNewLocation('');
      setNewPlaylistId('');
      setShowAddModal(false);
      onRefresh();
    } catch (err) {
      setAddError(err instanceof Error ? err.message : 'Failed to register screen');
    } finally {
      setAddSubmitting(false);
    }
  };

  const openEdit = (d: Device, initialTab: EditTab = 'general') => {
    setEditingDevice(d);
    setEditTab(initialTab);
    setEditError('');
    setEditName(d.name || '');
    setEditLocation(d.location || '');
    setEditPlaylistId(d.playlist_id || '');
    setEditPowerOn(d.power_on !== 0);

    const sd = d.sound_display_settings;
    setEditSoundDisplay({
      volume: typeof sd?.volume === 'number' ? sd.volume : 100,
      muted: Boolean(sd?.muted),
      brightness: typeof sd?.brightness === 'number' ? sd.brightness : 100,
      orientation: ALLOWED_ORIENTATIONS.some((o) => o.value === sd?.orientation)
        ? String(sd?.orientation)
        : 'landscape',
    });

    const net = d.network_settings || {};
    setEditNetwork({
      mode: net.mode || 'dhcp',
      wifiSsid: net.wifiSsid || net.ssid || '',
      ipAddress: net.ipAddress || net.ip || '',
      gateway: net.gateway || '',
      dns: net.dns || '',
      proxyUrl: net.proxyUrl || net.proxy || '',
    });

    const wh = d.working_hours;
    setEditWorkingHours({
      enabled: Boolean(wh?.enabled),
      start: wh?.start || '08:00',
      end: wh?.end || '22:00',
      days: Array.isArray(wh?.days) ? wh.days : [1, 2, 3, 4, 5, 6, 7],
      timezone: wh?.timezone || 'UTC',
    });

    setEditOfflineMinutes(typeof d.offline_alert_minutes === 'number' ? d.offline_alert_minutes : 0);
    setEditOfflineEmail(d.offline_alert_email || '');

    const ec = d.emergency_contact;
    setEditEmergency({
      enabled: Boolean(ec?.enabled),
      name: ec?.name || '',
      phone: ec?.phone || '',
      email: ec?.email || '',
      message: ec?.message || '',
    });

    if (d.drive_config) {
      setHadPriorDriveSecret(Boolean(d.drive_config.hasClientSecret || d.drive_config.clientSecret === '***'));
      setHadPriorDriveToken(Boolean(d.drive_config.hasRefreshToken || d.drive_config.refreshToken === '***'));
      setEditDrive({
        enabled: Boolean(d.drive_config.enabled),
        mode: d.drive_config.mode || 'mock',
        email: d.drive_config.email || '',
        folderId: d.drive_config.folderId || '',
        clientId: d.drive_config.clientId || '',
        clientSecret: d.drive_config.clientSecret || '',
        refreshToken: d.drive_config.refreshToken || '',
        tokenUrl: d.drive_config.tokenUrl || '',
        uploadUrl: d.drive_config.uploadUrl || '',
      });
    } else {
      setHadPriorDriveSecret(false);
      setHadPriorDriveToken(false);
      setEditDrive(null);
    }
  };

  const handleEditSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDevice) return;
    const trimmedName = editName.trim();
    if (!trimmedName) {
      setEditError('Screen name cannot be empty');
      return;
    }

    setEditSaving(true);
    setEditError('');
    try {
      let drivePayload: DriveConfigSummary | null = null;
      if (editDrive) {
        drivePayload = {
          enabled: Boolean(editDrive.enabled),
          mode: editDrive.mode || 'mock',
          email: (editDrive.email || '').trim(),
          folderId: (editDrive.folderId || '').trim(),
          clientId: (editDrive.clientId || '').trim(),
          tokenUrl: (editDrive.tokenUrl || '').trim(),
          uploadUrl: (editDrive.uploadUrl || '').trim(),
        };
        if (editDrive.clientSecret && (editDrive.clientSecret !== '***' || hadPriorDriveSecret)) {
          drivePayload.clientSecret = editDrive.clientSecret;
        }
        if (editDrive.refreshToken && (editDrive.refreshToken !== '***' || hadPriorDriveToken)) {
          drivePayload.refreshToken = editDrive.refreshToken;
        }
      }

      await updateDevice(editingDevice.id, {
        name: trimmedName,
        location: editLocation.trim(),
        playlist_id: editPlaylistId || null,
        power_on: editPowerOn ? 1 : 0,
        sound_display_settings: {
          volume: Math.max(0, Math.min(100, Number(editSoundDisplay.volume) || 0)),
          muted: Boolean(editSoundDisplay.muted),
          brightness: Math.max(0, Math.min(100, Number(editSoundDisplay.brightness) || 0)),
          orientation: editSoundDisplay.orientation || 'landscape',
        },
        network_settings: {
          mode: editNetwork.mode || 'dhcp',
          wifiSsid: (editNetwork.wifiSsid || '').trim(),
          ssid: (editNetwork.wifiSsid || '').trim(),
          ipAddress: (editNetwork.ipAddress || '').trim(),
          ip: (editNetwork.ipAddress || '').trim(),
          gateway: (editNetwork.gateway || '').trim(),
          dns: (editNetwork.dns || '').trim(),
          proxyUrl: (editNetwork.proxyUrl || '').trim(),
          proxy: (editNetwork.proxyUrl || '').trim(),
        },
        working_hours: editWorkingHours,
        offline_alert_minutes: Math.max(0, Number(editOfflineMinutes) || 0),
        offline_alert_email: editOfflineEmail.trim(),
        emergency_contact: editEmergency,
        drive_config: drivePayload,
      });

      setEditingDevice(null);
      onToast('Screen settings saved & pushed live');
      onRefresh();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Failed to update screen');
    } finally {
      setEditSaving(false);
    }
  };

  const assignPlaylist = async (deviceId: string, playlistId: string) => {
    try {
      await updateDevice(deviceId, { playlist_id: playlistId || null });
      onToast('Playlist assigned & pushed to screen');
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? `Failed: ${err.message}` : 'Failed to assign playlist');
    }
  };

  const sendCommand = async (deviceId: string, command: DeviceCommandType) => {
    setBusyId(`${deviceId}-${command}`);
    try {
      await sendDeviceCommand(deviceId, command);
      const targetLabel = deviceId === 'all' ? 'all screens' : deviceId;
      if (command === 'reload') onToast(`Reload command sent to ${targetLabel}`);
      else if (command === 'apk-update') onToast(`APK update check sent to ${targetLabel}`);
      else if (command === 'power-off') onToast(`Screen turned OFF (${targetLabel})`);
      else if (command === 'power-on') onToast(`Screen turned ON (${targetLabel})`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? `Command failed: ${err.message}` : 'Command failed');
    } finally {
      setTimeout(() => setBusyId(null), 400);
    }
  };

  const handleCheckOfflineAlerts = async () => {
    setCheckingAlerts(true);
    try {
      const res = await triggerOfflineAlertsCheck();
      onToast(
        `Offline check complete: ${res.sent.length} alert${res.sent.length === 1 ? '' : 's'} sent (${res.evaluated ?? 0} evaluated)`
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? `Alert check failed: ${err.message}` : 'Alert check failed');
    } finally {
      setCheckingAlerts(false);
    }
  };

  const deleteDevice = async (deviceId: string) => {
    if (!confirm(`Remove screen "${deviceId}"?`)) return;
    try {
      await apiDeleteDevice(deviceId);
      onToast('Screen removed');
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? `Remove failed: ${err.message}` : 'Remove failed');
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return devices
      .filter((d) => {
        if (statusFilter === 'online') return Boolean(d.online);
        if (statusFilter === 'offline') return !d.online;
        if (statusFilter === 'registered') return Number(d.registered) === 1;
        if (statusFilter === 'unregistered') return Number(d.registered) !== 1;
        return true;
      })
      .filter((d) => {
        if (!q) return true;
        return (
          d.name.toLowerCase().includes(q) ||
          d.id.toLowerCase().includes(q) ||
          (d.location || '').toLowerCase().includes(q) ||
          (d.registration_code || '').toLowerCase().includes(q) ||
          (d.ip_address || '').toLowerCase().includes(q)
        );
      });
  }, [devices, search, statusFilter]);

  const onlineCount = devices.filter((d) => d.online).length;
  const registeredCount = devices.filter((d) => Number(d.registered) === 1).length;
  const unregisteredCount = devices.length - registeredCount;

  const toggleWorkingDay = (day: number) => {
    setEditWorkingHours((wh) => {
      const has = wh.days.includes(day);
      const nextDays = has ? wh.days.filter((d) => d !== day) : [...wh.days, day].sort((a, b) => a - b);
      return { ...wh, days: nextDays };
    });
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">Screens</h1>
          <p className="text-sm text-slate-500 dark:text-zinc-400">
            Pair TVs by registration code, control power/network/display/working hours, monitor telemetry, and configure offline alerts.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleCheckOfflineAlerts}
            disabled={checkingAlerts}
            data-testid="screens-check-alerts-btn"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <Bell className="h-3.5 w-3.5 text-amber-500" />
            {checkingAlerts ? 'Checking Alerts...' : 'Check Offline Alerts'}
          </button>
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
            onClick={() => openPairModal('')}
            data-testid="screens-add-btn"
            className="inline-flex items-center gap-2 rounded-lg bg-orange-500 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-orange-600"
          >
            <Plus className="h-4 w-4" />
            Add / Pair Screen
          </button>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: `All (${devices.length})` },
              { id: 'online', label: `Online (${onlineCount})` },
              { id: 'offline', label: `Offline (${devices.length - onlineCount})` },
              { id: 'registered', label: `Registered (${registeredCount})` },
              { id: 'unregistered', label: `Unregistered (${unregisteredCount})` },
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
              placeholder="Search screens or codes..."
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
            Install the TV APK to obtain a registration code, then click "Add / Pair Screen" to link it.
          </p>
        </div>
      )}

      {/* Table View */}
      {viewMode === 'table' && filtered.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500 uppercase dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400">
              <tr>
                <th className="px-5 py-3.5">Screen</th>
                <th className="px-4 py-3.5">Status / Pairing</th>
                <th className="px-4 py-3.5">Assigned Playlist</th>
                <th className="px-4 py-3.5">Telemetry & Info</th>
                <th className="px-4 py-3.5">Software / Hardware</th>
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
              {filtered.map((d) => {
                const isRegistered = Number(d.registered) === 1;
                const isPoweredOn = d.power_on !== 0;
                return (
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
                            {d.ip_address ? ` · ${d.ip_address}` : ''}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="flex flex-wrap items-center gap-1.5">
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
                        {isRegistered ? (
                          <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                            Registered
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => openPairModal(d.registration_code || '')}
                            className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700 hover:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-300"
                            title="Pair this screen using its registration code"
                          >
                            <KeyRound className="h-3 w-3" />
                            Unpaired{d.registration_code ? ` (${d.registration_code})` : ''}
                          </button>
                        )}
                        {!isPoweredOn && (
                          <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
                            Power Off
                          </span>
                        )}
                      </div>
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
                      <div className="font-medium text-slate-700 dark:text-zinc-200">
                        {d.resolution || '—'} · {d.orientation || d.sound_display_settings?.orientation || 'landscape'}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        RAM: {formatMb(d.ram_free_mb, d.ram_total_mb)} · Storage: {formatMb(d.storage_free_mb, d.storage_total_mb)}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Uptime: {formatUptime(d.uptime_sec)}
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-xs">
                      <div className="font-mono text-slate-700 dark:text-zinc-300">
                        {d.software_version || `v${d.version_name} (${d.version_code})`}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        HW: {d.hardware_version || '—'}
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
                          onClick={() => openEdit(d, 'general')}
                          data-testid={`screen-edit-${d.id}`}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800 dark:hover:text-white"
                          title="Screen settings & details"
                        >
                          <Edit3 className="h-4 w-4" />
                        </button>
                        <button
                          onClick={() => sendCommand(d.id, isPoweredOn ? 'power-off' : 'power-on')}
                          data-testid={`screen-power-${d.id}`}
                          className={`rounded-lg p-1.5 ${
                            isPoweredOn
                              ? 'text-emerald-600 hover:bg-rose-50 hover:text-rose-600 dark:text-emerald-400 dark:hover:bg-rose-500/10'
                              : 'text-rose-500 hover:bg-emerald-50 hover:text-emerald-600 dark:hover:bg-emerald-500/10'
                          }`}
                          title={isPoweredOn ? 'Turn screen off' : 'Turn screen on'}
                        >
                          <Power className="h-4 w-4" />
                        </button>
                        <button
                          onClick={() => sendCommand(d.id, 'reload')}
                          data-testid={`screen-reload-${d.id}`}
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
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Cards View */}
      {viewMode === 'cards' && filtered.length > 0 && (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((d) => {
            const isRegistered = Number(d.registered) === 1;
            const isPoweredOn = d.power_on !== 0;
            return (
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
                    <div className="flex flex-col items-end gap-1">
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
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          isRegistered
                            ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300'
                            : 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                        }`}
                      >
                        {isRegistered ? 'Registered' : `Unpaired (${d.registration_code || 'NO CODE'})`}
                      </span>
                      {!isPoweredOn && (
                        <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
                          Power Off
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 space-y-1 text-xs text-slate-500 dark:text-zinc-400">
                    <div>
                      Location: <span className="text-slate-800 dark:text-zinc-200">{d.location || '—'}</span>
                    </div>
                    <div>
                      Resolution / Orientation:{' '}
                      <span className="text-slate-800 dark:text-zinc-200">
                        {d.resolution || '—'} ({d.orientation || d.sound_display_settings?.orientation || 'landscape'})
                      </span>
                    </div>
                    <div>
                      RAM: <span className="text-slate-800 dark:text-zinc-200">{formatMb(d.ram_free_mb, d.ram_total_mb)}</span> ·
                      Storage: <span className="text-slate-800 dark:text-zinc-200">{formatMb(d.storage_free_mb, d.storage_total_mb)}</span>
                    </div>
                    <div>
                      Uptime: <span className="text-slate-800 dark:text-zinc-200">{formatUptime(d.uptime_sec)}</span> ·
                      SW: <span className="font-mono text-slate-800 dark:text-zinc-200">{d.software_version || `v${d.version_name}`}</span> ·
                      HW: <span className="text-slate-800 dark:text-zinc-200">{d.hardware_version || '—'}</span>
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
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      onClick={() => openEdit(d, 'general')}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      Settings
                    </button>
                    <button
                      onClick={() => sendCommand(d.id, isPoweredOn ? 'power-off' : 'power-on')}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <Power className="h-3.5 w-3.5" />
                      {isPoweredOn ? 'Power Off' : 'Power On'}
                    </button>
                    <button
                      onClick={() => sendCommand(d.id, 'reload')}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${busyId === `${d.id}-reload` ? 'animate-spin' : ''}`} />
                      Reload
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
            );
          })}
        </div>
      )}

      {/* Add / Pair Screen Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-zinc-800">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Add / Pair TV Screen</h3>
              <button
                onClick={() => setShowAddModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex border-b border-slate-100 px-5 dark:border-zinc-800">
              <button
                type="button"
                onClick={() => {
                  setAddMode('code');
                  setAddError('');
                }}
                className={`border-b-2 px-4 py-2.5 text-xs font-semibold ${
                  addMode === 'code'
                    ? 'border-orange-500 text-orange-600 dark:text-orange-400'
                    : 'border-transparent text-slate-500 hover:text-slate-700 dark:text-zinc-400'
                }`}
              >
                Pair TV by Code
              </button>
              <button
                type="button"
                onClick={() => {
                  setAddMode('id');
                  setAddError('');
                }}
                className={`border-b-2 px-4 py-2.5 text-xs font-semibold ${
                  addMode === 'id'
                    ? 'border-orange-500 text-orange-600 dark:text-orange-400'
                    : 'border-transparent text-slate-500 hover:text-slate-700 dark:text-zinc-400'
                }`}
              >
                Pre-register by ID
              </button>
            </div>

            <form onSubmit={handleAdd} className="space-y-4 p-5">
              {addError && (
                <div
                  data-testid="add-screen-error"
                  className="flex items-start gap-2 rounded-lg bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700 dark:bg-rose-500/15 dark:text-rose-300"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{addError}</span>
                </div>
              )}

              {addMode === 'code' ? (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                    TV Registration Code
                  </label>
                  <input
                    value={regCode}
                    onChange={(e) => setRegCode(e.target.value.toUpperCase())}
                    placeholder="e.g. AD7K9P"
                    data-testid="pair-code-input"
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm tracking-widest uppercase text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                    required
                  />
                  <p className="mt-1 text-[11px] text-slate-400">
                    Enter the 6–8 character code displayed on the unpaired TV APK screen.
                  </p>
                </div>
              ) : (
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
              )}

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                  Screen Name {addMode === 'code' ? '(optional)' : ''}
                </label>
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Main Lobby TV"
                  data-testid="add-screen-name-input"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                  required={addMode === 'id'}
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
                  data-testid="add-screen-location-input"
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
                  disabled={addSubmitting}
                  data-testid="add-screen-submit-btn"
                  className="rounded-lg bg-orange-500 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-600 disabled:opacity-50"
                >
                  {addSubmitting ? 'Saving...' : addMode === 'code' ? 'Pair & Save Screen' : 'Add Screen'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Tabbed Screen Settings & Device Details Modal */}
      {editingDevice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-zinc-800">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Screen Settings — {editingDevice.name}
                </h3>
                <p className="font-mono text-xs text-slate-400">{editingDevice.id}</p>
              </div>
              <button
                onClick={() => setEditingDevice(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex flex-wrap border-b border-slate-100 px-5 dark:border-zinc-800">
              {(
                [
                  { id: 'general', label: 'General & Power' },
                  { id: 'display', label: 'Sound & Display' },
                  { id: 'network', label: 'Network & Hours' },
                  { id: 'alerts', label: 'Alerts & Emergency' },
                  { id: 'drive', label: 'Google Drive' },
                  { id: 'details', label: 'Device Details' },
                ] as { id: EditTab; label: string }[]
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setEditTab(t.id)}
                  data-testid={`screen-tab-${t.id}`}
                  className={`border-b-2 px-3 py-2.5 text-xs font-semibold transition ${
                    editTab === t.id
                      ? 'border-orange-500 text-orange-600 dark:text-orange-400'
                      : 'border-transparent text-slate-500 hover:text-slate-700 dark:text-zinc-400'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <form onSubmit={handleEditSave} className="max-h-[75vh] space-y-4 overflow-y-auto p-5">
              {editError && (
                <div className="flex items-start gap-2 rounded-lg bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{editError}</span>
                </div>
              )}

              {editTab === 'general' && (
                <div className="space-y-4">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                      Display Name
                    </label>
                    <input
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      data-testid="edit-screen-name-input"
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
                      data-testid="edit-screen-location-input"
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
                  <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-zinc-700 dark:bg-zinc-950">
                    <div>
                      <div className="text-xs font-semibold text-slate-800 dark:text-zinc-200">Screen Power State</div>
                      <div className="text-[11px] text-slate-400">Turn screen display output on or off remotely</div>
                    </div>
                    <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-zinc-200">
                      <input
                        type="checkbox"
                        checked={editPowerOn}
                        onChange={(e) => setEditPowerOn(e.target.checked)}
                      />
                      {editPowerOn ? 'Power ON' : 'Power OFF'}
                    </label>
                  </div>
                </div>
              )}

              {editTab === 'display' && (
                <div className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                        Volume ({editSoundDisplay.volume}%)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={editSoundDisplay.volume}
                        onChange={(e) =>
                          setEditSoundDisplay((s) => ({ ...s, volume: Number(e.target.value) }))
                        }
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                        Brightness ({editSoundDisplay.brightness}%)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={editSoundDisplay.brightness}
                        onChange={(e) =>
                          setEditSoundDisplay((s) => ({ ...s, brightness: Number(e.target.value) }))
                        }
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                      Display Orientation
                    </label>
                    <select
                      value={editSoundDisplay.orientation}
                      onChange={(e) =>
                        setEditSoundDisplay((s) => ({ ...s, orientation: e.target.value }))
                      }
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                    >
                      {ALLOWED_ORIENTATIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-zinc-200">
                    <input
                      type="checkbox"
                      checked={editSoundDisplay.muted}
                      onChange={(e) => setEditSoundDisplay((s) => ({ ...s, muted: e.target.checked }))}
                    />
                    Mute all audio output on TV
                  </label>
                </div>
              )}

              {editTab === 'network' && (
                <div className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                        Network Mode
                      </label>
                      <select
                        value={editNetwork.mode || 'dhcp'}
                        onChange={(e) => setEditNetwork((n) => ({ ...n, mode: e.target.value }))}
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                      >
                        <option value="dhcp">DHCP (Automatic)</option>
                        <option value="static">Static IP</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                        Wi-Fi SSID
                      </label>
                      <input
                        value={editNetwork.wifiSsid || ''}
                        onChange={(e) => setEditNetwork((n) => ({ ...n, wifiSsid: e.target.value }))}
                        placeholder="Corporate-Signage-WiFi"
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                        IP Address
                      </label>
                      <input
                        value={editNetwork.ipAddress || ''}
                        onChange={(e) => setEditNetwork((n) => ({ ...n, ipAddress: e.target.value }))}
                        placeholder="192.168.1.50"
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                        Gateway
                      </label>
                      <input
                        value={editNetwork.gateway || ''}
                        onChange={(e) => setEditNetwork((n) => ({ ...n, gateway: e.target.value }))}
                        placeholder="192.168.1.1"
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                        DNS Server
                      </label>
                      <input
                        value={editNetwork.dns || ''}
                        onChange={(e) => setEditNetwork((n) => ({ ...n, dns: e.target.value }))}
                        placeholder="8.8.8.8"
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                        Proxy URL
                      </label>
                      <input
                        value={editNetwork.proxyUrl || ''}
                        onChange={(e) => setEditNetwork((n) => ({ ...n, proxyUrl: e.target.value }))}
                        placeholder="http://proxy.local:8080"
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                      />
                    </div>
                  </div>

                  <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-zinc-700 dark:bg-zinc-950">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-800 dark:text-zinc-200">
                        Working Hours Schedule
                      </span>
                      <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-zinc-300">
                        <input
                          type="checkbox"
                          checked={editWorkingHours.enabled}
                          onChange={(e) =>
                            setEditWorkingHours((wh) => ({ ...wh, enabled: e.target.checked }))
                          }
                        />
                        Enable Schedule
                      </label>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-3">
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-slate-500">Start Time</label>
                        <input
                          type="time"
                          value={editWorkingHours.start}
                          onChange={(e) =>
                            setEditWorkingHours((wh) => ({ ...wh, start: e.target.value }))
                          }
                          className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-slate-500">End Time</label>
                        <input
                          type="time"
                          value={editWorkingHours.end}
                          onChange={(e) =>
                            setEditWorkingHours((wh) => ({ ...wh, end: e.target.value }))
                          }
                          className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-slate-500">Timezone</label>
                        <input
                          value={editWorkingHours.timezone}
                          onChange={(e) =>
                            setEditWorkingHours((wh) => ({ ...wh, timezone: e.target.value }))
                          }
                          placeholder="UTC or Asia/Kuala_Lumpur"
                          className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {WEEKDAYS.map((w) => {
                        const activeDay = editWorkingHours.days.includes(w.day);
                        return (
                          <button
                            key={w.day}
                            type="button"
                            onClick={() => toggleWorkingDay(w.day)}
                            className={`rounded px-2.5 py-1 text-[11px] font-semibold ${
                              activeDay
                                ? 'bg-orange-500 text-white'
                                : 'bg-white text-slate-500 border border-slate-200 dark:bg-zinc-900 dark:border-zinc-700'
                            }`}
                          >
                            {w.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {editTab === 'alerts' && (
                <div className="space-y-4">
                  <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-zinc-700 dark:bg-zinc-950">
                    <div className="text-xs font-bold text-slate-800 dark:text-zinc-200">
                      Offline Email Notifications
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                          Alert After Offline (minutes, 0 = disabled)
                        </label>
                        <input
                          type="number"
                          min={0}
                          value={editOfflineMinutes}
                          onChange={(e) => setEditOfflineMinutes(Number(e.target.value))}
                          data-testid="edit-offline-minutes-input"
                          className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                          Notification Email
                        </label>
                        <input
                          type="email"
                          value={editOfflineEmail}
                          onChange={(e) => setEditOfflineEmail(e.target.value)}
                          placeholder="ops@company.com"
                          data-testid="edit-offline-email-input"
                          className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-white"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-zinc-700 dark:bg-zinc-950">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-800 dark:text-zinc-200">
                        Emergency Contact (Cached Locally on TV)
                      </span>
                      <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-zinc-300">
                        <input
                          type="checkbox"
                          checked={editEmergency.enabled}
                          onChange={(e) =>
                            setEditEmergency((ec) => ({ ...ec, enabled: e.target.checked }))
                          }
                        />
                        Enable Emergency Display
                      </label>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-3">
                      <input
                        value={editEmergency.name}
                        onChange={(e) => setEditEmergency((ec) => ({ ...ec, name: e.target.value }))}
                        placeholder="Contact Name"
                        data-testid="edit-emergency-name-input"
                        className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                      />
                      <input
                        value={editEmergency.phone}
                        onChange={(e) => setEditEmergency((ec) => ({ ...ec, phone: e.target.value }))}
                        placeholder="Phone Number"
                        data-testid="edit-emergency-phone-input"
                        className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                      />
                      <input
                        value={editEmergency.email}
                        onChange={(e) => setEditEmergency((ec) => ({ ...ec, email: e.target.value }))}
                        placeholder="Email Address"
                        className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                      />
                    </div>
                    <textarea
                      rows={2}
                      value={editEmergency.message}
                      onChange={(e) => setEditEmergency((ec) => ({ ...ec, message: e.target.value }))}
                      placeholder="Message shown on TV if the admin panel becomes unreachable..."
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                    />
                  </div>
                </div>
              )}

              {editTab === 'drive' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-zinc-200">
                      <HardDrive className="h-4 w-4 text-sky-500" />
                      Per-Screen Google Drive Account
                    </div>
                    {editDrive ? (
                      <button
                        type="button"
                        onClick={() => setEditDrive(null)}
                        className="text-xs font-semibold text-rose-600 hover:underline"
                      >
                        Clear Screen Drive (Use Standard Fallback)
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          setEditDrive({
                            enabled: true,
                            mode: 'mock',
                            email: '',
                            folderId: '',
                            clientId: '',
                            clientSecret: '',
                            refreshToken: '',
                          })
                        }
                        className="rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-600"
                      >
                        Configure Screen Drive
                      </button>
                    )}
                  </div>

                  {!editDrive ? (
                    <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-400 dark:border-zinc-700">
                      No per-screen Google Drive configured. Media uploaded for this screen will fall back to the Standard Google Drive account.
                    </div>
                  ) : (
                    <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-zinc-700 dark:bg-zinc-950">
                      <div className="flex items-center justify-between">
                        <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-zinc-200">
                          <input
                            type="checkbox"
                            checked={Boolean(editDrive.enabled)}
                            onChange={(e) =>
                              setEditDrive((d) => (d ? { ...d, enabled: e.target.checked } : d))
                            }
                          />
                          Enabled
                        </label>
                        <select
                          value={editDrive.mode || 'mock'}
                          onChange={(e) =>
                            setEditDrive((d) => (d ? { ...d, mode: e.target.value } : d))
                          }
                          className="rounded border border-slate-200 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                        >
                          <option value="mock">Mock / Test Mode</option>
                          <option value="oauth">Google OAuth2 Mode</option>
                        </select>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <input
                          value={editDrive.email || ''}
                          onChange={(e) =>
                            setEditDrive((d) => (d ? { ...d, email: e.target.value } : d))
                          }
                          placeholder="Drive Email"
                          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                        />
                        <input
                          value={editDrive.folderId || ''}
                          onChange={(e) =>
                            setEditDrive((d) => (d ? { ...d, folderId: e.target.value } : d))
                          }
                          placeholder="Folder ID"
                          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                        />
                        <input
                          value={editDrive.clientId || ''}
                          onChange={(e) =>
                            setEditDrive((d) => (d ? { ...d, clientId: e.target.value } : d))
                          }
                          placeholder="OAuth Client ID"
                          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                        />
                        <input
                          type="password"
                          value={editDrive.clientSecret || ''}
                          onChange={(e) =>
                            setEditDrive((d) => (d ? { ...d, clientSecret: e.target.value } : d))
                          }
                          placeholder="Client Secret"
                          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                        />
                        <input
                          type="password"
                          value={editDrive.refreshToken || ''}
                          onChange={(e) =>
                            setEditDrive((d) => (d ? { ...d, refreshToken: e.target.value } : d))
                          }
                          placeholder="Refresh Token"
                          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-900 sm:col-span-2"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {editTab === 'details' && (
                <div
                  data-testid="device-details-panel"
                  className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs dark:border-zinc-700 dark:bg-zinc-950 sm:grid-cols-2"
                >
                  <div className="flex items-center gap-2 font-bold text-slate-800 dark:text-zinc-200 sm:col-span-2">
                    <Cpu className="h-4 w-4 text-orange-500" />
                    Device Telemetry & Hardware Details
                  </div>
                  <div>
                    <span className="text-slate-400">Screen ID:</span>{' '}
                    <span className="font-mono font-semibold text-slate-800 dark:text-zinc-200">{editingDevice.id}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">Registration:</span>{' '}
                    <span className="font-semibold text-slate-800 dark:text-zinc-200">
                      {Number(editingDevice.registered) === 1
                        ? 'Registered'
                        : `Unpaired (${editingDevice.registration_code || '—'})`}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400">IP Address:</span>{' '}
                    <span className="font-mono text-slate-800 dark:text-zinc-200">{editingDevice.ip_address || '—'}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">RAM:</span>{' '}
                    <span className="font-semibold text-slate-800 dark:text-zinc-200">
                      {formatMb(editingDevice.ram_free_mb, editingDevice.ram_total_mb)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400">Storage:</span>{' '}
                    <span className="font-semibold text-slate-800 dark:text-zinc-200">
                      {formatMb(editingDevice.storage_free_mb, editingDevice.storage_total_mb)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400">Uptime:</span>{' '}
                    <span className="font-semibold text-slate-800 dark:text-zinc-200">
                      {formatUptime(editingDevice.uptime_sec)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400">Software Version:</span>{' '}
                    <span className="font-mono text-slate-800 dark:text-zinc-200">
                      {editingDevice.software_version || `v${editingDevice.version_name} (${editingDevice.version_code})`}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400">Screen Resolution:</span>{' '}
                    <span className="font-semibold text-slate-800 dark:text-zinc-200">
                      {editingDevice.resolution || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400">Orientation:</span>{' '}
                    <span className="font-semibold text-slate-800 dark:text-zinc-200">
                      {editingDevice.orientation || editingDevice.sound_display_settings?.orientation || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400">Hardware Version:</span>{' '}
                    <span className="font-semibold text-slate-800 dark:text-zinc-200">
                      {editingDevice.hardware_version || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400">Device Owner:</span>{' '}
                    <span className="font-semibold text-slate-800 dark:text-zinc-200">
                      {editingDevice.is_device_owner ? 'Yes' : 'No'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400">Last Seen:</span>{' '}
                    <span className="font-semibold text-slate-800 dark:text-zinc-200">
                      {editingDevice.last_seen ? new Date(editingDevice.last_seen).toLocaleString() : 'Never'}
                    </span>
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 border-t border-slate-100 pt-3 dark:border-zinc-800">
                <button
                  type="button"
                  onClick={() => setEditingDevice(null)}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editSaving}
                  data-testid="edit-screen-save-btn"
                  className="rounded-lg bg-orange-500 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-600 disabled:opacity-50"
                >
                  {editSaving ? 'Saving...' : 'Save Settings'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
