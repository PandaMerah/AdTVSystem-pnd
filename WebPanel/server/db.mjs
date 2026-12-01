import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IS_VERCEL = Boolean(process.env.VERCEL);

function resolveDataDir() {
  return (
    process.env.DATA_DIR ||
    (IS_VERCEL ? path.join('/tmp', 'adtv-data') : path.join(__dirname, '..', 'data'))
  );
}

export function getDataDir() {
  return resolveDataDir();
}

export function getUploadsDir() {
  return path.join(resolveDataDir(), 'uploads');
}

export function getApkDir() {
  return path.join(resolveDataDir(), 'apks');
}

const INITIAL_DATA_DIR = resolveDataDir();
export const UPLOADS_DIR = path.join(INITIAL_DATA_DIR, 'uploads');
export const APK_DIR = path.join(INITIAL_DATA_DIR, 'apks');

const HAS_FIREBASE = Boolean(
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
    (process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY)
);

export const USE_FIREBASE = HAS_FIREBASE;

let firestore = null;
let sqliteDb = null;
let initPromise = null;
const deviceQueues = new Map();

function withDeviceLock(deviceId, fn) {
  const key = String(deviceId);
  const prev = deviceQueues.get(key) || Promise.resolve();
  const run = prev.then(() => fn());
  const tail = run.catch(() => {}).finally(() => {
    if (deviceQueues.get(key) === tail) {
      deviceQueues.delete(key);
    }
  });
  deviceQueues.set(key, tail);
  return run;
}

const REGISTRATION_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SECRET_DRIVE_KEYS = new Set([
  'clientSecret',
  'refreshToken',
  'accessToken',
  'privateKey',
  'serviceAccountJson',
  'apiKey',
  'secret',
]);

export const ALLOWED_ORIENTATIONS = Object.freeze([
  'landscape',
  'portrait',
  'reverse-landscape',
  'reverse-portrait',
]);
const ALLOWED_ORIENTATION_SET = new Set(ALLOWED_ORIENTATIONS);

export const ALLOWED_PLAYLIST_LAYOUTS = Object.freeze(['fullscreen', 'split', 'lbar']);
const ALLOWED_PLAYLIST_LAYOUT_SET = new Set(ALLOWED_PLAYLIST_LAYOUTS);

export class ValidationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ValidationError';
    this.status = status;
  }
}

export const DEFAULT_SOUND_DISPLAY_SETTINGS = Object.freeze({
  volume: 100,
  muted: false,
  brightness: 100,
  orientation: 'landscape',
});

export const DEFAULT_WORKING_HOURS = Object.freeze({
  enabled: false,
  start: '08:00',
  end: '22:00',
  days: [1, 2, 3, 4, 5, 6, 7],
  timezone: 'UTC',
});

export const DEFAULT_EMERGENCY_CONTACT = Object.freeze({
  enabled: false,
  name: '',
  phone: '',
  email: '',
  message: '',
});

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function safeParseJson(val, fallback) {
  if (val === null || val === undefined || val === '') return fallback;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val);
    } catch {
      return fallback;
    }
  }
  return val;
}

function stripUndefined(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function normalizeNetworkSettings(val) {
  const parsed = safeParseJson(val, {});
  return isPlainObject(parsed) ? { ...parsed } : {};
}

export function parseStrictFiniteNumber(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === 'string') {
    if (raw.trim() === '') return null;
    const num = Number(raw);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

export function parsePowerOnValue(val) {
  if (val === 0 || val === false) return 0;
  if (val === 1 || val === true) return 1;
  if (typeof val === 'string') {
    const s = val.trim().toLowerCase();
    if (s === '0' || s === 'false') return 0;
    if (s === '1' || s === 'true') return 1;
  }
  return null;
}

function clampPercentage(val, fallback) {
  const num = parseStrictFiniteNumber(val);
  if (num === null) return fallback;
  return Math.min(100, Math.max(0, num));
}

function nonNegativeNumber(val, fallback = 0) {
  const num = parseStrictFiniteNumber(val);
  if (num === null || num < 0) return fallback;
  return num;
}

function normalizeSoundDisplaySettings(val) {
  const parsed = safeParseJson(val, {});
  const src = isPlainObject(parsed) ? parsed : {};
  const orientation =
    typeof src.orientation === 'string' && ALLOWED_ORIENTATION_SET.has(src.orientation)
      ? src.orientation
      : DEFAULT_SOUND_DISPLAY_SETTINGS.orientation;
  return {
    volume: clampPercentage(src.volume, DEFAULT_SOUND_DISPLAY_SETTINGS.volume),
    muted: src.muted !== undefined ? Boolean(src.muted) : DEFAULT_SOUND_DISPLAY_SETTINGS.muted,
    brightness: clampPercentage(src.brightness, DEFAULT_SOUND_DISPLAY_SETTINGS.brightness),
    orientation,
  };
}

function normalizeWorkingHours(val) {
  const parsed = safeParseJson(val, {});
  const src = isPlainObject(parsed) ? parsed : {};
  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : DEFAULT_WORKING_HOURS.enabled,
    start: typeof src.start === 'string' && src.start ? src.start : DEFAULT_WORKING_HOURS.start,
    end: typeof src.end === 'string' && src.end ? src.end : DEFAULT_WORKING_HOURS.end,
    days: Array.isArray(src.days) ? src.days.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7) : [...DEFAULT_WORKING_HOURS.days],
    timezone: typeof src.timezone === 'string' && src.timezone ? src.timezone : DEFAULT_WORKING_HOURS.timezone,
  };
}

function normalizeEmergencyContact(val) {
  const parsed = safeParseJson(val, {});
  const src = isPlainObject(parsed) ? parsed : {};
  return {
    enabled: Boolean(src.enabled),
    name: String(src.name || ''),
    phone: String(src.phone || ''),
    email: String(src.email || ''),
    message: String(src.message || ''),
  };
}

function normalizeDriveConfig(val) {
  if (val === null || val === undefined || val === '') return null;
  const parsed = safeParseJson(val, null);
  return isPlainObject(parsed) ? { ...parsed } : null;
}

export function normalizeRegistrationCode(code) {
  return String(code || '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '');
}

export function maskDriveConfig(cfg) {
  const normalized = normalizeDriveConfig(cfg);
  if (!normalized) return null;
  const out = {};
  for (const [k, v] of Object.entries(normalized)) {
    if (SECRET_DRIVE_KEYS.has(k)) {
      if (v !== undefined && v !== null && String(v).length > 0) {
        out[k] = '***';
      }
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function sanitizeDeviceForApi(device) {
  if (!device) return null;
  const norm = normalizeDevice(device);
  return {
    ...norm,
    drive_config: maskDriveConfig(norm.drive_config),
  };
}

export function sanitizeDeviceForPlayer(device) {
  if (!device) return null;
  const norm = normalizeDevice(device);
  const {
    drive_config: _driveConfig,
    offline_alert_minutes: _alertMinutes,
    offline_alert_email: _alertEmail,
    offline_alert_sent_at: _alertSentAt,
    ...playerSafe
  } = norm;
  return playerSafe;
}

function normalizeDevice(raw) {
  if (!raw) return null;
  const regCodeRaw = raw.registration_code;
  const regCode = regCodeRaw ? normalizeRegistrationCode(regCodeRaw) : null;
  return {
    id: String(raw.id),
    name: String(raw.name ?? raw.id),
    location: String(raw.location ?? ''),
    playlist_id: raw.playlist_id ? String(raw.playlist_id) : null,
    registered: raw.registered ? 1 : 0,
    registration_code: regCode || null,
    registered_at: raw.registered_at !== null && raw.registered_at !== undefined ? Number(raw.registered_at) : null,
    registered_by: raw.registered_by !== null && raw.registered_by !== undefined ? String(raw.registered_by) : null,
    power_on: parsePowerOnValue(raw.power_on) ?? 1,
    reload_at: Number(raw.reload_at || 0),
    apk_check_at: Number(raw.apk_check_at || 0),
    settings_revision: Number(raw.settings_revision || 1),
    network_settings: normalizeNetworkSettings(raw.network_settings),
    sound_display_settings: normalizeSoundDisplaySettings(raw.sound_display_settings),
    working_hours: normalizeWorkingHours(raw.working_hours),
    offline_alert_minutes: nonNegativeNumber(raw.offline_alert_minutes, 0),
    offline_alert_email: String(raw.offline_alert_email ?? ''),
    offline_alert_sent_at:
      raw.offline_alert_sent_at !== null && raw.offline_alert_sent_at !== undefined
        ? Number(raw.offline_alert_sent_at)
        : null,
    emergency_contact: normalizeEmergencyContact(raw.emergency_contact),
    drive_config: normalizeDriveConfig(raw.drive_config),
    version_code: nonNegativeNumber(raw.version_code, 0),
    version_name: String(raw.version_name ?? 'unknown'),
    is_device_owner: raw.is_device_owner ? 1 : 0,
    ip_address: String(raw.ip_address ?? ''),
    resolution: String(raw.resolution ?? ''),
    orientation: String(raw.orientation ?? ''),
    hardware_version: String(raw.hardware_version ?? ''),
    software_version: String(raw.software_version ?? ''),
    ram_total_mb: nonNegativeNumber(raw.ram_total_mb, 0),
    ram_free_mb: nonNegativeNumber(raw.ram_free_mb, 0),
    storage_total_mb: nonNegativeNumber(raw.storage_total_mb, 0),
    storage_free_mb: nonNegativeNumber(raw.storage_free_mb, 0),
    uptime_sec: nonNegativeNumber(raw.uptime_sec, 0),
    current_slide: String(raw.current_slide ?? ''),
    last_seen: Number(raw.last_seen || 0),
  };
}

function buildDeviceRecord(data) {
  return normalizeDevice({
    id: data.id,
    name: data.name ?? data.id,
    location: data.location ?? '',
    playlist_id: data.playlist_id ?? null,
    registered: data.registered ? 1 : 0,
    registration_code: data.registration_code ?? null,
    registered_at: data.registered_at ?? null,
    registered_by: data.registered_by ?? null,
    power_on: parsePowerOnValue(data.power_on) ?? 1,
    reload_at: data.reload_at ?? 0,
    apk_check_at: data.apk_check_at ?? 0,
    settings_revision: data.settings_revision ?? 1,
    network_settings: data.network_settings ?? {},
    sound_display_settings: data.sound_display_settings ?? DEFAULT_SOUND_DISPLAY_SETTINGS,
    working_hours: data.working_hours ?? DEFAULT_WORKING_HOURS,
    offline_alert_minutes: data.offline_alert_minutes ?? 0,
    offline_alert_email: data.offline_alert_email ?? '',
    offline_alert_sent_at: data.offline_alert_sent_at ?? null,
    emergency_contact: data.emergency_contact ?? DEFAULT_EMERGENCY_CONTACT,
    drive_config: data.drive_config ?? null,
    version_code: data.version_code ?? 0,
    version_name: data.version_name ?? 'unknown',
    is_device_owner: data.is_device_owner ? 1 : 0,
    ip_address: data.ip_address ?? '',
    resolution: data.resolution ?? '',
    orientation: data.orientation ?? '',
    hardware_version: data.hardware_version ?? '',
    software_version: data.software_version ?? '',
    ram_total_mb: data.ram_total_mb ?? 0,
    ram_free_mb: data.ram_free_mb ?? 0,
    storage_total_mb: data.storage_total_mb ?? 0,
    storage_free_mb: data.storage_free_mb ?? 0,
    uptime_sec: data.uptime_sec ?? 0,
    current_slide: data.current_slide ?? '',
    last_seen: data.last_seen ?? 0,
  });
}

function createDemoSvgDataUri(title, subtitle, gradStart, gradEnd) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${gradStart}"/>
      <stop offset="100%" stop-color="${gradEnd}"/>
    </linearGradient>
  </defs>
  <rect width="1920" height="1080" fill="url(#g)"/>
  <circle cx="1580" cy="240" r="320" fill="rgba(255,255,255,0.08)"/>
  <circle cx="320" cy="860" r="260" fill="rgba(255,255,255,0.06)"/>
  <text x="140" y="470" font-family="system-ui, -apple-system, sans-serif" font-size="96" font-weight="800" fill="#ffffff">${title}</text>
  <text x="140" y="575" font-family="system-ui, -apple-system, sans-serif" font-size="42" font-weight="400" fill="rgba(255,255,255,0.85)">${subtitle}</text>
</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function migrateMediaTableIfNeeded() {
  const row = sqliteDb
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'media'")
    .get();
  const mediaSql = row?.sql || '';
  const hasAllTypes =
    mediaSql.includes("'document'") &&
    mediaSql.includes("'youtube'") &&
    mediaSql.includes("'tiktok'") &&
    mediaSql.includes("'instagram'");

  if (hasAllTypes) return;

  sqliteDb.exec('PRAGMA foreign_keys = OFF;');
  try {
    sqliteDb.exec('BEGIN;');
    sqliteDb.exec(`
      CREATE TABLE media_new (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('image', 'video', 'document', 'web', 'youtube', 'tiktok', 'instagram')),
        url TEXT NOT NULL,
        filename TEXT,
        mime_type TEXT,
        size_bytes INTEGER DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      INSERT INTO media_new (id, title, type, url, filename, mime_type, size_bytes, created_at)
      SELECT id, title, type, url, filename, mime_type, size_bytes, created_at FROM media;
      DROP TABLE media;
      ALTER TABLE media_new RENAME TO media;
      COMMIT;
    `);
  } catch (err) {
    try {
      sqliteDb.exec('ROLLBACK;');
    } catch {
      // ignore rollback error
    }
    throw err;
  } finally {
    sqliteDb.exec('PRAGMA foreign_keys = ON;');
  }

  const fkIssues = sqliteDb.prepare('PRAGMA foreign_key_check').all();
  if (fkIssues.length > 0) {
    throw new Error(`Foreign key check failed after media migration: ${JSON.stringify(fkIssues)}`);
  }
}

function migrateMediaColumns() {
  const cols = sqliteDb
    .prepare('PRAGMA table_info(media)')
    .all()
    .map((c) => c.name);
  const required = [
    ['embed_url', 'TEXT DEFAULT NULL'],
    ['storage_account', "TEXT NOT NULL DEFAULT 'local'"],
    ['storage_provider', "TEXT NOT NULL DEFAULT 'local'"],
    ['drive_file_id', 'TEXT DEFAULT NULL'],
    ['screen_id', 'TEXT DEFAULT NULL'],
  ];
  for (const [colName, colDef] of required) {
    if (!cols.includes(colName)) {
      sqliteDb.exec(`ALTER TABLE media ADD COLUMN ${colName} ${colDef}`);
    }
  }
}

function migrateDevicesTable() {
  const cols = sqliteDb
    .prepare('PRAGMA table_info(devices)')
    .all()
    .map((c) => c.name);
  const hadRegisteredCol = cols.includes('registered');

  const requiredColumns = [
    ['reload_at', 'INTEGER DEFAULT 0'],
    ['apk_check_at', 'INTEGER DEFAULT 0'],
    ['registered', 'INTEGER NOT NULL DEFAULT 0'],
    ['registration_code', 'TEXT DEFAULT NULL'],
    ['registered_at', 'INTEGER DEFAULT NULL'],
    ['registered_by', 'TEXT DEFAULT NULL'],
    ['power_on', 'INTEGER NOT NULL DEFAULT 1'],
    ['settings_revision', 'INTEGER NOT NULL DEFAULT 1'],
    ['network_settings', "TEXT NOT NULL DEFAULT '{}'"],
    [
      'sound_display_settings',
      `TEXT NOT NULL DEFAULT '${JSON.stringify(DEFAULT_SOUND_DISPLAY_SETTINGS)}'`,
    ],
    ['working_hours', `TEXT NOT NULL DEFAULT '${JSON.stringify(DEFAULT_WORKING_HOURS)}'`],
    ['offline_alert_minutes', 'INTEGER NOT NULL DEFAULT 0'],
    ['offline_alert_email', "TEXT NOT NULL DEFAULT ''"],
    ['offline_alert_sent_at', 'INTEGER DEFAULT NULL'],
    ['emergency_contact', `TEXT NOT NULL DEFAULT '${JSON.stringify(DEFAULT_EMERGENCY_CONTACT)}'`],
    ['drive_config', 'TEXT DEFAULT NULL'],
    ['ram_total_mb', 'INTEGER DEFAULT 0'],
    ['ram_free_mb', 'INTEGER DEFAULT 0'],
    ['storage_total_mb', 'INTEGER DEFAULT 0'],
    ['storage_free_mb', 'INTEGER DEFAULT 0'],
    ['uptime_sec', 'INTEGER DEFAULT 0'],
    ['software_version', "TEXT DEFAULT ''"],
    ['orientation', "TEXT DEFAULT ''"],
    ['hardware_version', "TEXT DEFAULT ''"],
  ];

  for (const [colName, colDef] of requiredColumns) {
    if (!cols.includes(colName)) {
      sqliteDb.exec(`ALTER TABLE devices ADD COLUMN ${colName} ${colDef}`);
    }
  }

  sqliteDb.exec('CREATE INDEX IF NOT EXISTS idx_devices_registration_code ON devices(registration_code)');

  if (!hadRegisteredCol) {
    sqliteDb
      .prepare(
        "UPDATE devices SET registered = 1, registered_at = COALESCE(registered_at, ?), registered_by = COALESCE(registered_by, 'legacy') WHERE registered = 0"
      )
      .run(Date.now());
  }
}

export function closeDb() {
  if (sqliteDb) {
    try {
      sqliteDb.close();
    } catch {
      // ignore close errors
    }
    sqliteDb = null;
  }
  firestore = null;
  initPromise = null;
  deviceQueues.clear();
}

export async function ensureDb() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    if (USE_FIREBASE) {
      if (!firestore) {
        const { initializeApp, cert, getApps } = await import('firebase-admin/app');
        const { getFirestore } = await import('firebase-admin/firestore');
        if (getApps().length === 0) {
          const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON
            ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)
            : {
                projectId: process.env.FIREBASE_PROJECT_ID,
                clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
                privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
              };
          initializeApp({ credential: cert(serviceAccount) });
        }
        firestore = getFirestore();
      }
    } else {
      const dataDir = resolveDataDir();
      fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });
      fs.mkdirSync(path.join(dataDir, 'apks'), { recursive: true });

      if (!sqliteDb) {
        const { DatabaseSync } = await import('node:sqlite');
        sqliteDb = new DatabaseSync(path.join(dataDir, 'adtv.db'));
        sqliteDb.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
      }

      sqliteDb.exec(`
        CREATE TABLE IF NOT EXISTS media (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          type TEXT NOT NULL CHECK(type IN ('image', 'video', 'document', 'web', 'youtube', 'tiktok', 'instagram')),
          url TEXT NOT NULL,
          filename TEXT,
          mime_type TEXT,
          size_bytes INTEGER DEFAULT 0,
          embed_url TEXT DEFAULT NULL,
          storage_account TEXT NOT NULL DEFAULT 'local',
          storage_provider TEXT NOT NULL DEFAULT 'local',
          drive_file_id TEXT DEFAULT NULL,
          screen_id TEXT DEFAULT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS playlists (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          layout TEXT NOT NULL DEFAULT 'lbar' CHECK(layout IN ('fullscreen', 'split', 'lbar')),
          ticker_text TEXT NOT NULL DEFAULT '',
          ticker_speed INTEGER NOT NULL DEFAULT 35,
          bg_color TEXT NOT NULL DEFAULT '#09090b',
          accent_color TEXT NOT NULL DEFAULT '#6366f1',
          show_clock INTEGER NOT NULL DEFAULT 1,
          show_branding INTEGER NOT NULL DEFAULT 1,
          branding_title TEXT NOT NULL DEFAULT 'AdTV Signage',
          sidebar_title TEXT NOT NULL DEFAULT 'Today''s Highlights',
          sidebar_body TEXT NOT NULL DEFAULT 'Welcome! Content updates appear here instantaneously without any APK reinstall.',
          revision TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS playlist_items (
          id TEXT PRIMARY KEY,
          playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
          media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
          sort_order INTEGER NOT NULL DEFAULT 0,
          duration_sec INTEGER NOT NULL DEFAULT 10,
          transition TEXT NOT NULL DEFAULT 'fade' CHECK(transition IN ('fade', 'slide', 'zoom', 'none')),
          muted INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS devices (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          location TEXT NOT NULL DEFAULT '',
          playlist_id TEXT REFERENCES playlists(id) ON DELETE SET NULL,
          registered INTEGER NOT NULL DEFAULT 0,
          registration_code TEXT DEFAULT NULL,
          registered_at INTEGER DEFAULT NULL,
          registered_by TEXT DEFAULT NULL,
          power_on INTEGER NOT NULL DEFAULT 1,
          reload_at INTEGER DEFAULT 0,
          apk_check_at INTEGER DEFAULT 0,
          settings_revision INTEGER NOT NULL DEFAULT 1,
          network_settings TEXT NOT NULL DEFAULT '{}',
          sound_display_settings TEXT NOT NULL DEFAULT '{"volume":100,"muted":false,"brightness":100,"orientation":"landscape"}',
          working_hours TEXT NOT NULL DEFAULT '{"enabled":false,"start":"08:00","end":"22:00","days":[1,2,3,4,5,6,7],"timezone":"UTC"}',
          offline_alert_minutes INTEGER NOT NULL DEFAULT 0,
          offline_alert_email TEXT NOT NULL DEFAULT '',
          offline_alert_sent_at INTEGER DEFAULT NULL,
          emergency_contact TEXT NOT NULL DEFAULT '{"enabled":false,"name":"","phone":"","email":"","message":""}',
          drive_config TEXT DEFAULT NULL,
          version_code INTEGER DEFAULT 0,
          version_name TEXT DEFAULT 'unknown',
          is_device_owner INTEGER DEFAULT 0,
          ip_address TEXT DEFAULT '',
          resolution TEXT DEFAULT '',
          orientation TEXT DEFAULT '',
          hardware_version TEXT DEFAULT '',
          software_version TEXT DEFAULT '',
          ram_total_mb INTEGER DEFAULT 0,
          ram_free_mb INTEGER DEFAULT 0,
          storage_total_mb INTEGER DEFAULT 0,
          storage_free_mb INTEGER DEFAULT 0,
          uptime_sec INTEGER DEFAULT 0,
          current_slide TEXT DEFAULT '',
          last_seen INTEGER DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS apk_releases (
          id TEXT PRIMARY KEY,
          version_code INTEGER NOT NULL UNIQUE,
          version_name TEXT NOT NULL,
          filename TEXT NOT NULL,
          download_url TEXT,
          size_bytes INTEGER NOT NULL DEFAULT 0,
          sha256 TEXT NOT NULL DEFAULT '',
          changelog TEXT NOT NULL DEFAULT '',
          mandatory INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
      `);

      migrateMediaTableIfNeeded();
      migrateMediaColumns();
      migrateDevicesTable();

      const apkCols = sqliteDb
        .prepare('PRAGMA table_info(apk_releases)')
        .all()
        .map((c) => c.name);
      if (!apkCols.includes('download_url')) {
        sqliteDb.exec('ALTER TABLE apk_releases ADD COLUMN download_url TEXT');
      }
    }

    const existingPlaylists = await listPlaylists();
    if (existingPlaylists.length > 0) return;

    const now = Date.now();
    const rev = crypto.randomUUID().slice(0, 8);
    const m1 = 'media-demo-1';
    const m2 = 'media-demo-2';
    const m3 = 'media-demo-3';
    const p1 = 'default-playlist';

    await createMedia({
      id: m1,
      title: 'Welcome Promo Banner',
      type: 'image',
      url: createDemoSvgDataUri('Instant Cloud Signage', '99% of UI, layout & playlist updates push live in <1s', '#312e81', '#0f172a'),
      filename: null,
      mime_type: 'image/svg+xml',
      size_bytes: 0,
      created_at: now,
    });
    await createMedia({
      id: m2,
      title: 'Flash Sale Highlight',
      type: 'image',
      url: createDemoSvgDataUri('Weekend Special — 30% Off', 'Edit this slide, duration, or animation from the Admin Panel', '#065f46', '#064e3b'),
      filename: null,
      mime_type: 'image/svg+xml',
      size_bytes: 0,
      created_at: now + 1,
    });
    await createMedia({
      id: m3,
      title: 'Zero-Touch Kiosk Ready',
      type: 'image',
      url: createDemoSvgDataUri('Android Device Owner Kiosk', 'Silent PackageInstaller OTA updates + auto-relaunch', '#7c2d12', '#1c1917'),
      filename: null,
      mime_type: 'image/svg+xml',
      size_bytes: 0,
      created_at: now + 2,
    });

    await createPlaylist({
      id: p1,
      name: 'Main Lobby Display',
      layout: 'lbar',
      ticker_text: 'WELCOME TO ADTV DIGITAL SIGNAGE  •  INSTANT CLOUD PLAYLIST UPDATES  •  ZERO APK REINSTALLS NEEDED  •  24/7 KIOSK MODE ACTIVE',
      ticker_speed: 35,
      bg_color: '#09090b',
      accent_color: '#6366f1',
      show_clock: 1,
      show_branding: 1,
      branding_title: 'AdTV Network',
      sidebar_title: 'Live Info Panel',
      sidebar_body: 'Changes made in the Web Admin Panel broadcast immediately to all connected TVs.',
      revision: rev,
      updated_at: now,
    });

    await replacePlaylistItems(p1, [
      { id: 'item-1', media_id: m1, duration_sec: 8, transition: 'fade', muted: 1 },
      { id: 'item-2', media_id: m2, duration_sec: 8, transition: 'slide', muted: 1 },
      { id: 'item-3', media_id: m3, duration_sec: 8, transition: 'zoom', muted: 1 },
    ]);

    await createDevice({
      id: 'tv-lobby-01',
      name: 'Lobby TV #1',
      location: 'Main Entrance',
      playlist_id: p1,
      registered: 1,
      registered_at: now,
      registered_by: 'system',
      power_on: 1,
      settings_revision: 1,
      version_code: 1,
      version_name: '1.0.0',
      is_device_owner: 1,
      ip_address: '127.0.0.1',
      resolution: '1920x1080',
      current_slide: 'Welcome Promo Banner',
      last_seen: 0,
      reload_at: 0,
      apk_check_at: 0,
    });
  })();

  try {
    return await initPromise;
  } catch (err) {
    initPromise = null;
    throw err;
  }
}

// -------------------- SETTINGS --------------------
const STANDARD_DRIVE_SETTING_KEY = 'google_drive_standard';

function readEnvDriveConfig() {
  const raw = process.env.GOOGLE_DRIVE_CONFIG;
  if (!raw || typeof raw !== 'string') return null;
  const parsed = safeParseJson(raw, null);
  return isPlainObject(parsed) ? { ...parsed } : null;
}

export async function getSetting(key) {
  const k = String(key);
  if (USE_FIREBASE) {
    const doc = await firestore.collection('settings').doc(k).get();
    if (!doc.exists) return null;
    const data = doc.data();
    return data?.value !== undefined ? data.value : null;
  }
  const row = sqliteDb.prepare('SELECT value FROM settings WHERE key = ?').get(k);
  return row ? safeParseJson(row.value, null) : null;
}

export async function setSetting(key, value) {
  const k = String(key);
  const now = Date.now();
  if (USE_FIREBASE) {
    await firestore.collection('settings').doc(k).set({
      key: k,
      value: value === undefined ? null : value,
      updated_at: now,
    });
    return value === undefined ? null : value;
  }
  sqliteDb
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(k, JSON.stringify(value === undefined ? null : value), now);
  return value === undefined ? null : value;
}

export async function getStandardDriveConfig() {
  const stored = await getSetting(STANDARD_DRIVE_SETTING_KEY);
  if (isPlainObject(stored)) {
    return normalizeDriveConfig(stored);
  }
  return normalizeDriveConfig(readEnvDriveConfig());
}

export async function setStandardDriveConfig(patch) {
  if (patch === null) {
    await setSetting(STANDARD_DRIVE_SETTING_KEY, null);
    return null;
  }
  const existing = await getStandardDriveConfig();
  const merged = mergeDriveConfig(existing, patch);
  await setSetting(STANDARD_DRIVE_SETTING_KEY, merged);
  return merged;
}

// -------------------- MEDIA --------------------
export function normalizeMedia(row) {
  if (!row) return null;
  const embedUrl = row.embed_url ?? row.embedUrl ?? null;
  const storageAccount = row.storage_account ?? row.storageAccount ?? 'local';
  const storageProvider =
    row.storage_provider ?? row.storageProvider ?? (storageAccount === 'local' ? 'local' : storageAccount);
  return {
    id: String(row.id),
    title: String(row.title ?? ''),
    type: row.type,
    url: String(row.url ?? ''),
    filename: row.filename ?? null,
    mime_type: row.mime_type ?? null,
    size_bytes: Number(row.size_bytes || 0),
    embed_url: embedUrl,
    embedUrl,
    storage_account: storageAccount,
    storage_provider: storageProvider,
    storageProvider,
    drive_file_id: row.drive_file_id ?? row.driveFileId ?? null,
    screen_id: row.screen_id ?? row.screenId ?? null,
    created_at: Number(row.created_at || 0),
  };
}

export async function listMedia() {
  if (USE_FIREBASE) {
    const snap = await firestore.collection('media').orderBy('created_at', 'desc').get();
    return snap.docs.map((d) => normalizeMedia(d.data()));
  }
  return sqliteDb
    .prepare('SELECT * FROM media ORDER BY created_at DESC')
    .all()
    .map((row) => normalizeMedia(row));
}

export async function getMedia(id) {
  if (USE_FIREBASE) {
    const doc = await firestore.collection('media').doc(id).get();
    return doc.exists ? normalizeMedia(doc.data()) : null;
  }
  const row = sqliteDb.prepare('SELECT * FROM media WHERE id = ?').get(id);
  return row ? normalizeMedia(row) : null;
}

export async function createMedia(data, { ignoreConflict = false } = {}) {
  const storageAccount = data.storage_account ?? data.storageAccount ?? 'local';
  const storageProvider =
    data.storage_provider ?? data.storageProvider ?? (storageAccount === 'local' ? 'local' : storageAccount);
  const embedUrl = data.embed_url ?? data.embedUrl ?? null;
  const record = {
    id: data.id,
    title: data.title,
    type: data.type,
    url: data.url,
    filename: data.filename ?? null,
    mime_type: data.mime_type ?? null,
    size_bytes: Number(data.size_bytes || 0),
    embed_url: embedUrl,
    storage_account: storageAccount,
    storage_provider: storageProvider,
    drive_file_id: data.drive_file_id ?? data.driveFileId ?? null,
    screen_id: data.screen_id ?? data.screenId ?? null,
    created_at: Number(data.created_at || Date.now()),
  };
  if (USE_FIREBASE) {
    const docRef = firestore.collection('media').doc(record.id);
    if (ignoreConflict) {
      const existing = await docRef.get();
      if (existing.exists) {
        return normalizeMedia(existing.data());
      }
    }
    await docRef.set(record);
    return normalizeMedia(record);
  }
  sqliteDb
    .prepare(
      `INSERT ${ignoreConflict ? 'OR IGNORE ' : ''}INTO media (
        id, title, type, url, filename, mime_type, size_bytes,
        embed_url, storage_account, storage_provider, drive_file_id, screen_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      record.id,
      record.title,
      record.type,
      record.url,
      record.filename,
      record.mime_type,
      record.size_bytes,
      record.embed_url,
      record.storage_account,
      record.storage_provider,
      record.drive_file_id,
      record.screen_id,
      record.created_at
    );
  return getMedia(record.id);
}

export async function deleteMedia(id) {
  if (USE_FIREBASE) {
    await firestore.collection('media').doc(id).delete();
    const snap = await firestore.collection('playlists').get();
    const rev = crypto.randomUUID().slice(0, 8);
    const now = Date.now();
    for (const doc of snap.docs) {
      const p = doc.data();
      const items = Array.isArray(p.items) ? p.items : [];
      const filtered = items.filter((it) => it.media_id !== id);
      if (filtered.length !== items.length) {
        await doc.ref.update({ items: filtered, revision: rev, updated_at: now });
      }
    }
    return;
  }

  const affected = sqliteDb
    .prepare('SELECT DISTINCT playlist_id FROM playlist_items WHERE media_id = ?')
    .all(id);
  sqliteDb.prepare('DELETE FROM media WHERE id = ?').run(id);
  const rev = crypto.randomUUID().slice(0, 8);
  const now = Date.now();
  for (const row of affected) {
    sqliteDb.prepare('UPDATE playlists SET revision = ?, updated_at = ? WHERE id = ?').run(rev, now, row.playlist_id);
  }
}

// -------------------- PLAYLISTS --------------------
export async function listPlaylists() {
  if (USE_FIREBASE) {
    const snap = await firestore.collection('playlists').orderBy('updated_at', 'desc').get();
    const mediaList = await listMedia();
    const mediaMap = new Map(mediaList.map((m) => [m.id, m]));
    return snap.docs.map((d) => hydratePlaylist(d.data(), mediaMap));
  }
  const rows = sqliteDb.prepare('SELECT id FROM playlists ORDER BY updated_at DESC').all();
  return Promise.all(rows.map((r) => getPlaylistWithItems(r.id)));
}

function hydratePlaylist(p, mediaMap) {
  const rawItems = Array.isArray(p.items) ? p.items : [];
  const items = rawItems
    .map((it, idx) => {
      const m = mediaMap.get(it.media_id);
      if (!m) return null;
      const norm = normalizeMedia(m);
      return {
        id: it.id,
        playlist_id: p.id,
        media_id: it.media_id,
        sort_order: idx,
        duration_sec: Number(it.duration_sec || 10),
        transition: it.transition || 'fade',
        muted: it.muted === 0 || it.muted === false ? 0 : 1,
        title: norm.title,
        type: norm.type,
        url: norm.embed_url || norm.url,
        original_url: norm.url,
        embed_url: norm.embed_url,
        embedUrl: norm.embed_url,
        storage_account: norm.storage_account,
        storage_provider: norm.storage_provider,
        storageProvider: norm.storage_provider,
        mime_type: norm.mime_type || null,
      };
    })
    .filter(Boolean);
  return { ...p, items };
}

export async function getPlaylistWithItems(playlistId) {
  if (USE_FIREBASE) {
    const doc = await firestore.collection('playlists').doc(playlistId).get();
    if (!doc.exists) return null;
    const mediaList = await listMedia();
    const mediaMap = new Map(mediaList.map((m) => [m.id, m]));
    return hydratePlaylist(doc.data(), mediaMap);
  }
  const playlist = sqliteDb.prepare('SELECT * FROM playlists WHERE id = ?').get(playlistId);
  if (!playlist) return null;
  const rows = sqliteDb
    .prepare(
      `SELECT pi.id, pi.playlist_id, pi.media_id, pi.sort_order, pi.duration_sec, pi.transition, pi.muted,
              m.title, m.type, m.url, m.mime_type, m.embed_url, m.storage_account, m.storage_provider
       FROM playlist_items pi
       JOIN media m ON m.id = pi.media_id
       WHERE pi.playlist_id = ?
       ORDER BY pi.sort_order ASC`
    )
    .all(playlistId);
  const items = rows.map((row) => ({
    ...row,
    url: row.embed_url || row.url,
    original_url: row.url,
    embed_url: row.embed_url ?? null,
    embedUrl: row.embed_url ?? null,
    storage_account: row.storage_account || 'local',
    storage_provider: row.storage_provider || 'local',
    storageProvider: row.storage_provider || 'local',
  }));
  return { ...playlist, items };
}

export async function createPlaylist(data) {
  const parsedShowClock = data.show_clock !== undefined ? parsePowerOnValue(data.show_clock) : 1;
  if (parsedShowClock === null) {
    throw new ValidationError('show_clock must be a boolean or 0/1', 400);
  }
  const parsedShowBranding = data.show_branding !== undefined ? parsePowerOnValue(data.show_branding) : 1;
  if (parsedShowBranding === null) {
    throw new ValidationError('show_branding must be a boolean or 0/1', 400);
  }
  const normalizedData = {
    ...data,
    show_clock: parsedShowClock,
    show_branding: parsedShowBranding,
  };
  if (USE_FIREBASE) {
    const docData = { ...normalizedData, items: [] };
    await firestore.collection('playlists').doc(normalizedData.id).set(docData);
    return docData;
  }
  sqliteDb
    .prepare(
      `INSERT INTO playlists (id, name, layout, ticker_text, ticker_speed, bg_color, accent_color, show_clock, show_branding, branding_title, sidebar_title, sidebar_body, revision, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      normalizedData.id,
      normalizedData.name,
      normalizedData.layout,
      normalizedData.ticker_text,
      normalizedData.ticker_speed,
      normalizedData.bg_color,
      normalizedData.accent_color,
      normalizedData.show_clock,
      normalizedData.show_branding,
      normalizedData.branding_title,
      normalizedData.sidebar_title,
      normalizedData.sidebar_body,
      normalizedData.revision,
      normalizedData.updated_at
    );
  return getPlaylistWithItems(normalizedData.id);
}

export async function updatePlaylist(id, patch) {
  const rev = crypto.randomUUID().slice(0, 8);
  const now = Date.now();
  const parsedShowClock = patch.show_clock !== undefined ? parsePowerOnValue(patch.show_clock) : undefined;
  if (patch.show_clock !== undefined && parsedShowClock === null) {
    throw new ValidationError('show_clock must be a boolean or 0/1', 400);
  }
  const parsedShowBranding = patch.show_branding !== undefined ? parsePowerOnValue(patch.show_branding) : undefined;
  if (patch.show_branding !== undefined && parsedShowBranding === null) {
    throw new ValidationError('show_branding must be a boolean or 0/1', 400);
  }
  if (USE_FIREBASE) {
    const ref = firestore.collection('playlists').doc(id);
    const doc = await ref.get();
    if (!doc.exists) return null;
    const existing = doc.data();
    const parsedSpeed = parseStrictFiniteNumber(patch.ticker_speed);
    await ref.update({
      name: patch.name ?? existing.name,
      layout: patch.layout ?? existing.layout,
      ticker_text: patch.ticker_text ?? existing.ticker_text,
      ticker_speed: parsedSpeed !== null ? parsedSpeed : existing.ticker_speed,
      bg_color: patch.bg_color ?? existing.bg_color,
      accent_color: patch.accent_color ?? existing.accent_color,
      show_clock: parsedShowClock !== undefined ? parsedShowClock : existing.show_clock,
      show_branding: parsedShowBranding !== undefined ? parsedShowBranding : existing.show_branding,
      branding_title: patch.branding_title ?? existing.branding_title,
      sidebar_title: patch.sidebar_title ?? existing.sidebar_title,
      sidebar_body: patch.sidebar_body ?? existing.sidebar_body,
      revision: rev,
      updated_at: now,
    });
    return getPlaylistWithItems(id);
  }

  const existing = sqliteDb.prepare('SELECT * FROM playlists WHERE id = ?').get(id);
  if (!existing) return null;
  const parsedSpeed = parseStrictFiniteNumber(patch.ticker_speed);
  sqliteDb
    .prepare(
      `UPDATE playlists SET
        name = ?, layout = ?, ticker_text = ?, ticker_speed = ?,
        bg_color = ?, accent_color = ?, show_clock = ?, show_branding = ?,
        branding_title = ?, sidebar_title = ?, sidebar_body = ?,
        revision = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(
      patch.name ?? existing.name,
      patch.layout ?? existing.layout,
      patch.ticker_text ?? existing.ticker_text,
      parsedSpeed !== null ? parsedSpeed : existing.ticker_speed,
      patch.bg_color ?? existing.bg_color,
      patch.accent_color ?? existing.accent_color,
      parsedShowClock !== undefined ? parsedShowClock : existing.show_clock,
      parsedShowBranding !== undefined ? parsedShowBranding : existing.show_branding,
      patch.branding_title ?? existing.branding_title,
      patch.sidebar_title ?? existing.sidebar_title,
      patch.sidebar_body ?? existing.sidebar_body,
      rev,
      now,
      id
    );
  return getPlaylistWithItems(id);
}

export async function replacePlaylistItems(playlistId, items) {
  if (!Array.isArray(items)) {
    throw new ValidationError('items must be an array', 400);
  }

  const rev = crypto.randomUUID().slice(0, 8);
  const now = Date.now();
  const seenIds = new Set();

  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    if (!isPlainObject(item)) {
      throw new ValidationError(`Item at index ${idx} must be an object`, 400);
    }
    if (item.id !== undefined) {
      if (typeof item.id !== 'string' || item.id.trim() === '') {
        throw new ValidationError(`Item at index ${idx} has invalid id`, 400);
      }
      const trimmedId = item.id.trim();
      if (seenIds.has(trimmedId)) {
        throw new ValidationError(`Duplicate item id: ${trimmedId}`, 400);
      }
      seenIds.add(trimmedId);
    }
  }

  const normalized = items.map((item, idx) => {
    const mediaId = typeof item.media_id === 'string' ? item.media_id.trim() : '';
    if (!mediaId) {
      throw new ValidationError(`Item at index ${idx} is missing a valid non-empty media_id`, 400);
    }

    let durationSec = 10;
    if (item.duration_sec !== undefined && item.duration_sec !== null && item.duration_sec !== '') {
      const parsedDur = parseStrictFiniteNumber(item.duration_sec);
      if (parsedDur === null) {
        throw new ValidationError(`Item at index ${idx} has invalid duration_sec`, 400);
      }
      durationSec = Math.max(2, Math.round(parsedDur));
    }

    let itemId;
    if (item.id !== undefined) {
      itemId = item.id.trim();
    } else {
      do {
        itemId = `item-${crypto.randomUUID().slice(0, 8)}`;
      } while (seenIds.has(itemId));
      seenIds.add(itemId);
    }

    return {
      id: itemId,
      media_id: mediaId,
      sort_order: idx,
      duration_sec: durationSec,
      transition: ['fade', 'slide', 'zoom', 'none'].includes(item.transition) ? item.transition : 'fade',
      muted: item.muted === false || item.muted === 0 ? 0 : 1,
    };
  });

  const uniqueMediaIds = [...new Set(normalized.map((it) => it.media_id))];

  if (USE_FIREBASE) {
    const ref = firestore.collection('playlists').doc(playlistId);
    const doc = await ref.get();
    if (!doc.exists) return null;
    for (const mediaId of uniqueMediaIds) {
      const m = await getMedia(mediaId);
      if (!m) {
        throw new ValidationError(`Media item not found: ${mediaId}`, 400);
      }
    }
    await ref.update({ items: normalized, revision: rev, updated_at: now });
    return getPlaylistWithItems(playlistId);
  }

  const existing = sqliteDb.prepare('SELECT id FROM playlists WHERE id = ?').get(playlistId);
  if (!existing) return null;
  sqliteDb.exec('BEGIN');
  try {
    const checkMediaStmt = sqliteDb.prepare('SELECT id FROM media WHERE id = ?');
    for (const mediaId of uniqueMediaIds) {
      if (!checkMediaStmt.get(mediaId)) {
        throw new ValidationError(`Media item not found: ${mediaId}`, 400);
      }
    }
    const checkCrossPlaylistCollisionStmt = sqliteDb.prepare(
      'SELECT playlist_id FROM playlist_items WHERE id = ? AND playlist_id != ?'
    );
    const checkAnyItemIdStmt = sqliteDb.prepare('SELECT id FROM playlist_items WHERE id = ?');
    for (const it of normalized) {
      if (checkCrossPlaylistCollisionStmt.get(it.id, playlistId)) {
        let freshId;
        do {
          freshId = `item-${crypto.randomUUID().slice(0, 8)}`;
        } while (seenIds.has(freshId) || checkAnyItemIdStmt.get(freshId));
        seenIds.add(freshId);
        it.id = freshId;
      }
    }
    sqliteDb.prepare('DELETE FROM playlist_items WHERE playlist_id = ?').run(playlistId);
    const ins = sqliteDb.prepare(
      'INSERT INTO playlist_items (id, playlist_id, media_id, sort_order, duration_sec, transition, muted) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    for (const it of normalized) {
      ins.run(it.id, playlistId, it.media_id, it.sort_order, it.duration_sec, it.transition, it.muted);
    }
    sqliteDb.prepare('UPDATE playlists SET revision = ?, updated_at = ? WHERE id = ?').run(rev, now, playlistId);
    sqliteDb.exec('COMMIT');
  } catch (err) {
    sqliteDb.exec('ROLLBACK');
    throw err;
  }
  return getPlaylistWithItems(playlistId);
}

export async function deletePlaylist(id) {
  if (USE_FIREBASE) {
    await firestore.collection('playlists').doc(id).delete();
    return;
  }
  sqliteDb.prepare('DELETE FROM playlists WHERE id = ?').run(id);
}

// -------------------- DEVICES --------------------
async function generateUniqueRegistrationCode() {
  for (let attempt = 0; attempt < 32; attempt++) {
    const bytes = crypto.randomBytes(6);
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += REGISTRATION_ALPHABET[bytes[i] % REGISTRATION_ALPHABET.length];
    }
    const existing = await getDeviceByRegistrationCode(code);
    if (!existing) return code;
  }
  return crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase();
}

export async function listDevices() {
  if (USE_FIREBASE) {
    const snap = await firestore.collection('devices').get();
    const list = snap.docs.map((d) => normalizeDevice(d.data()));
    list.sort((a, b) => (b.last_seen - a.last_seen) || String(a.name || '').localeCompare(String(b.name || '')));
    return list;
  }
  const rows = sqliteDb.prepare('SELECT * FROM devices ORDER BY last_seen DESC, name ASC').all();
  return rows.map((row) => normalizeDevice(row));
}

export async function getDevice(id) {
  if (USE_FIREBASE) {
    const doc = await firestore.collection('devices').doc(id).get();
    return doc.exists ? normalizeDevice(doc.data()) : null;
  }
  const row = sqliteDb.prepare('SELECT * FROM devices WHERE id = ?').get(id);
  return row ? normalizeDevice(row) : null;
}

export async function getDeviceByRegistrationCode(code) {
  const normalized = normalizeRegistrationCode(code);
  if (!normalized) return null;

  if (USE_FIREBASE) {
    const snap = await firestore
      .collection('devices')
      .where('registration_code', '==', normalized)
      .limit(1)
      .get();
    if (!snap.empty) {
      return normalizeDevice(snap.docs[0].data());
    }
    const all = await listDevices();
    return all.find((d) => normalizeRegistrationCode(d.registration_code) === normalized) || null;
  }

  const row = sqliteDb
    .prepare(
      "SELECT * FROM devices WHERE REPLACE(REPLACE(UPPER(COALESCE(registration_code, '')), '-', ''), ' ', '') = ? LIMIT 1"
    )
    .get(normalized);
  return row ? normalizeDevice(row) : null;
}

export async function createDevice(data) {
  const record = buildDeviceRecord(data);
  if (USE_FIREBASE) {
    await firestore.collection('devices').doc(record.id).set(stripUndefined(record));
    return normalizeDevice(record);
  }
  sqliteDb
    .prepare(
      `INSERT INTO devices (
        id, name, location, playlist_id,
        registered, registration_code, registered_at, registered_by,
        power_on, reload_at, apk_check_at, settings_revision,
        network_settings, sound_display_settings, working_hours,
        offline_alert_minutes, offline_alert_email, offline_alert_sent_at,
        emergency_contact, drive_config,
        version_code, version_name, is_device_owner, ip_address, resolution,
        orientation, hardware_version, software_version,
        ram_total_mb, ram_free_mb, storage_total_mb, storage_free_mb, uptime_sec,
        current_slide, last_seen
      ) VALUES (
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?,
        ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?
      )`
    )
    .run(
      record.id,
      record.name,
      record.location,
      record.playlist_id,
      record.registered,
      record.registration_code,
      record.registered_at,
      record.registered_by,
      record.power_on,
      record.reload_at,
      record.apk_check_at,
      record.settings_revision,
      JSON.stringify(record.network_settings),
      JSON.stringify(record.sound_display_settings),
      JSON.stringify(record.working_hours),
      record.offline_alert_minutes,
      record.offline_alert_email,
      record.offline_alert_sent_at,
      JSON.stringify(record.emergency_contact),
      record.drive_config ? JSON.stringify(record.drive_config) : null,
      record.version_code,
      record.version_name,
      record.is_device_owner,
      record.ip_address,
      record.resolution,
      record.orientation,
      record.hardware_version,
      record.software_version,
      record.ram_total_mb,
      record.ram_free_mb,
      record.storage_total_mb,
      record.storage_free_mb,
      record.uptime_sec,
      record.current_slide,
      record.last_seen
    );
  return getDevice(record.id);
}

export function mergeDriveConfig(existingDrive, patchDrive) {
  if (patchDrive === null) return null;
  if (patchDrive === undefined) return existingDrive ?? null;
  const incoming = normalizeDriveConfig(patchDrive);
  if (!incoming) return null;
  const prev = isPlainObject(existingDrive) ? existingDrive : {};
  const merged = { ...prev, ...incoming };
  for (const key of SECRET_DRIVE_KEYS) {
    if (incoming[key] === '***') {
      if (prev[key]) {
        merged[key] = prev[key];
      } else {
        delete merged[key];
      }
    }
  }
  return merged;
}

export async function updateDevice(id, patch = {}) {
  return withDeviceLock(id, async () => {
    const existing = await getDevice(id);
    if (!existing) return null;

    const parsedPowerOn = patch.power_on !== undefined ? parsePowerOnValue(patch.power_on) : null;

    const next = normalizeDevice({
      ...existing,
      name: patch.name !== undefined ? String(patch.name).trim() || existing.name : existing.name,
      location: patch.location !== undefined ? String(patch.location).trim() : existing.location,
      playlist_id: patch.playlist_id !== undefined ? (patch.playlist_id || null) : existing.playlist_id,
      power_on: patch.power_on !== undefined ? (parsedPowerOn ?? existing.power_on) : existing.power_on,
      network_settings:
        patch.network_settings !== undefined
          ? normalizeNetworkSettings({ ...existing.network_settings, ...normalizeNetworkSettings(patch.network_settings) })
          : existing.network_settings,
      sound_display_settings:
        patch.sound_display_settings !== undefined
          ? normalizeSoundDisplaySettings({
              ...existing.sound_display_settings,
              ...safeParseJson(patch.sound_display_settings, {}),
            })
          : existing.sound_display_settings,
      working_hours:
        patch.working_hours !== undefined
          ? normalizeWorkingHours({
              ...existing.working_hours,
              ...safeParseJson(patch.working_hours, {}),
            })
          : existing.working_hours,
      offline_alert_minutes:
        patch.offline_alert_minutes !== undefined
          ? (() => {
              const parsedAlert = parseStrictFiniteNumber(patch.offline_alert_minutes);
              return parsedAlert !== null ? Math.max(0, parsedAlert) : existing.offline_alert_minutes;
            })()
          : existing.offline_alert_minutes,
      offline_alert_email:
        patch.offline_alert_email !== undefined
          ? String(patch.offline_alert_email || '').trim()
          : existing.offline_alert_email,
      offline_alert_sent_at:
        patch.offline_alert_sent_at !== undefined ? patch.offline_alert_sent_at : existing.offline_alert_sent_at,
      emergency_contact:
        patch.emergency_contact !== undefined
          ? normalizeEmergencyContact({
              ...existing.emergency_contact,
              ...safeParseJson(patch.emergency_contact, {}),
            })
          : existing.emergency_contact,
      drive_config: mergeDriveConfig(existing.drive_config, patch.drive_config),
      settings_revision: Number(existing.settings_revision || 1) + 1,
    });

    if (USE_FIREBASE) {
      await firestore.collection('devices').doc(id).update(
        stripUndefined({
          name: next.name,
          location: next.location,
          playlist_id: next.playlist_id,
          power_on: next.power_on,
          network_settings: next.network_settings,
          sound_display_settings: next.sound_display_settings,
          working_hours: next.working_hours,
          offline_alert_minutes: next.offline_alert_minutes,
          offline_alert_email: next.offline_alert_email,
          offline_alert_sent_at: next.offline_alert_sent_at,
          emergency_contact: next.emergency_contact,
          drive_config: next.drive_config,
          settings_revision: next.settings_revision,
        })
      );
      return next;
    }

    sqliteDb
      .prepare(
        `UPDATE devices SET
          name = ?, location = ?, playlist_id = ?, power_on = ?,
          network_settings = ?, sound_display_settings = ?, working_hours = ?,
          offline_alert_minutes = ?, offline_alert_email = ?, offline_alert_sent_at = ?,
          emergency_contact = ?, drive_config = ?, settings_revision = ?
         WHERE id = ?`
      )
      .run(
        next.name,
        next.location,
        next.playlist_id,
        next.power_on,
        JSON.stringify(next.network_settings),
        JSON.stringify(next.sound_display_settings),
        JSON.stringify(next.working_hours),
        next.offline_alert_minutes,
        next.offline_alert_email,
        next.offline_alert_sent_at,
        JSON.stringify(next.emergency_contact),
        next.drive_config ? JSON.stringify(next.drive_config) : null,
        next.settings_revision,
        id
      );
    return getDevice(id);
  });
}

export async function registerDeviceByCode(code, opts = {}) {
  const normalized = normalizeRegistrationCode(code);
  if (!normalized) return { status: 'not_found' };

  const device = await getDeviceByRegistrationCode(normalized);
  if (!device) return { status: 'not_found' };
  if (Number(device.registered) === 1) {
    return { status: 'already_registered', device };
  }

  const requestedPlaylistId =
    opts.playlist_id !== undefined && opts.playlist_id !== null
      ? String(opts.playlist_id).trim()
      : '';
  let resolvedPlaylistId = device.playlist_id;
  if (requestedPlaylistId) {
    resolvedPlaylistId = requestedPlaylistId;
  } else if (!resolvedPlaylistId) {
    const defPlaylist = await getPlaylistWithItems('default-playlist');
    if (defPlaylist) {
      resolvedPlaylistId = defPlaylist.id;
    } else {
      const all = await listPlaylists();
      resolvedPlaylistId = all[0]?.id || null;
    }
  }

  return withDeviceLock(device.id, async () => {
    const now = Date.now();

    if (USE_FIREBASE) {
      const ref = firestore.collection('devices').doc(device.id);
      if (typeof firestore.runTransaction === 'function') {
        return firestore.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists) {
            return { status: 'not_found' };
          }
          const current = normalizeDevice(snap.data());
          if (Number(current.registered) === 1) {
            return { status: 'already_registered', device: current };
          }
          const nextName =
            opts.name !== undefined && String(opts.name).trim()
              ? String(opts.name).trim()
              : current.name && current.name !== 'Unpaired Screen'
              ? current.name
              : current.id;
          const updated = normalizeDevice({
            ...current,
            registered: 1,
            registration_code: current.registration_code || normalized,
            registered_at: now,
            registered_by: String(opts.registered_by || 'admin'),
            name: nextName,
            location: opts.location !== undefined ? String(opts.location).trim() : current.location,
            playlist_id: resolvedPlaylistId || current.playlist_id || null,
            drive_config:
              opts.drive_config !== undefined
                ? mergeDriveConfig(current.drive_config, opts.drive_config)
                : current.drive_config,
            settings_revision: Number(current.settings_revision || 1) + 1,
          });
          tx.update(
            ref,
            stripUndefined({
              registered: 1,
              registration_code: updated.registration_code,
              registered_at: updated.registered_at,
              registered_by: updated.registered_by,
              name: updated.name,
              location: updated.location,
              playlist_id: updated.playlist_id,
              drive_config: updated.drive_config,
              settings_revision: updated.settings_revision,
            })
          );
          return { status: 'registered', device: updated };
        });
      }

      const current = await getDevice(device.id);
      if (!current) return { status: 'not_found' };
      if (Number(current.registered) === 1) {
        return { status: 'already_registered', device: current };
      }
      const nextName =
        opts.name !== undefined && String(opts.name).trim()
          ? String(opts.name).trim()
          : current.name && current.name !== 'Unpaired Screen'
          ? current.name
          : current.id;
      const updated = normalizeDevice({
        ...current,
        registered: 1,
        registration_code: current.registration_code || normalized,
        registered_at: now,
        registered_by: String(opts.registered_by || 'admin'),
        name: nextName,
        location: opts.location !== undefined ? String(opts.location).trim() : current.location,
        playlist_id: resolvedPlaylistId || current.playlist_id || null,
        drive_config:
          opts.drive_config !== undefined
            ? mergeDriveConfig(current.drive_config, opts.drive_config)
            : current.drive_config,
        settings_revision: Number(current.settings_revision || 1) + 1,
      });
      await ref.update(
        stripUndefined({
          registered: 1,
          registration_code: updated.registration_code,
          registered_at: updated.registered_at,
          registered_by: updated.registered_by,
          name: updated.name,
          location: updated.location,
          playlist_id: updated.playlist_id,
          drive_config: updated.drive_config,
          settings_revision: updated.settings_revision,
        })
      );
      return { status: 'registered', device: updated };
    }

    const current = await getDevice(device.id);
    if (!current) return { status: 'not_found' };
    if (Number(current.registered) === 1) {
      return { status: 'already_registered', device: current };
    }

    const nextName =
      opts.name !== undefined && String(opts.name).trim()
        ? String(opts.name).trim()
        : current.name && current.name !== 'Unpaired Screen'
        ? current.name
        : current.id;

    const updated = normalizeDevice({
      ...current,
      registered: 1,
      registration_code: current.registration_code || normalized,
      registered_at: now,
      registered_by: String(opts.registered_by || 'admin'),
      name: nextName,
      location: opts.location !== undefined ? String(opts.location).trim() : current.location,
      playlist_id: resolvedPlaylistId || current.playlist_id || null,
      drive_config:
        opts.drive_config !== undefined
          ? mergeDriveConfig(current.drive_config, opts.drive_config)
          : current.drive_config,
      settings_revision: Number(current.settings_revision || 1) + 1,
    });

    const result = sqliteDb
      .prepare(
        `UPDATE devices SET
          registered = 1, registration_code = ?, registered_at = ?, registered_by = ?,
          name = ?, location = ?, playlist_id = ?, drive_config = ?, settings_revision = ?
         WHERE id = ? AND registered = 0`
      )
      .run(
        updated.registration_code,
        updated.registered_at,
        updated.registered_by,
        updated.name,
        updated.location,
        updated.playlist_id,
        updated.drive_config ? JSON.stringify(updated.drive_config) : null,
        updated.settings_revision,
        device.id
      );

    if (result.changes !== 1) {
      const latest = await getDevice(device.id);
      if (!latest) return { status: 'not_found' };
      return { status: 'already_registered', device: latest };
    }

    return { status: 'registered', device: await getDevice(device.id) };
  });
}

export async function deleteDevice(id) {
  if (USE_FIREBASE) {
    await firestore.collection('devices').doc(id).delete();
    return;
  }
  sqliteDb.prepare('DELETE FROM devices WHERE id = ?').run(id);
}

async function _ensureUnregisteredDeviceUnlocked(deviceId, initialOverrides = {}) {
  const existing = await getDevice(deviceId);
  if (existing) {
    if (!Number(existing.registered) && !existing.registration_code) {
      const registrationCode = await generateUniqueRegistrationCode();
      if (USE_FIREBASE) {
        const ref = firestore.collection('devices').doc(existing.id);
        if (typeof firestore.runTransaction === 'function') {
          return firestore.runTransaction(async (tx) => {
            const snap = await tx.get(ref);
            if (!snap.exists) return null;
            const cur = normalizeDevice(snap.data());
            if (!Number(cur.registered) && !cur.registration_code) {
              tx.update(ref, { registration_code: registrationCode });
              return normalizeDevice({ ...cur, registration_code: registrationCode });
            }
            return cur;
          });
        }
        await ref.update({ registration_code: registrationCode });
        return normalizeDevice({ ...existing, registration_code: registrationCode });
      }
      sqliteDb
        .prepare(
          "UPDATE devices SET registration_code = ? WHERE id = ? AND registered = 0 AND (registration_code IS NULL OR registration_code = '')"
        )
        .run(registrationCode, existing.id);
      return getDevice(existing.id);
    }
    return existing;
  }

  const registrationCode = await generateUniqueRegistrationCode();
  const record = buildDeviceRecord({
    id: deviceId,
    name: 'Unpaired Screen',
    location: '',
    playlist_id: null,
    registered: 0,
    registration_code: registrationCode,
    registered_at: null,
    registered_by: null,
    power_on: 1,
    settings_revision: 1,
    reload_at: 0,
    apk_check_at: 0,
    ...initialOverrides,
  });

  if (USE_FIREBASE) {
    const ref = firestore.collection('devices').doc(record.id);
    const payload = stripUndefined(record);
    if (typeof firestore.runTransaction === 'function') {
      return firestore.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) {
          tx.set(ref, payload);
          return normalizeDevice(record);
        }
        const cur = normalizeDevice(snap.data());
        if (!Number(cur.registered) && !cur.registration_code) {
          tx.update(ref, { registration_code: record.registration_code });
          return normalizeDevice({ ...cur, registration_code: record.registration_code });
        }
        return cur;
      });
    }
    if (typeof ref.create === 'function') {
      try {
        await ref.create(payload);
        return normalizeDevice(record);
      } catch (err) {
        const isAlreadyExists =
          err?.code === 6 ||
          err?.code === 'ALREADY_EXISTS' ||
          String(err?.message || '').includes('ALREADY_EXISTS');
        if (!isAlreadyExists) throw err;
        const snap = await ref.get();
        if (snap.exists) return normalizeDevice(snap.data());
      }
    }
    const snap = await ref.get();
    if (snap.exists) return normalizeDevice(snap.data());
    await ref.set(payload);
    return normalizeDevice(record);
  }

  sqliteDb
    .prepare(
      `INSERT INTO devices (
        id, name, location, playlist_id,
        registered, registration_code, registered_at, registered_by,
        power_on, reload_at, apk_check_at, settings_revision,
        network_settings, sound_display_settings, working_hours,
        offline_alert_minutes, offline_alert_email, offline_alert_sent_at,
        emergency_contact, drive_config,
        version_code, version_name, is_device_owner, ip_address, resolution,
        orientation, hardware_version, software_version,
        ram_total_mb, ram_free_mb, storage_total_mb, storage_free_mb, uptime_sec,
        current_slide, last_seen
      ) VALUES (
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?,
        ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?
      ) ON CONFLICT(id) DO NOTHING`
    )
    .run(
      record.id,
      record.name,
      record.location,
      record.playlist_id,
      record.registered,
      record.registration_code,
      record.registered_at,
      record.registered_by,
      record.power_on,
      record.reload_at,
      record.apk_check_at,
      record.settings_revision,
      JSON.stringify(record.network_settings),
      JSON.stringify(record.sound_display_settings),
      JSON.stringify(record.working_hours),
      record.offline_alert_minutes,
      record.offline_alert_email,
      record.offline_alert_sent_at,
      JSON.stringify(record.emergency_contact),
      record.drive_config ? JSON.stringify(record.drive_config) : null,
      record.version_code,
      record.version_name,
      record.is_device_owner,
      record.ip_address,
      record.resolution,
      record.orientation,
      record.hardware_version,
      record.software_version,
      record.ram_total_mb,
      record.ram_free_mb,
      record.storage_total_mb,
      record.storage_free_mb,
      record.uptime_sec,
      record.current_slide,
      record.last_seen
    );
  return getDevice(record.id);
}

export async function ensureUnregisteredDevice(deviceId, initialOverrides = {}) {
  return withDeviceLock(deviceId, () => _ensureUnregisteredDeviceUnlocked(deviceId, initialOverrides));
}

export async function upsertDeviceHeartbeat(deviceId, data = {}) {
  return withDeviceLock(deviceId, async () => {
    const now = Date.now();
    const existing = await _ensureUnregisteredDeviceUnlocked(deviceId, { last_seen: now });

    const pick = (camel, snake, fallback) => {
      if (data[camel] !== undefined) return data[camel];
      if (data[snake] !== undefined) return data[snake];
      return fallback;
    };

    const pickFiniteNumber = (camel, snake, fallback) => {
      const safeFallback = nonNegativeNumber(fallback, 0);
      const raw = data[camel] !== undefined ? data[camel] : data[snake];
      const num = parseStrictFiniteNumber(raw);
      return num !== null && num >= 0 ? num : safeFallback;
    };

    const pickString = (camel, snake, fallback) => {
      const raw = data[camel] !== undefined ? data[camel] : data[snake];
      if (raw === undefined || raw === null) return String(fallback ?? '');
      return String(raw);
    };

    const nextFields = {
      version_code: pickFiniteNumber('versionCode', 'version_code', existing.version_code),
      version_name: pickString('versionName', 'version_name', existing.version_name),
      is_device_owner:
        data.isDeviceOwner !== undefined || data.is_device_owner !== undefined
          ? pick('isDeviceOwner', 'is_device_owner', false)
            ? 1
            : 0
          : existing.is_device_owner,
      ip_address: String(data.ipAddress ?? data.ip ?? data.ip_address ?? existing.ip_address ?? ''),
      resolution: pickString('resolution', 'resolution', existing.resolution),
      orientation: pickString('orientation', 'orientation', existing.orientation),
      hardware_version: pickString('hardwareVersion', 'hardware_version', existing.hardware_version),
      software_version: pickString('softwareVersion', 'software_version', existing.software_version),
      ram_total_mb: pickFiniteNumber('ramTotalMb', 'ram_total_mb', existing.ram_total_mb),
      ram_free_mb: pickFiniteNumber('ramFreeMb', 'ram_free_mb', existing.ram_free_mb),
      storage_total_mb: pickFiniteNumber('storageTotalMb', 'storage_total_mb', existing.storage_total_mb),
      storage_free_mb: pickFiniteNumber('storageFreeMb', 'storage_free_mb', existing.storage_free_mb),
      uptime_sec: pickFiniteNumber('uptimeSec', 'uptime_sec', existing.uptime_sec),
      current_slide: pickString('currentSlide', 'current_slide', existing.current_slide),
      last_seen: now,
      offline_alert_sent_at: null,
    };

    if (USE_FIREBASE) {
      await firestore.collection('devices').doc(deviceId).update(stripUndefined(nextFields));
      const updated = normalizeDevice({ ...existing, ...nextFields });
      return { serverTime: now, registered: Boolean(updated.registered), device: updated };
    }

    sqliteDb
      .prepare(
        `UPDATE devices SET
          version_code = ?, version_name = ?, is_device_owner = ?, ip_address = ?, resolution = ?,
          orientation = ?, hardware_version = ?, software_version = ?,
          ram_total_mb = ?, ram_free_mb = ?, storage_total_mb = ?, storage_free_mb = ?, uptime_sec = ?,
          current_slide = ?, last_seen = ?, offline_alert_sent_at = NULL
         WHERE id = ?`
      )
      .run(
        nextFields.version_code,
        nextFields.version_name,
        nextFields.is_device_owner,
        nextFields.ip_address,
        nextFields.resolution,
        nextFields.orientation,
        nextFields.hardware_version,
        nextFields.software_version,
        nextFields.ram_total_mb,
        nextFields.ram_free_mb,
        nextFields.storage_total_mb,
        nextFields.storage_free_mb,
        nextFields.uptime_sec,
        nextFields.current_slide,
        now,
        deviceId
      );
    const updated = await getDevice(deviceId);
    return { serverTime: now, registered: Boolean(updated.registered), device: updated };
  });
}

export async function setDeviceCommandTimestamp(targetDeviceIdOrNull, field, ts) {
  if (field !== 'reload_at' && field !== 'apk_check_at') return null;

  if (targetDeviceIdOrNull) {
    return withDeviceLock(targetDeviceIdOrNull, async () => {
      const existing = await getDevice(targetDeviceIdOrNull);
      if (!existing) return null;
      const nextRev = Number(existing.settings_revision || 1) + 1;
      if (USE_FIREBASE) {
        await firestore.collection('devices').doc(targetDeviceIdOrNull).update({
          [field]: ts,
          settings_revision: nextRev,
        });
        return normalizeDevice({ ...existing, [field]: ts, settings_revision: nextRev });
      }
      sqliteDb
        .prepare(`UPDATE devices SET ${field} = ?, settings_revision = settings_revision + 1 WHERE id = ?`)
        .run(ts, targetDeviceIdOrNull);
      return getDevice(targetDeviceIdOrNull);
    });
  }

  if (USE_FIREBASE) {
    const snap = await firestore.collection('devices').get();
    await Promise.all(
      snap.docs.map((d) =>
        withDeviceLock(d.id, async () => {
          const curSnap = await d.ref.get();
          if (!curSnap.exists) return;
          const curRev = Number(curSnap.data()?.settings_revision || 1);
          await d.ref.update({ [field]: ts, settings_revision: curRev + 1 });
        })
      )
    );
    return { ok: true };
  }
  const ids = sqliteDb.prepare('SELECT id FROM devices').all().map((r) => r.id);
  await Promise.all(
    ids.map((id) =>
      withDeviceLock(id, async () => {
        sqliteDb
          .prepare(`UPDATE devices SET ${field} = ?, settings_revision = settings_revision + 1 WHERE id = ?`)
          .run(ts, id);
      })
    )
  );
  return { ok: true };
}

export async function applyDeviceCommand(targetDeviceIdOrNull, command, ts = Date.now()) {
  const commandPatch = (() => {
    if (command === 'reload') return { reload_at: ts };
    if (command === 'apk-update') return { apk_check_at: ts };
    if (command === 'power-off') return { power_on: 0 };
    if (command === 'power-on') return { power_on: 1 };
    return null;
  })();
  if (!commandPatch) return null;

  if (targetDeviceIdOrNull) {
    return withDeviceLock(targetDeviceIdOrNull, async () => {
      const existing = await getDevice(targetDeviceIdOrNull);
      if (!existing) return null;
      const nextRev = Number(existing.settings_revision || 1) + 1;
      if (USE_FIREBASE) {
        await firestore
          .collection('devices')
          .doc(targetDeviceIdOrNull)
          .update({ ...commandPatch, settings_revision: nextRev });
        return normalizeDevice({ ...existing, ...commandPatch, settings_revision: nextRev });
      }
      const [col] = Object.keys(commandPatch);
      const val = commandPatch[col];
      sqliteDb
        .prepare(`UPDATE devices SET ${col} = ?, settings_revision = settings_revision + 1 WHERE id = ?`)
        .run(val, targetDeviceIdOrNull);
      return getDevice(targetDeviceIdOrNull);
    });
  }

  if (USE_FIREBASE) {
    const snap = await firestore.collection('devices').get();
    await Promise.all(
      snap.docs.map((d) =>
        withDeviceLock(d.id, async () => {
          const curSnap = await d.ref.get();
          if (!curSnap.exists) return;
          const curRev = Number(curSnap.data()?.settings_revision || 1);
          await d.ref.update({ ...commandPatch, settings_revision: curRev + 1 });
        })
      )
    );
    return { ok: true };
  }
  const [col] = Object.keys(commandPatch);
  const val = commandPatch[col];
  const ids = sqliteDb.prepare('SELECT id FROM devices').all().map((r) => r.id);
  await Promise.all(
    ids.map((id) =>
      withDeviceLock(id, async () => {
        sqliteDb
          .prepare(`UPDATE devices SET ${col} = ?, settings_revision = settings_revision + 1 WHERE id = ?`)
          .run(val, id);
      })
    )
  );
  return { ok: true };
}

export async function setDeviceOfflineAlertSent(deviceId, tsOrNull, options = {}) {
  const value = tsOrNull === null || tsOrNull === undefined ? null : Number(tsOrNull);
  const expectedLastSeen =
    options?.expectedLastSeen !== undefined && options?.expectedLastSeen !== null
      ? Number(options.expectedLastSeen)
      : null;

  return withDeviceLock(deviceId, async () => {
    if (USE_FIREBASE) {
      const ref = firestore.collection('devices').doc(deviceId);
      const doc = await ref.get();
      if (!doc.exists) return null;
      const current = normalizeDevice(doc.data());
      if (
        value !== null &&
        expectedLastSeen !== null &&
        Number.isFinite(expectedLastSeen) &&
        Number(current.last_seen || 0) > expectedLastSeen
      ) {
        return current;
      }
      await ref.update({ offline_alert_sent_at: value });
      return normalizeDevice({ ...current, offline_alert_sent_at: value });
    }
    const current = await getDevice(deviceId);
    if (!current) return null;
    if (
      value !== null &&
      expectedLastSeen !== null &&
      Number.isFinite(expectedLastSeen) &&
      Number(current.last_seen || 0) > expectedLastSeen
    ) {
      return current;
    }
    sqliteDb.prepare('UPDATE devices SET offline_alert_sent_at = ? WHERE id = ?').run(value, deviceId);
    return getDevice(deviceId);
  });
}

export async function getPlayerConfigForDevice(deviceId) {
  const device = await ensureUnregisteredDevice(deviceId, { last_seen: Date.now() });

  const isRegistered = Number(device.registered) === 1;
  let playlist = null;

  if (isRegistered) {
    playlist = device.playlist_id ? await getPlaylistWithItems(device.playlist_id) : null;
    if (!playlist) {
      playlist = await getPlaylistWithItems('default-playlist');
    }
    if (!playlist) {
      const all = await listPlaylists();
      if (all[0]) playlist = all[0];
    }
  }

  return {
    registered: isRegistered,
    registrationCode: device.registration_code || null,
    device,
    playlist,
    emergencyContact: device.emergency_contact || { ...DEFAULT_EMERGENCY_CONTACT },
    serverTime: Date.now(),
  };
}

export async function getPlayerRevision(deviceId) {
  const device = await getDevice(deviceId);
  if (!device || !Number(device.registered)) {
    return {
      registered: false,
      playlistId: null,
      revision: '',
      settingsRevision: Number(device?.settings_revision || 0),
      powerOn: device ? Boolean(device.power_on) : true,
      reloadAt: Number(device?.reload_at || 0),
      apkCheckAt: Number(device?.apk_check_at || 0),
    };
  }

  let playlist = device.playlist_id ? await getPlaylistWithItems(device.playlist_id) : null;
  if (!playlist) {
    playlist = await getPlaylistWithItems('default-playlist');
  }
  if (!playlist) {
    const all = await listPlaylists();
    playlist = all[0] || null;
  }

  return {
    registered: true,
    playlistId: playlist?.id || null,
    revision: playlist?.revision || '',
    settingsRevision: Number(device.settings_revision || 1),
    powerOn: Boolean(device.power_on),
    reloadAt: Number(device.reload_at || 0),
    apkCheckAt: Number(device.apk_check_at || 0),
  };
}

// -------------------- APK RELEASES --------------------
export async function listApkReleases() {
  if (USE_FIREBASE) {
    const snap = await firestore.collection('apk_releases').orderBy('version_code', 'desc').get();
    return snap.docs.map((d) => d.data());
  }
  return sqliteDb.prepare('SELECT * FROM apk_releases ORDER BY version_code DESC').all();
}

export async function getLatestApkRelease() {
  if (USE_FIREBASE) {
    const snap = await firestore.collection('apk_releases').orderBy('version_code', 'desc').limit(1).get();
    return snap.empty ? null : snap.docs[0].data();
  }
  return sqliteDb.prepare('SELECT * FROM apk_releases ORDER BY version_code DESC LIMIT 1').get() || null;
}

export async function getApkRelease(id) {
  if (USE_FIREBASE) {
    const doc = await firestore.collection('apk_releases').doc(id).get();
    return doc.exists ? doc.data() : null;
  }
  return sqliteDb.prepare('SELECT * FROM apk_releases WHERE id = ?').get(id) || null;
}

export async function createApkRelease(data) {
  if (USE_FIREBASE) {
    const existing = await firestore
      .collection('apk_releases')
      .where('version_code', '==', data.version_code)
      .limit(1)
      .get();
    if (!existing.empty) {
      throw new Error(`version_code ${data.version_code} already exists`);
    }
    await firestore.collection('apk_releases').doc(data.id).set(data);
    return data;
  }

  sqliteDb
    .prepare(
      `INSERT INTO apk_releases (id, version_code, version_name, filename, download_url, size_bytes, sha256, changelog, mandatory, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      data.id,
      data.version_code,
      data.version_name,
      data.filename,
      data.download_url,
      data.size_bytes,
      data.sha256,
      data.changelog,
      data.mandatory,
      data.created_at
    );
  return getApkRelease(data.id);
}

export async function deleteApkRelease(id) {
  if (USE_FIREBASE) {
    await firestore.collection('apk_releases').doc(id).delete();
    return;
  }
  sqliteDb.prepare('DELETE FROM apk_releases WHERE id = ?').run(id);
}
