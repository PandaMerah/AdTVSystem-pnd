import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AndroidKioskBridge,
  EmergencyContact,
  PlayerConfig,
  PlayerRevision,
  PlaylistItem,
  TelemetryPayload,
  WorkingHoursConfig,
} from '../types';

declare global {
  interface Window {
    AndroidKiosk?: AndroidKioskBridge;
  }
}

function parseTimeMinutes(hhmm?: string): number | null {
  if (!hhmm || typeof hhmm !== 'string') return null;
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return null;
  }
  return h * 60 + min;
}

const WEEKDAY_MAP: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

export function isWithinWorkingHours(
  workingHours?: WorkingHoursConfig | null,
  nowDate: Date = new Date()
): boolean {
  if (!workingHours || !workingHours.enabled) return true;
  if (Array.isArray(workingHours.days) && workingHours.days.length === 0) return false;
  const startMin = parseTimeMinutes(workingHours.start) ?? 8 * 60;
  const endMin = parseTimeMinutes(workingHours.end) ?? 22 * 60;

  let tz = workingHours.timezone || 'UTC';
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(nowDate);
  } catch {
    tz = 'UTC';
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(nowDate);
  }

  const weekdayStr = parts.find((p) => p.type === 'weekday')?.value || 'Mon';
  const hourStr = parts.find((p) => p.type === 'hour')?.value || '00';
  const minStr = parts.find((p) => p.type === 'minute')?.value || '00';
  const todayIso = WEEKDAY_MAP[weekdayStr] || 1;
  const yesterdayIso = todayIso === 1 ? 7 : todayIso - 1;
  const currentMin = (Number(hourStr) % 24) * 60 + Number(minStr);

  const days = Array.isArray(workingHours.days) ? workingHours.days : [1, 2, 3, 4, 5, 6, 7];
  if (days.length === 0) return false;

  if (startMin === endMin) return days.includes(todayIso);
  if (startMin < endMin) {
    return days.includes(todayIso) && currentMin >= startMin && currentMin < endMin;
  }
  // Overnight window (e.g. 22:00 - 06:00)
  return (
    (currentMin >= startMin && days.includes(todayIso)) ||
    (currentMin < endMin && days.includes(yesterdayIso))
  );
}

function withYouTubeAutoplay(rawUrl: string, muted: boolean): string {
  try {
    const u = new URL(rawUrl, 'https://www.youtube.com');
    if (!u.searchParams.has('autoplay')) u.searchParams.set('autoplay', '1');
    if (!u.searchParams.has('mute')) u.searchParams.set('mute', muted ? '1' : '0');
    if (!u.searchParams.has('playsinline')) u.searchParams.set('playsinline', '1');
    if (!u.searchParams.has('rel')) u.searchParams.set('rel', '0');
    return u.toString();
  } catch {
    return rawUrl;
  }
}

function resolveDeviceId(paramId?: string): string {
  if (paramId) return paramId;
  const qs = new URLSearchParams(window.location.search).get('deviceId');
  if (qs) return qs;
  try {
    const androidId = window.AndroidKiosk?.getDeviceId?.();
    if (androidId) return androidId;
  } catch {
    // ignore
  }
  const saved = localStorage.getItem('adtv_browser_device_id');
  if (saved) return saved;
  const generated = `tv-web-${Math.random().toString(36).slice(2, 7)}`;
  localStorage.setItem('adtv_browser_device_id', generated);
  return generated;
}

function readCachedEmergencyContact(
  emergencyCacheKey: string,
  configCacheKey: string
): EmergencyContact | null {
  try {
    const rawEc = localStorage.getItem(emergencyCacheKey);
    if (rawEc) return JSON.parse(rawEc) as EmergencyContact;
  } catch {
    // ignore
  }
  try {
    const rawCfg = localStorage.getItem(configCacheKey);
    if (rawCfg) {
      const parsed = JSON.parse(rawCfg) as PlayerConfig;
      return parsed.emergencyContact || parsed.device?.emergency_contact || null;
    }
  } catch {
    // ignore
  }
  return null;
}

export function PlayerPage({ deviceIdParam }: { deviceIdParam?: string }) {
  const deviceId = useMemo(() => resolveDeviceId(deviceIdParam), [deviceIdParam]);
  const cacheKey = `adtv_cached_config_${deviceId}`;
  const emergencyCacheKey = `adtv_emergency_contact_${deviceId}`;

  const [config, setConfig] = useState<PlayerConfig | null>(() => {
    try {
      const cached = localStorage.getItem(cacheKey);
      return cached ? JSON.parse(cached) : null;
    } catch {
      return null;
    }
  });
  const [slideIndex, setSlideIndex] = useState(0);
  const [clock, setClock] = useState(() => new Date());
  const [sseStatus, setSseStatus] = useState<'connecting' | 'live' | 'offline'>('connecting');
  const [panelUnreachable, setPanelUnreachable] = useState(false);

  const currentSlideTitleRef = useRef('');
  const lastReloadAtRef = useRef<number>(0);
  const lastApkCheckAtRef = useRef<number>(0);
  const commandBaselineSetRef = useRef<boolean>(false);
  const registeredRef = useRef<boolean | null>(null);
  const configRef = useRef<PlayerConfig | null>(config);
  const playlistIdRef = useRef<string | null>(null);
  const revisionRef = useRef<string>('');
  const settingsRevisionRef = useRef<number>(0);
  const powerOnRef = useRef<boolean>(true);
  const consecutiveFailuresRef = useRef<number>(0);

  const fetchConfig = async () => {
    try {
      const res = await fetch(`/api/player/${encodeURIComponent(deviceId)}`);
      if (!res.ok) {
        consecutiveFailuresRef.current += 1;
        if (consecutiveFailuresRef.current >= 2) setPanelUnreachable(true);
        return;
      }
      const data: PlayerConfig = await res.json();
      consecutiveFailuresRef.current = 0;
      setPanelUnreachable(false);
      configRef.current = data;
      setConfig(data);

      const isReg = Boolean(data.registered ?? (data.device?.registered === 1));
      const regCode = data.registrationCode || data.device?.registration_code || '';
      const powerOn = data.device?.power_on !== 0;

      registeredRef.current = isReg;
      playlistIdRef.current = data.device?.playlist_id || data.playlist?.id || null;
      revisionRef.current = data.playlist?.revision || '';
      settingsRevisionRef.current = data.device?.settings_revision ?? 0;
      powerOnRef.current = powerOn;

      if (data.device) {
        const reloadAt = Number(data.device.reload_at || 0);
        const apkCheckAt = Number(data.device.apk_check_at || 0);
        if (!commandBaselineSetRef.current) {
          lastReloadAtRef.current = reloadAt;
          lastApkCheckAtRef.current = apkCheckAt;
          commandBaselineSetRef.current = true;
        } else {
          if (reloadAt > lastReloadAtRef.current) lastReloadAtRef.current = reloadAt;
          if (apkCheckAt > lastApkCheckAtRef.current) lastApkCheckAtRef.current = apkCheckAt;
        }
      }

      try {
        localStorage.setItem(cacheKey, JSON.stringify(data));
      } catch {
        // ignore storage quota errors
      }

      const ec: EmergencyContact = data.emergencyContact ||
        data.device?.emergency_contact || {
          enabled: false,
          name: '',
          phone: '',
          email: '',
          message: '',
        };
      try {
        localStorage.setItem(emergencyCacheKey, JSON.stringify(ec));
      } catch {
        // ignore
      }

      try {
        window.AndroidKiosk?.onRegistrationStateChanged?.(isReg, regCode);
      } catch {
        // ignore
      }
      try {
        window.AndroidKiosk?.saveEmergencyContact?.(JSON.stringify(ec));
      } catch {
        // ignore
      }
      try {
        window.AndroidKiosk?.applyDeviceSettings?.(
          JSON.stringify({
            powerOn,
            power_on: powerOn ? 1 : 0,
            sound_display_settings: data.device?.sound_display_settings,
            working_hours: data.device?.working_hours,
            network_settings: data.device?.network_settings,
          })
        );
      } catch {
        // ignore
      }
    } catch {
      consecutiveFailuresRef.current += 1;
      if (consecutiveFailuresRef.current >= 2) {
        setPanelUnreachable(true);
      }
    }
  };

  useEffect(() => {
    fetchConfig();
    const poll = setInterval(async () => {
      try {
        const res = await fetch(`/api/player/${encodeURIComponent(deviceId)}/revision`);
        if (!res.ok) {
          consecutiveFailuresRef.current += 1;
          if (consecutiveFailuresRef.current >= 2) setPanelUnreachable(true);
          return;
        }
        const rev: PlayerRevision = await res.json();
        consecutiveFailuresRef.current = 0;
        setPanelUnreachable(false);

        if (!commandBaselineSetRef.current) {
          lastReloadAtRef.current = rev.reloadAt || 0;
          lastApkCheckAtRef.current = rev.apkCheckAt || 0;
          commandBaselineSetRef.current = true;
        } else {
          if (rev.reloadAt && rev.reloadAt > lastReloadAtRef.current) {
            lastReloadAtRef.current = rev.reloadAt;
            window.location.reload();
            return;
          }
          if (rev.apkCheckAt && rev.apkCheckAt > lastApkCheckAtRef.current) {
            lastApkCheckAtRef.current = rev.apkCheckAt;
            try {
              window.AndroidKiosk?.checkForUpdate?.();
            } catch {
              // ignore
            }
          }
        }

        const needsRefresh =
          registeredRef.current === null ||
          !configRef.current ||
          rev.registered !== registeredRef.current ||
          rev.playlistId !== playlistIdRef.current ||
          (rev.revision && rev.revision !== revisionRef.current) ||
          rev.settingsRevision !== settingsRevisionRef.current ||
          rev.powerOn !== powerOnRef.current;

        if (needsRefresh) {
          fetchConfig();
        }
      } catch {
        consecutiveFailuresRef.current += 1;
        if (consecutiveFailuresRef.current >= 2) {
          setPanelUnreachable(true);
        }
      }
    }, 4000);
    return () => clearInterval(poll);
  }, [deviceId]);

  // SSE instant updates
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const es = new EventSource(`/api/events?deviceId=${encodeURIComponent(deviceId)}`);
    es.addEventListener('connected', () => setSseStatus('live'));
    es.addEventListener('registered', () => {
      fetchConfig();
    });
    es.addEventListener('config-updated', () => {
      fetchConfig();
    });
    es.addEventListener('playlist-updated', () => {
      fetchConfig();
    });
    es.addEventListener('power-off', () => {
      powerOnRef.current = false;
      setConfig((prev) =>
        prev ? { ...prev, device: { ...prev.device, power_on: 0 } } : prev
      );
      fetchConfig();
    });
    es.addEventListener('power-on', () => {
      powerOnRef.current = true;
      setConfig((prev) =>
        prev ? { ...prev, device: { ...prev.device, power_on: 1 } } : prev
      );
      fetchConfig();
    });
    es.addEventListener('reload', () => {
      window.location.reload();
    });
    es.addEventListener('apk-update', () => {
      try {
        window.AndroidKiosk?.checkForUpdate?.();
      } catch {
        // ignore in browser
      }
    });
    es.onerror = () => setSseStatus('offline');
    return () => es.close();
  }, [deviceId]);

  // Clock tick
  useEffect(() => {
    const t = setInterval(() => setClock(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  const isRegistered = config ? Boolean(config.registered ?? (config.device?.registered === 1)) : false;
  const registrationCode = config?.registrationCode || config?.device?.registration_code || '';
  const isPowerOff = config?.device?.power_on === 0;
  const withinWorkingHours = isWithinWorkingHours(config?.device?.working_hours, clock);
  const inStandbyBlackout = Boolean(config && (isPowerOff || (isRegistered && !withinWorkingHours)));

  const items: PlaylistItem[] = config?.playlist?.items || [];
  const safeIndex = items.length > 0 ? slideIndex % items.length : 0;
  const currentItem = items[safeIndex] || null;
  currentSlideTitleRef.current = currentItem?.title || '';

  // Slide timer (paused during unpaired/blackout/offline)
  useEffect(() => {
    if (!isRegistered || inStandbyBlackout || panelUnreachable || items.length <= 1 || !currentItem) {
      return;
    }
    const ms = Math.max(2, currentItem.duration_sec || 10) * 1000;
    const timer = setTimeout(() => {
      setSlideIndex((i) => (i + 1) % items.length);
    }, ms);
    return () => clearTimeout(timer);
  }, [isRegistered, inStandbyBlackout, panelUnreachable, safeIndex, items.length, currentItem?.id, currentItem?.duration_sec]);

  // Heartbeat with full AndroidKiosk telemetry
  useEffect(() => {
    const sendHeartbeat = () => {
      let versionCode = 0;
      let versionName = 'web-browser';
      let isDeviceOwner = false;
      let telemetry: TelemetryPayload = {};
      try {
        if (window.AndroidKiosk) {
          versionCode = window.AndroidKiosk.getVersionCode();
          versionName = window.AndroidKiosk.getVersionName();
          isDeviceOwner = window.AndroidKiosk.isDeviceOwner();
          const rawTelemetry = window.AndroidKiosk.getTelemetryJson?.();
          if (rawTelemetry) {
            telemetry = JSON.parse(rawTelemetry) as TelemetryPayload;
          }
        }
      } catch {
        // ignore bridge parse errors
      }
      const fallbackResolution = `${window.innerWidth}x${window.innerHeight}`;
      const fallbackOrientation =
        window.innerWidth >= window.innerHeight ? 'landscape' : 'portrait';

      fetch(`/api/devices/${encodeURIComponent(deviceId)}/heartbeat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          versionCode,
          versionName,
          isDeviceOwner,
          resolution: telemetry.resolution || fallbackResolution,
          orientation: telemetry.orientation || fallbackOrientation,
          softwareVersion: telemetry.softwareVersion || versionName,
          hardwareVersion: telemetry.hardwareVersion || (window.AndroidKiosk ? 'Android TV' : 'Web Browser'),
          ramTotalMb: telemetry.ramTotalMb,
          ramFreeMb: telemetry.ramFreeMb,
          storageTotalMb: telemetry.storageTotalMb,
          storageFreeMb: telemetry.storageFreeMb,
          uptimeSec: telemetry.uptimeSec,
          ipAddress: telemetry.ipAddress,
          currentSlide: currentSlideTitleRef.current,
        }),
      }).catch(() => {});
    };

    sendHeartbeat();
    const hb = setInterval(sendHeartbeat, 20000);
    return () => clearInterval(hb);
  }, [deviceId]);

  // Priority 1: Power Off / Outside Working Hours Blackout
  if (inStandbyBlackout) {
    return (
      <div
        data-testid="player-power-blackout"
        className="flex h-screen w-screen flex-col items-center justify-center bg-black text-zinc-500 select-none"
      >
        <div className="h-3 w-3 rounded-full bg-zinc-800" />
        <p className="mt-4 text-xs tracking-widest uppercase">
          {isPowerOff ? 'Screen Powered Off' : 'Standby — Outside Working Hours'}
        </p>
        <p className="mt-1 font-mono text-[11px] text-zinc-700">{deviceId}</p>
      </div>
    );
  }

  // Priority 2: Offline Emergency Failover Screen
  if (panelUnreachable) {
    const ec =
      config?.emergencyContact ||
      config?.device?.emergency_contact ||
      readCachedEmergencyContact(emergencyCacheKey, cacheKey);
    const hasContactDetails = Boolean(
      ec && (ec.enabled || ec.name || ec.phone || ec.email || ec.message)
    );

    return (
      <div
        data-testid="player-offline-emergency"
        className="flex h-screen w-screen flex-col items-center justify-center bg-slate-950 p-8 text-white"
      >
        <div className="w-full max-w-xl rounded-3xl border border-amber-500/40 bg-slate-900/90 p-8 text-center shadow-2xl">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/20 text-amber-400">
            <svg viewBox="0 0 24 24" className="h-8 w-8" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
              <line x1="12" y1="9" x2="12" y2="13" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
          </div>
          <h1 className="text-2xl font-bold text-amber-300">Admin Panel Unreachable</h1>
          <p className="mt-2 text-sm text-slate-300">
            Reconnecting to admin panel...
          </p>

          {hasContactDetails && ec ? (
            <div className="mt-6 space-y-2 rounded-2xl border border-white/10 bg-black/40 p-5 text-left">
              <div className="text-xs font-bold tracking-wider text-amber-400 uppercase">
                Emergency Contact
              </div>
              {ec.name && <div className="text-lg font-bold text-white">{ec.name}</div>}
              {ec.phone && <div className="font-mono text-base text-emerald-300">Tel: {ec.phone}</div>}
              {ec.email && <div className="text-sm text-sky-300">Email: {ec.email}</div>}
              {ec.message && <p className="mt-2 text-sm text-slate-300">{ec.message}</p>}
            </div>
          ) : (
            <p className="mt-5 text-xs text-slate-400">
              No emergency contact configured for this screen.
            </p>
          )}

          <div className="mt-6 font-mono text-xs text-slate-500">Screen ID: {deviceId}</div>
        </div>
      </div>
    );
  }

  // Priority 3: Unpaired TV Screen (Working-Status Graphic + Registration Code)
  if (config && !isRegistered) {
    return (
      <div
        data-testid="player-unpaired-screen"
        className="flex h-screen w-screen flex-col items-center justify-center bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 p-8 text-white"
      >
        <div className="w-full max-w-2xl rounded-3xl border border-white/10 bg-white/5 p-10 text-center shadow-2xl backdrop-blur">
          {/* Working-Status SVG Graphic */}
          <div data-testid="player-working-graphic" className="mx-auto mb-6 flex justify-center">
            <svg
              viewBox="0 0 120 90"
              className="h-24 w-32 text-emerald-400"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              aria-label="Application Working Graphic"
            >
              <rect x="10" y="10" width="100" height="60" rx="8" stroke="currentColor" strokeWidth="3.5" fill="#0f172a" />
              <path d="M42 40 L54 51 L78 27" stroke="#34d399" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M44 78 H76" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
              <circle cx="96" cy="22" r="4" fill="#34d399" />
            </svg>
          </div>

          <div className="inline-flex items-center gap-2 rounded-full bg-emerald-500/20 px-4 py-1.5 text-xs font-bold tracking-wider text-emerald-300 uppercase">
            <span className="h-2 w-2 rounded-full bg-emerald-400" />
            Application Working — Ready to Pair
          </div>

          <h1 className="mt-4 text-3xl font-extrabold tracking-tight text-white">
            Unpaired TV Display
          </h1>
          <p className="mt-2 text-sm text-slate-300">
            Enter this registration code in the AdTV Admin Panel to register and connect this screen:
          </p>

          <div
            data-testid="player-registration-code"
            className="mx-auto mt-6 inline-block rounded-2xl border-2 border-orange-400/60 bg-black/50 px-10 py-5 font-mono text-5xl font-black tracking-[0.25em] text-orange-400 shadow-inner"
          >
            {registrationCode || '------'}
          </div>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-6 text-xs text-slate-400">
            <span>
              Device ID: <strong className="font-mono text-slate-200">{deviceId}</strong>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                className={`h-2 w-2 rounded-full ${
                  sseStatus === 'live'
                    ? 'bg-emerald-400'
                    : sseStatus === 'connecting'
                      ? 'bg-amber-400'
                      : 'bg-rose-500'
                }`}
              />
              Channel: {sseStatus.toUpperCase()}
            </span>
          </div>
        </div>
      </div>
    );
  }

  // Priority 3.5: Connecting / Config Pending (never fall through to "No Active Media" while config is null)
  if (!config) {
    return (
      <div
        data-testid="player-connecting"
        className="flex h-screen w-screen flex-col items-center justify-center bg-slate-950 p-8 text-white"
      >
        <div className="w-full max-w-md rounded-3xl border border-white/10 bg-white/5 p-8 text-center shadow-2xl">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/20 text-emerald-400">
            <span className="h-3 w-3 animate-pulse rounded-full bg-emerald-400" />
          </div>
          <h1 className="text-xl font-bold text-white">Connecting to AdTV Panel...</h1>
          <p className="mt-2 text-sm text-slate-300">
            Initializing display session and checking registration status.
          </p>
          <p className="mt-4 font-mono text-xs text-slate-400">Screen ID: {deviceId}</p>
        </div>
      </div>
    );
  }

  // Priority 4: Paired Playback
  const playlist = config?.playlist;
  const layout = playlist?.layout || 'fullscreen';
  const bgColor = playlist?.bg_color || '#09090b';
  const accentColor = playlist?.accent_color || '#6366f1';
  const tickerSpeed = Math.max(10, playlist?.ticker_speed || 35);
  const globalMuted = Boolean(config?.device?.sound_display_settings?.muted);

  const animClass =
    currentItem?.transition === 'slide'
      ? 'anim-slide'
      : currentItem?.transition === 'zoom'
        ? 'anim-zoom'
        : currentItem?.transition === 'none'
          ? 'anim-none'
          : 'anim-fade';

  const renderMedia = () => {
    if (!currentItem) {
      return (
        <div className="flex h-full w-full flex-col items-center justify-center bg-zinc-900 text-zinc-400">
          <div className="text-3xl font-bold text-white">No Active Media</div>
          <p className="mt-2 text-sm">Assign slides to this playlist in the Admin Panel ({deviceId})</p>
        </div>
      );
    }

    const embedSrc = currentItem.embed_url || currentItem.embedUrl || currentItem.url;
    const itemMuted = Boolean(currentItem.muted) || globalMuted;

    if (currentItem.type === 'video') {
      return (
        <video
          key={`${currentItem.id}-${safeIndex}`}
          src={currentItem.url}
          autoPlay
          playsInline
          muted={itemMuted}
          onEnded={() => {
            if (items.length > 1) setSlideIndex((i) => (i + 1) % items.length);
          }}
          className={`h-full w-full object-cover ${animClass}`}
        />
      );
    }

    if (currentItem.type === 'document') {
      return (
        <iframe
          key={`${currentItem.id}-${safeIndex}`}
          data-testid="player-document-iframe"
          src={currentItem.url}
          title={currentItem.title}
          className={`h-full w-full border-0 bg-white ${animClass}`}
          allow="fullscreen"
        />
      );
    }

    if (currentItem.type === 'youtube') {
      return (
        <iframe
          key={`${currentItem.id}-${safeIndex}`}
          data-testid="player-youtube-iframe"
          src={withYouTubeAutoplay(embedSrc, itemMuted)}
          title={currentItem.title}
          className={`h-full w-full border-0 bg-black ${animClass}`}
          allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
        />
      );
    }

    if (currentItem.type === 'tiktok') {
      return (
        <iframe
          key={`${currentItem.id}-${safeIndex}`}
          data-testid="player-tiktok-iframe"
          src={embedSrc}
          title={currentItem.title}
          className={`h-full w-full border-0 bg-black ${animClass}`}
          allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
        />
      );
    }

    if (currentItem.type === 'instagram') {
      return (
        <iframe
          key={`${currentItem.id}-${safeIndex}`}
          data-testid="player-instagram-iframe"
          src={embedSrc}
          title={currentItem.title}
          className={`h-full w-full border-0 bg-white ${animClass}`}
          allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
        />
      );
    }

    if (currentItem.type === 'web') {
      return (
        <iframe
          key={`${currentItem.id}-${safeIndex}`}
          data-testid="player-web-iframe"
          src={currentItem.url}
          title={currentItem.title}
          className={`h-full w-full border-0 bg-white ${animClass}`}
          allow="autoplay; fullscreen"
        />
      );
    }

    return (
      <img
        key={`${currentItem.id}-${safeIndex}`}
        src={currentItem.url}
        alt={currentItem.title}
        className={`h-full w-full object-cover ${animClass}`}
      />
    );
  };

  const formattedTime = clock.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const formattedDate = clock.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });

  return (
    <div
      data-testid="player-paired-screen"
      className="kiosk-screen relative flex h-screen w-screen flex-col overflow-hidden text-white"
      style={{ backgroundColor: bgColor }}
    >
      {/* Main Content Row */}
      <div className="flex min-h-0 flex-1">
        {/* Primary Media Zone */}
        <div className="relative h-full flex-1 overflow-hidden bg-black">
          {renderMedia()}

          {/* Fullscreen floating badge */}
          {layout === 'fullscreen' && (playlist?.show_clock || playlist?.show_branding) && (
            <div className="pointer-events-none absolute top-6 right-6 flex items-center gap-4 rounded-2xl bg-black/60 px-5 py-3 backdrop-blur-md">
              {playlist?.show_branding ? (
                <span className="text-sm font-semibold tracking-wide" style={{ color: accentColor }}>
                  {playlist.branding_title}
                </span>
              ) : null}
              {playlist?.show_clock ? (
                <span className="font-mono text-xl font-bold text-white">{formattedTime}</span>
              ) : null}
            </div>
          )}
        </div>

        {/* Right Sidebar for split & lbar */}
        {(layout === 'split' || layout === 'lbar') && (
          <aside className="flex w-80 shrink-0 flex-col justify-between border-l border-white/10 bg-zinc-950/90 p-7 xl:w-96">
            <div>
              {playlist?.show_branding ? (
                <div className="mb-6 flex items-center gap-2.5">
                  <span className="h-3 w-3 rounded-full" style={{ backgroundColor: accentColor }} />
                  <span className="text-lg font-bold tracking-tight text-white">
                    {playlist.branding_title}
                  </span>
                </div>
              ) : null}

              <h2 className="text-2xl font-bold leading-snug text-white">
                {playlist?.sidebar_title || 'Information'}
              </h2>
              <p className="mt-4 whitespace-pre-line text-base leading-relaxed text-zinc-300">
                {playlist?.sidebar_body}
              </p>
            </div>

            <div className="space-y-4 border-t border-white/10 pt-5">
              {playlist?.show_clock ? (
                <div>
                  <div className="font-mono text-4xl font-extrabold tracking-tight text-white">
                    {formattedTime}
                  </div>
                  <div className="mt-1 text-sm text-zinc-400">{formattedDate}</div>
                </div>
              ) : null}

              <div className="flex items-center justify-between text-xs text-zinc-500">
                <span>ID: {deviceId}</span>
                <span className="flex items-center gap-1.5">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      sseStatus === 'live'
                        ? 'bg-emerald-400'
                        : sseStatus === 'connecting'
                          ? 'bg-amber-400'
                          : 'bg-rose-500'
                    }`}
                  />
                  {sseStatus === 'live' ? 'LIVE' : sseStatus.toUpperCase()}
                </span>
              </div>
            </div>
          </aside>
        )}
      </div>

      {/* Bottom Ticker for lbar */}
      {layout === 'lbar' && playlist?.ticker_text ? (
        <footer
          className="flex h-14 shrink-0 items-center overflow-hidden border-t border-white/10"
          style={{ backgroundColor: accentColor }}
        >
          <div
            className="ticker-track text-lg font-semibold tracking-wide text-white"
            style={{ ['--ticker-duration' as string]: `${tickerSpeed}s` }}
          >
            <span className="px-8">{playlist.ticker_text}</span>
            <span className="px-8">{playlist.ticker_text}</span>
          </div>
        </footer>
      ) : null}
    </div>
  );
}
