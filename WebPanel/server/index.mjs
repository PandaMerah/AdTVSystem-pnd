import express from 'express';
import cors from 'cors';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { put } from '@vercel/blob';
import {
  ensureDb,
  USE_FIREBASE,
  getUploadsDir,
  getApkDir,
  ALLOWED_ORIENTATIONS,
  ALLOWED_PLAYLIST_LAYOUTS,
  ValidationError,
  listMedia,
  getMedia,
  createMedia,
  deleteMedia,
  listPlaylists,
  getPlaylistWithItems,
  createPlaylist,
  updatePlaylist,
  replacePlaylistItems,
  deletePlaylist,
  listDevices,
  getDevice,
  createDevice,
  updateDevice,
  deleteDevice,
  registerDeviceByCode,
  upsertDeviceHeartbeat,
  setDeviceCommandTimestamp,
  applyDeviceCommand,
  setDeviceOfflineAlertSent,
  getPlayerConfigForDevice,
  getPlayerRevision,
  sanitizeDeviceForApi,
  sanitizeDeviceForPlayer,
  maskDriveConfig,
  getStandardDriveConfig,
  setStandardDriveConfig,
  normalizeRegistrationCode,
  parseStrictFiniteNumber,
  parsePowerOnValue,
  listApkReleases,
  getLatestApkRelease,
  getApkRelease,
  createApkRelease,
  deleteApkRelease,
} from './db.mjs';
import { verifyCredentials, issueToken, requireAuth } from './auth.mjs';
import { createMailerFromEnv } from './alerts/mailer.mjs';
import {
  evaluateOfflineAlerts,
  startOfflineMonitor,
  stopOfflineMonitor,
} from './alerts/offlineMonitor.mjs';
import {
  googleDriveAdapter,
  DriveUploadError,
  detectUploadedMediaType,
} from './storage/googleDrive.mjs';
import {
  parseSocialUrl,
  validateHttpUrl,
  readSocialLinks,
  addSocialLink,
  removeSocialLink,
  withSocialSyncLock,
} from './storage/socialLinks.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(__dirname, '..', 'dist');
const PORT = Number(process.env.PORT || 3001);
const USE_BLOB = Boolean(process.env.BLOB_READ_WRITE_TOKEN);
const ONLINE_THRESHOLD_MS = 65_000;
const ALLOWED_ORIENTATION_SET = new Set(ALLOWED_ORIENTATIONS);
const ALLOWED_PLAYLIST_LAYOUT_SET = new Set(ALLOWED_PLAYLIST_LAYOUTS);

function parseOptionalNow(rawNow) {
  const parsed = parseStrictFiniteNumber(rawNow);
  return parsed !== null && parsed > 0 ? parsed : Date.now();
}

function validateSoundDisplaySettingsInput(sd) {
  if (sd === undefined) return null;
  if (!sd || typeof sd !== 'object' || Array.isArray(sd)) {
    return 'sound_display_settings must be an object';
  }
  if (sd.orientation !== undefined) {
    if (typeof sd.orientation !== 'string' || !ALLOWED_ORIENTATION_SET.has(sd.orientation)) {
      return `Invalid orientation; must be one of: ${ALLOWED_ORIENTATIONS.join(', ')}`;
    }
  }
  if (sd.volume !== undefined) {
    if (parseStrictFiniteNumber(sd.volume) === null) {
      return 'sound_display_settings.volume must be a finite number';
    }
  }
  if (sd.brightness !== undefined) {
    if (parseStrictFiniteNumber(sd.brightness) === null) {
      return 'sound_display_settings.brightness must be a finite number';
    }
  }
  return null;
}

const PLAYLIST_STRING_FIELDS = [
  'ticker_text',
  'bg_color',
  'accent_color',
  'branding_title',
  'sidebar_title',
  'sidebar_body',
];

function validatePlaylistFields(body, { requireNameDefault = false } = {}) {
  if (body === undefined) return null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return 'Request body must be a JSON object';
  }

  if (body.name !== undefined || !requireNameDefault) {
    if (body.name !== undefined) {
      if (typeof body.name !== 'string') {
        return 'name must be a string';
      }
      if (body.name.trim() === '') {
        return 'name must be a non-empty string';
      }
    }
  }

  for (const field of PLAYLIST_STRING_FIELDS) {
    if (body[field] !== undefined && typeof body[field] !== 'string') {
      return `${field} must be a string`;
    }
  }

  if (body.layout !== undefined) {
    if (typeof body.layout !== 'string' || !ALLOWED_PLAYLIST_LAYOUT_SET.has(body.layout)) {
      return `Invalid layout; must be one of: ${ALLOWED_PLAYLIST_LAYOUTS.join(', ')}`;
    }
  }

  if (body.ticker_speed !== undefined) {
    if (parseStrictFiniteNumber(body.ticker_speed) === null) {
      return 'ticker_speed must be a finite number';
    }
  }

  if (body.show_clock !== undefined && parsePowerOnValue(body.show_clock) === null) {
    return 'show_clock must be a boolean or 0/1';
  }
  if (body.show_branding !== undefined && parsePowerOnValue(body.show_branding) === null) {
    return 'show_branding must be a boolean or 0/1';
  }

  return null;
}

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function formatStandardDriveResponse(rawCfg) {
  const masked = maskDriveConfig(rawCfg);
  if (!masked) {
    return {
      enabled: false,
      mode: 'mock',
      folderId: '',
      hasClientSecret: false,
      hasRefreshToken: false,
    };
  }
  return {
    ...masked,
    hasClientSecret: Boolean(rawCfg?.clientSecret),
    hasRefreshToken: Boolean(rawCfg?.refreshToken),
  };
}

async function unlinkIfExists(filePath) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      await fs.promises.unlink(filePath);
    }
  } catch {
    // ignore cleanup error
  }
}

export const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));

const SAFE_INLINE_UPLOAD_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.avif',
  '.mp4',
  '.webm',
  '.mov',
  '.m4v',
  '.ogv',
  '.pdf',
]);

const staticUploadHandlers = new Map();
function getStaticUploadsHandler(dir) {
  if (!staticUploadHandlers.has(dir)) {
    staticUploadHandlers.set(
      dir,
      express.static(dir, {
        maxAge: '7d',
        setHeaders(res, filePath) {
          res.setHeader('X-Content-Type-Options', 'nosniff');
          const ext = path.extname(filePath).toLowerCase();
          if (!SAFE_INLINE_UPLOAD_EXTENSIONS.has(ext)) {
            res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
            res.setHeader('Content-Disposition', 'attachment');
          }
        },
      })
    );
  }
  return staticUploadHandlers.get(dir);
}

if (!USE_BLOB) {
  app.use('/uploads', (req, res, next) => {
    const dir = getUploadsDir();
    return getStaticUploadsHandler(dir)(req, res, next);
  });
}

let alertMailer = createMailerFromEnv();

export function setAlertMailer(mailer) {
  alertMailer = mailer || createMailerFromEnv();
}

export function getAlertMailer() {
  return alertMailer;
}

app.get('/api/health', async (_req, res) => {
  try {
    await ensureDb();
    res.json({ ok: true, backend: USE_FIREBASE ? 'firebase-firestore' : 'sqlite', vercel: Boolean(process.env.VERCEL) });
  } catch (err) {
    res.status(500).json({
      ok: false,
      backend: USE_FIREBASE ? 'firebase-firestore' : 'sqlite',
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

app.use('/api', async (_req, _res, next) => {
  try {
    await ensureDb();
    next();
  } catch (err) {
    next(err);
  }
});

// SSE clients map: deviceId -> Set<res>
const sseClients = new Map();

function removeSseClient(deviceId, res) {
  const set = sseClients.get(deviceId);
  if (!set) return;
  set.delete(res);
  if (set.size === 0) {
    sseClients.delete(deviceId);
  }
}

function safeSseWrite(deviceId, res, chunk) {
  if (!res || res.writableEnded || res.destroyed) {
    removeSseClient(deviceId, res);
    return false;
  }
  try {
    res.write(chunk);
    return true;
  } catch {
    removeSseClient(deviceId, res);
    return false;
  }
}

function broadcastSSE(event, data, targetDeviceId = null) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  if (targetDeviceId) {
    const clients = sseClients.get(targetDeviceId);
    if (clients) {
      for (const res of [...clients]) {
        safeSseWrite(targetDeviceId, res, payload);
      }
    }
    return;
  }
  for (const [deviceId, clients] of [...sseClients.entries()]) {
    for (const res of [...clients]) {
      safeSseWrite(deviceId, res, payload);
    }
  }
}

function computeDeviceStats(devices, now = Date.now()) {
  let online = 0;
  let registered = 0;
  for (const d of devices) {
    const lastSeen = Number(d.last_seen || 0);
    if (lastSeen > 0 && now - lastSeen < ONLINE_THRESHOLD_MS) {
      online += 1;
    }
    if (Number(d.registered) === 1) {
      registered += 1;
    }
  }
  const total = devices.length;
  return {
    total,
    online,
    offline: total - online,
    registered,
    unregistered: total - registered,
  };
}

function enrichDeviceForAdmin(device, now = Date.now()) {
  const sanitized = sanitizeDeviceForApi(device);
  const lastSeen = Number(sanitized.last_seen || 0);
  return {
    ...sanitized,
    last_seen: lastSeen,
    online: lastSeen > 0 && now - lastSeen < ONLINE_THRESHOLD_MS,
    sseConnected: Boolean(sseClients.get(sanitized.id)?.size),
  };
}

function sanitizeUploadExt(originalname) {
  const cleaned = String(originalname || '').replace(/[\r\n\0]/g, '');
  const ext = path.extname(cleaned);
  return /^\.[a-zA-Z0-9]{1,16}$/.test(ext) ? ext : '';
}

const uploadStorage = USE_BLOB
  ? multer.memoryStorage()
  : multer.diskStorage({
      destination: (_req, _file, cb) => {
        const dir = getUploadsDir();
        fs.mkdirSync(dir, { recursive: true });
        cb(null, dir);
      },
      filename: (_req, file, cb) => {
        const ext = sanitizeUploadExt(file.originalname);
        cb(null, `${Date.now()}-${crypto.randomUUID().slice(0, 8)}${ext}`);
      },
    });

const apkStorage = USE_BLOB
  ? multer.memoryStorage()
  : multer.diskStorage({
      destination: (_req, _file, cb) => {
        const dir = getApkDir();
        fs.mkdirSync(dir, { recursive: true });
        cb(null, dir);
      },
      filename: (_req, file, cb) => {
        const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
        cb(null, `${Date.now()}-${safeName}`);
      },
    });

const mediaUpload = multer({ storage: uploadStorage, limits: { fileSize: 500 * 1024 * 1024 } });
const apkUpload = multer({ storage: apkStorage, limits: { fileSize: 300 * 1024 * 1024 } });

// -------------------- AUTH --------------------
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!verifyCredentials(username, password)) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  return res.json({ token: issueToken(username), username });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ username: req.user.sub, backend: USE_FIREBASE ? 'firebase-firestore' : 'sqlite' });
});

// -------------------- SSE STREAM --------------------
app.get('/api/events', (req, res) => {
  const deviceId = String(req.query.deviceId || 'default-tv');
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  if (!sseClients.has(deviceId)) {
    sseClients.set(deviceId, new Set());
  }
  sseClients.get(deviceId).add(res);

  const cleanup = () => removeSseClient(deviceId, res);
  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);

  safeSseWrite(deviceId, res, `event: connected\ndata: ${JSON.stringify({ deviceId, ts: Date.now() })}\n\n`);
});

// -------------------- PUBLIC PLAYER APIs --------------------
function formatPlayerConfigResponse(config) {
  return {
    registered: Boolean(config.registered),
    registrationCode: config.registrationCode || null,
    device: sanitizeDeviceForPlayer(config.device),
    playlist: config.registered ? config.playlist : null,
    emergencyContact: config.emergencyContact,
    serverTime: config.serverTime,
  };
}

app.post('/api/player/register-session', async (req, res) => {
  const rawId = typeof req.body?.deviceId === 'string' ? req.body.deviceId.trim() : '';
  const deviceId = rawId || `tv-${crypto.randomUUID().slice(0, 8)}`;
  const config = await getPlayerConfigForDevice(deviceId);
  res.json(formatPlayerConfigResponse(config));
});

app.get('/api/player/:deviceId', async (req, res) => {
  const config = await getPlayerConfigForDevice(req.params.deviceId);
  res.json(formatPlayerConfigResponse(config));
});

app.get('/api/player/:deviceId/revision', async (req, res) => {
  const rev = await getPlayerRevision(req.params.deviceId);
  res.json(rev);
});

app.post('/api/devices/:deviceId/heartbeat', async (req, res) => {
  const { deviceId } = req.params;
  const body = req.body || {};
  const ip =
    (typeof body.ipAddress === 'string' && body.ipAddress.trim()) ||
    req.headers['x-forwarded-for']?.toString().split(',')[0].trim() ||
    req.socket?.remoteAddress ||
    '';

  const result = await upsertDeviceHeartbeat(deviceId, {
    versionCode: body.versionCode,
    versionName: body.versionName,
    isDeviceOwner: body.isDeviceOwner,
    ipAddress: ip,
    resolution: body.resolution,
    currentSlide: body.currentSlide,
    ramTotalMb: body.ramTotalMb,
    ramFreeMb: body.ramFreeMb,
    storageTotalMb: body.storageTotalMb,
    storageFreeMb: body.storageFreeMb,
    uptimeSec: body.uptimeSec,
    softwareVersion: body.softwareVersion,
    orientation: body.orientation,
    hardwareVersion: body.hardwareVersion,
  });

  res.json({
    ok: true,
    serverTime: result.serverTime,
    registered: Boolean(result.registered),
  });
});

// -------------------- PUBLIC APK OTA APIs --------------------
app.get('/api/apk/latest', async (req, res) => {
  const latest = await getLatestApkRelease();
  if (!latest) {
    return res.status(404).json({ error: 'No APK release published yet' });
  }
  const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const proto = rawProto === 'https' || rawProto === 'http' ? rawProto : (req.protocol === 'https' ? 'https' : 'http');

  const rawHost = String(req.headers['x-forwarded-host'] || req.get('host') || 'localhost')
    .split(',')[0]
    .trim();
  const fallbackHost = req.get('host') || 'localhost';
  const host =
    /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost) || /^\[[0-9a-fA-F:]+\](:\d{1,5})?$/.test(rawHost)
      ? rawHost
      : fallbackHost;
  const baseUrl = `${proto}://${host}`;

  res.json({
    id: latest.id,
    versionCode: Number(latest.version_code),
    versionName: latest.version_name,
    filename: latest.filename,
    sizeBytes: Number(latest.size_bytes),
    sha256: latest.sha256,
    changelog: latest.changelog,
    mandatory: Boolean(latest.mandatory),
    downloadUrl: latest.download_url || `${baseUrl}/api/apk/download/${encodeURIComponent(latest.filename)}`,
    createdAt: Number(latest.created_at),
  });
});

app.get('/api/apk/download/:filename', (req, res) => {
  const safeFile = path.basename(req.params.filename);
  const fullPath = path.join(getApkDir(), safeFile);
  if (!fs.existsSync(fullPath)) {
    return res.status(404).json({ error: 'APK file not found on local disk' });
  }
  res.setHeader('Content-Type', 'application/vnd.android.package-archive');
  res.setHeader('Content-Disposition', `attachment; filename="${safeFile}"`);
  fs.createReadStream(fullPath).pipe(res);
});

// -------------------- ADMIN: STORAGE (GOOGLE DRIVE) --------------------
app.get('/api/admin/storage/drive', requireAuth, async (_req, res) => {
  const cfg = await getStandardDriveConfig();
  res.json(formatStandardDriveResponse(cfg));
});

app.put('/api/admin/storage/drive', requireAuth, async (req, res) => {
  if (!isPlainObject(req.body)) {
    return res.status(400).json({ error: 'Request body must be a JSON object' });
  }
  const saved = await setStandardDriveConfig(req.body);
  res.json(formatStandardDriveResponse(saved));
});

// -------------------- ADMIN: MEDIA --------------------
const ALLOWED_URL_MEDIA_TYPES = new Set([
  'image',
  'video',
  'document',
  'web',
  'youtube',
  'tiktok',
  'instagram',
]);
const SOCIAL_MEDIA_TYPES = new Set(['youtube', 'tiktok', 'instagram']);

app.get('/api/admin/media', requireAuth, async (_req, res) => {
  const result = await withSocialSyncLock(async () => {
    const [dbMedia, socialData] = await Promise.all([listMedia(), readSocialLinks()]);
    const existingIds = new Set(dbMedia.map((m) => m.id));
    let backfilled = false;

    for (const link of socialData.links) {
      if (!link || typeof link !== 'object') continue;
      const linkId = link.id ? String(link.id) : '';
      if (!linkId || existingIds.has(linkId)) continue;
      if (!SOCIAL_MEDIA_TYPES.has(link.type)) continue;
      const parsed = parseSocialUrl(link.url, link.type);
      if (!parsed) continue;
      if (await getMedia(linkId)) {
        existingIds.add(linkId);
        continue;
      }
      await createMedia(
        {
          id: linkId,
          title: String(link.title || link.type),
          type: link.type,
          url: parsed.originalUrl,
          filename: null,
          mime_type: null,
          size_bytes: 0,
          embed_url: link.embedUrl || link.embed_url || parsed.embedUrl,
          storage_account: 'social-json',
          storage_provider: 'social-json',
          drive_file_id: null,
          screen_id: null,
          created_at: Number(link.createdAt || link.created_at || Date.now()),
        },
        { ignoreConflict: true }
      );
      existingIds.add(linkId);
      backfilled = true;
    }

    return backfilled ? await listMedia() : dbMedia;
  });

  res.json(result);
});

app.get('/api/admin/media/social-links', requireAuth, async (_req, res) => {
  res.json(await readSocialLinks());
});

app.post('/api/admin/media/upload', requireAuth, mediaUpload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  const diskPath = !USE_BLOB ? req.file.path : null;
  let keepLocalFile = false;

  try {
    const detected = detectUploadedMediaType(req.file.mimetype, req.file.originalname);
    const id = `media-${crypto.randomUUID().slice(0, 8)}`;
    const rawTitle =
      typeof req.body?.title === 'string'
        ? req.body.title.replace(/[\r\n\0]+/g, ' ').trim()
        : '';
    const fallbackTitle = String(req.file.originalname || '')
      .replace(/[\r\n\0]+/g, ' ')
      .trim();
    const title = rawTitle || fallbackTitle || id;
    const screenId =
      typeof req.body?.screenId === 'string' && req.body.screenId.trim()
        ? req.body.screenId.trim()
        : null;
    const storageMode = req.body?.storageMode;

    const screenDevice = screenId ? await getDevice(screenId) : null;
    const standardDriveConfig = await getStandardDriveConfig();

    const driveResult = await googleDriveAdapter.uploadMedia({
      buffer: USE_BLOB ? req.file.buffer : undefined,
      filePath: diskPath || undefined,
      filename: req.file.originalname || req.file.filename || id,
      mimeType: detected.mimeType,
      mediaId: id,
      storageMode,
      screenDevice,
      standardDriveConfig,
    });

    let url = driveResult.url;
    let storedFilename = null;
    let shouldKeepLocalFile = false;

    if (driveResult.storageAccount === 'local') {
      if (USE_BLOB) {
        const ext = sanitizeUploadExt(req.file.originalname);
        const blob = await put(`media/${id}${ext}`, req.file.buffer, {
          access: 'public',
          contentType: detected.mimeType,
        });
        url = blob.url;
      } else {
        storedFilename = req.file.filename;
        url = `/uploads/${req.file.filename}`;
        shouldKeepLocalFile = true;
      }
    }

    const created = await createMedia({
      id,
      title,
      type: detected.type,
      url,
      filename: storedFilename,
      mime_type: detected.mimeType,
      size_bytes: req.file.size,
      embed_url: null,
      storage_account: driveResult.storageAccount,
      storage_provider: driveResult.storageProvider,
      drive_file_id: driveResult.driveFileId,
      screen_id: screenId,
      created_at: Date.now(),
    });

    keepLocalFile = shouldKeepLocalFile;
    res.status(201).json(created);
  } catch (err) {
    if (err instanceof DriveUploadError || err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    throw err;
  } finally {
    if (!keepLocalFile) {
      await unlinkIfExists(diskPath);
    }
  }
});

app.post('/api/admin/media/url', requireAuth, async (req, res) => {
  if (!isPlainObject(req.body)) {
    return res.status(400).json({ error: 'Request body must be a JSON object' });
  }

  const rawTitle = req.body.title;
  const rawUrl = req.body.url;
  const rawType = req.body.type === undefined ? 'web' : req.body.type;

  if (typeof rawTitle !== 'string' || typeof rawUrl !== 'string') {
    return res.status(400).json({ error: 'title and url must be strings' });
  }

  const title = rawTitle.trim();
  const url = rawUrl.trim();
  if (!title || !url) {
    return res.status(400).json({ error: 'title and url are required' });
  }

  if (typeof rawType !== 'string' || !ALLOWED_URL_MEDIA_TYPES.has(rawType)) {
    return res.status(400).json({ error: 'Invalid media type' });
  }

  if (!validateHttpUrl(url)) {
    return res.status(400).json({ error: 'Invalid or unsafe URL; only http and https URLs are allowed' });
  }

  const id = `media-${crypto.randomUUID().slice(0, 8)}`;
  const now = Date.now();

  if (SOCIAL_MEDIA_TYPES.has(rawType)) {
    const parsedSocial = parseSocialUrl(url, rawType);
    if (!parsedSocial) {
      return res.status(400).json({ error: `Invalid ${rawType} video URL` });
    }

    const created = await withSocialSyncLock(async () => {
      await addSocialLink({
        id,
        title,
        type: rawType,
        url: parsedSocial.originalUrl,
        embedUrl: parsedSocial.embedUrl,
        videoId: parsedSocial.videoId,
        createdAt: now,
      });

      try {
        return await createMedia({
          id,
          title,
          type: rawType,
          url: parsedSocial.originalUrl,
          filename: null,
          mime_type: null,
          size_bytes: 0,
          embed_url: parsedSocial.embedUrl,
          storage_account: 'social-json',
          storage_provider: 'social-json',
          drive_file_id: null,
          screen_id: null,
          created_at: now,
        });
      } catch (err) {
        await removeSocialLink(id);
        throw err;
      }
    });
    return res.status(201).json(created);
  }

  const created = await createMedia({
    id,
    title,
    type: rawType,
    url,
    filename: null,
    mime_type: rawType === 'document' ? 'application/pdf' : null,
    size_bytes: 0,
    embed_url: null,
    storage_account: 'external-url',
    storage_provider: 'external-url',
    drive_file_id: null,
    screen_id: null,
    created_at: now,
  });
  return res.status(201).json(created);
});

app.delete('/api/admin/media/:id', requireAuth, async (req, res) => {
  const media = await withSocialSyncLock(async () => {
    const existing = await getMedia(req.params.id);
    if (!existing) return null;

    if (SOCIAL_MEDIA_TYPES.has(existing.type)) {
      await removeSocialLink(existing.id);
    }

    await deleteMedia(existing.id);
    return existing;
  });

  if (!media) return res.status(404).json({ error: 'Media not found' });

  if (media.filename && !USE_BLOB) {
    const filePath = path.join(getUploadsDir(), path.basename(media.filename));
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }

  broadcastSSE('config-updated', { reason: 'media-deleted', ts: Date.now() });
  res.json({ ok: true });
});

// -------------------- ADMIN: PLAYLISTS --------------------
app.get('/api/admin/playlists', requireAuth, async (_req, res) => {
  res.json(await listPlaylists());
});

app.get('/api/admin/playlists/:id', requireAuth, async (req, res) => {
  const playlist = await getPlaylistWithItems(req.params.id);
  if (!playlist) return res.status(404).json({ error: 'Playlist not found' });
  res.json(playlist);
});

app.post('/api/admin/playlists', requireAuth, async (req, res) => {
  const validationError = validatePlaylistFields(req.body, { requireNameDefault: true });
  if (validationError) {
    return res.status(400).json({ error: validationError });
  }

  const {
    name = 'New Playlist',
    layout = 'fullscreen',
    ticker_text = '',
    ticker_speed = 35,
    bg_color = '#09090b',
    accent_color = '#6366f1',
    show_clock = 1,
    show_branding = 1,
    branding_title = 'AdTV Signage',
    sidebar_title = 'Info Panel',
    sidebar_body = '',
  } = req.body || {};

  const parsedSpeed = parseStrictFiniteNumber(ticker_speed);
  if (parsedSpeed === null) {
    return res.status(400).json({ error: 'ticker_speed must be a finite number' });
  }
  const parsedShowClock = parsePowerOnValue(show_clock);
  if (parsedShowClock === null) {
    return res.status(400).json({ error: 'show_clock must be a boolean or 0/1' });
  }
  const parsedShowBranding = parsePowerOnValue(show_branding);
  if (parsedShowBranding === null) {
    return res.status(400).json({ error: 'show_branding must be a boolean or 0/1' });
  }

  const created = await createPlaylist({
    id: `pl-${crypto.randomUUID().slice(0, 8)}`,
    name: name.trim(),
    layout,
    ticker_text,
    ticker_speed: parsedSpeed,
    bg_color,
    accent_color,
    show_clock: parsedShowClock,
    show_branding: parsedShowBranding,
    branding_title,
    sidebar_title,
    sidebar_body,
    revision: crypto.randomUUID().slice(0, 8),
    updated_at: Date.now(),
  });

  res.status(201).json(created);
});

app.put('/api/admin/playlists/:id', requireAuth, async (req, res) => {
  const validationError = validatePlaylistFields(req.body);
  if (validationError) {
    return res.status(400).json({ error: validationError });
  }

  const body = { ...(req.body || {}) };
  if (body.name !== undefined) {
    body.name = body.name.trim();
  }
  if (body.ticker_speed !== undefined) {
    body.ticker_speed = parseStrictFiniteNumber(body.ticker_speed);
  }
  if (body.show_clock !== undefined) {
    body.show_clock = parsePowerOnValue(body.show_clock);
  }
  if (body.show_branding !== undefined) {
    body.show_branding = parsePowerOnValue(body.show_branding);
  }

  const updated = await updatePlaylist(req.params.id, body);
  if (!updated) return res.status(404).json({ error: 'Playlist not found' });
  broadcastSSE('config-updated', { playlistId: req.params.id, revision: updated.revision, ts: Date.now() });
  res.json(updated);
});

app.put('/api/admin/playlists/:id/items', requireAuth, async (req, res) => {
  if (!Array.isArray(req.body?.items)) {
    return res.status(400).json({ error: 'items must be an array' });
  }
  try {
    const updated = await replacePlaylistItems(req.params.id, req.body.items);
    if (!updated) return res.status(404).json({ error: 'Playlist not found' });
    broadcastSSE('config-updated', { playlistId: req.params.id, revision: updated.revision, ts: Date.now() });
    res.json(updated);
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    throw err;
  }
});

app.delete('/api/admin/playlists/:id', requireAuth, async (req, res) => {
  if (req.params.id === 'default-playlist') {
    return res.status(409).json({ error: 'Cannot delete default playlist' });
  }
  await deletePlaylist(req.params.id);
  broadcastSSE('config-updated', { reason: 'playlist-deleted', ts: Date.now() });
  res.json({ ok: true });
});

// -------------------- ADMIN: DASHBOARD, DEVICES & ALERTS --------------------
app.get('/api/admin/dashboard', requireAuth, async (req, res) => {
  const [devices, playlists, media, apks] = await Promise.all([
    listDevices(),
    listPlaylists(),
    listMedia(),
    listApkReleases(),
  ]);
  const now = parseOptionalNow(req.query?.now);
  const stats = computeDeviceStats(devices, now);
  const enriched = devices.map((d) => enrichDeviceForAdmin(d, now));
  res.json({
    stats,
    devices: enriched,
    counts: {
      playlists: playlists.length,
      media: media.length,
      apks: apks.length,
    },
  });
});

app.get('/api/admin/devices', requireAuth, async (req, res) => {
  const rows = await listDevices();
  const now = parseOptionalNow(req.query?.now);
  const enriched = rows.map((d) => enrichDeviceForAdmin(d, now));
  if (req.query.includeStats === '1' || req.query.includeStats === 'true') {
    return res.json({
      devices: enriched,
      stats: computeDeviceStats(rows, now),
    });
  }
  res.json(enriched);
});

app.post('/api/admin/devices/register', requireAuth, async (req, res) => {
  const body = req.body || {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'Request body must be a JSON object' });
  }
  const { registrationCode, name, location, playlist_id, drive_config } = body;
  if (registrationCode !== undefined && typeof registrationCode !== 'string') {
    return res.status(400).json({ error: 'registrationCode must be a string' });
  }
  if (name !== undefined && typeof name !== 'string') {
    return res.status(400).json({ error: 'name must be a string' });
  }
  if (location !== undefined && typeof location !== 'string') {
    return res.status(400).json({ error: 'location must be a string' });
  }
  if (playlist_id !== undefined && playlist_id !== null && typeof playlist_id !== 'string') {
    return res.status(400).json({ error: 'playlist_id must be a string or null' });
  }
  if (drive_config !== undefined && drive_config !== null && !isPlainObject(drive_config)) {
    return res.status(400).json({ error: 'drive_config must be an object or null' });
  }

  const normalizedCode = normalizeRegistrationCode(registrationCode);
  if (!normalizedCode) {
    return res.status(400).json({ error: 'Registration code is required' });
  }

  if (playlist_id !== undefined && playlist_id !== null && playlist_id !== '') {
    const targetPlaylist = await getPlaylistWithItems(playlist_id);
    if (!targetPlaylist) {
      return res.status(400).json({ error: 'Playlist not found' });
    }
  }

  const result = await registerDeviceByCode(normalizedCode, {
    name,
    location,
    playlist_id,
    drive_config,
    registered_by: req.user?.sub || 'admin',
  });

  if (result.status === 'not_found') {
    return res.status(404).json({ error: 'Invalid registration code' });
  }
  if (result.status === 'already_registered') {
    return res.status(409).json({ error: 'Screen already registered' });
  }

  const now = Date.now();
  const enriched = enrichDeviceForAdmin(result.device, now);
  broadcastSSE('registered', { deviceId: enriched.id, registered: true, ts: now }, enriched.id);
  broadcastSSE(
    'config-updated',
    { deviceId: enriched.id, settingsRevision: enriched.settings_revision, ts: now },
    enriched.id
  );
  res.json({ device: enriched });
});

app.post('/api/admin/devices', requireAuth, async (req, res) => {
  if (req.body !== undefined && (!req.body || typeof req.body !== 'object' || Array.isArray(req.body))) {
    return res.status(400).json({ error: 'Request body must be a JSON object' });
  }
  const body = req.body || {};

  if (body.id !== undefined) {
    if (typeof body.id !== 'string') {
      return res.status(400).json({ error: 'id must be a string' });
    }
    if (body.id.trim() === '') {
      return res.status(400).json({ error: 'id must be a non-empty string' });
    }
  }
  if (body.name !== undefined) {
    if (typeof body.name !== 'string') {
      return res.status(400).json({ error: 'name must be a string' });
    }
    if (body.name.trim() === '') {
      return res.status(400).json({ error: 'name must be a non-empty string' });
    }
  }
  if (body.location !== undefined && typeof body.location !== 'string') {
    return res.status(400).json({ error: 'location must be a string' });
  }
  if (body.offline_alert_email !== undefined && typeof body.offline_alert_email !== 'string') {
    return res.status(400).json({ error: 'offline_alert_email must be a string' });
  }
  if (body.playlist_id !== undefined && body.playlist_id !== null && typeof body.playlist_id !== 'string') {
    return res.status(400).json({ error: 'playlist_id must be a string or null' });
  }
  if (body.drive_config !== undefined && body.drive_config !== null && !isPlainObject(body.drive_config)) {
    return res.status(400).json({ error: 'drive_config must be an object or null' });
  }
  if (body.power_on !== undefined && parsePowerOnValue(body.power_on) === null) {
    return res.status(400).json({ error: 'power_on must be a boolean or 0/1' });
  }
  const parsedPowerOn = body.power_on !== undefined ? parsePowerOnValue(body.power_on) : 1;

  const deviceId =
    body.id !== undefined ? body.id.trim() : `tv-${crypto.randomUUID().slice(0, 6)}`;
  const playlistId = body.playlist_id ? body.playlist_id.trim() || null : null;

  const sdError = validateSoundDisplaySettingsInput(body.sound_display_settings);
  if (sdError) {
    return res.status(400).json({ error: sdError });
  }
  let alertMinutes = 0;
  if (body.offline_alert_minutes !== undefined) {
    const parsedAlert = parseStrictFiniteNumber(body.offline_alert_minutes);
    if (parsedAlert === null) {
      return res.status(400).json({ error: 'offline_alert_minutes must be a finite number' });
    }
    alertMinutes = Math.max(0, parsedAlert);
  }

  if (await getDevice(deviceId)) {
    return res.status(409).json({ error: 'Device already exists' });
  }

  if (playlistId) {
    const existingPlaylist = await getPlaylistWithItems(playlistId);
    if (!existingPlaylist) {
      return res.status(400).json({ error: 'Playlist not found' });
    }
  }

  const now = Date.now();
  const created = await createDevice({
    id: deviceId,
    name: body.name !== undefined ? body.name.trim() : deviceId,
    location: body.location !== undefined ? body.location.trim() : '',
    playlist_id: playlistId,
    registered: 1,
    registration_code: null,
    registered_at: now,
    registered_by: req.user?.sub || 'admin',
    power_on: parsedPowerOn,
    settings_revision: 1,
    network_settings: body.network_settings || {},
    sound_display_settings: body.sound_display_settings,
    working_hours: body.working_hours,
    offline_alert_minutes: alertMinutes,
    offline_alert_email: body.offline_alert_email !== undefined ? body.offline_alert_email.trim() : '',
    emergency_contact: body.emergency_contact,
    drive_config: body.drive_config ?? null,
    version_code: 0,
    version_name: 'unknown',
    is_device_owner: 0,
    ip_address: '',
    resolution: '',
    current_slide: '',
    last_seen: 0,
    reload_at: 0,
    apk_check_at: 0,
  });
  res.status(201).json(enrichDeviceForAdmin(created, now));
});

app.put('/api/admin/devices/:id', requireAuth, async (req, res) => {
  if (req.body !== undefined && (!req.body || typeof req.body !== 'object' || Array.isArray(req.body))) {
    return res.status(400).json({ error: 'Request body must be a JSON object' });
  }
  const body = req.body || {};

  if (body.name !== undefined) {
    if (typeof body.name !== 'string') {
      return res.status(400).json({ error: 'name must be a string' });
    }
    if (body.name.trim() === '') {
      return res.status(400).json({ error: 'name must be a non-empty string' });
    }
  }
  if (body.location !== undefined && typeof body.location !== 'string') {
    return res.status(400).json({ error: 'location must be a string' });
  }
  if (body.offline_alert_email !== undefined && typeof body.offline_alert_email !== 'string') {
    return res.status(400).json({ error: 'offline_alert_email must be a string' });
  }
  if (body.playlist_id !== undefined && body.playlist_id !== null && typeof body.playlist_id !== 'string') {
    return res.status(400).json({ error: 'playlist_id must be a string or null' });
  }
  if (body.drive_config !== undefined && body.drive_config !== null && !isPlainObject(body.drive_config)) {
    return res.status(400).json({ error: 'drive_config must be an object or null' });
  }
  if (body.power_on !== undefined && parsePowerOnValue(body.power_on) === null) {
    return res.status(400).json({ error: 'power_on must be a boolean or 0/1' });
  }

  const sdError = validateSoundDisplaySettingsInput(body.sound_display_settings);
  if (sdError) {
    return res.status(400).json({ error: sdError });
  }
  if (body.offline_alert_minutes !== undefined && parseStrictFiniteNumber(body.offline_alert_minutes) === null) {
    return res.status(400).json({ error: 'offline_alert_minutes must be a finite number' });
  }
  if (body.playlist_id !== undefined && body.playlist_id !== null && body.playlist_id !== '') {
    const existingPlaylist = await getPlaylistWithItems(body.playlist_id);
    if (!existingPlaylist) {
      return res.status(400).json({ error: 'Playlist not found' });
    }
  }

  const updated = await updateDevice(req.params.id, body);
  if (!updated) return res.status(404).json({ error: 'Device not found' });

  const now = Date.now();
  broadcastSSE(
    'config-updated',
    { deviceId: req.params.id, settingsRevision: updated.settings_revision, ts: now },
    req.params.id
  );
  res.json(enrichDeviceForAdmin(updated, now));
});

app.delete('/api/admin/devices/:id', requireAuth, async (req, res) => {
  await deleteDevice(req.params.id);
  res.json({ ok: true });
});

app.post('/api/admin/devices/:id/command', requireAuth, async (req, res) => {
  if (!isPlainObject(req.body)) {
    return res.status(400).json({ error: 'Request body must be a JSON object' });
  }
  const { command = 'reload' } = req.body;
  if (typeof command !== 'string' || !['reload', 'apk-update', 'power-off', 'power-on'].includes(command)) {
    return res.status(400).json({ error: 'Unknown command' });
  }

  const target = req.params.id === 'all' ? null : req.params.id;
  const now = Date.now();
  const applied = await applyDeviceCommand(target, command, now);
  if (target !== null && !applied) {
    return res.status(404).json({ error: 'Device not found' });
  }

  if (command === 'reload') {
    broadcastSSE('reload', { ts: now }, target);
  } else if (command === 'apk-update') {
    broadcastSSE('apk-update', { ts: now }, target);
  } else if (command === 'power-off') {
    broadcastSSE('power-off', { powerOn: false, ts: now }, target);
    broadcastSSE('config-updated', { deviceId: target, powerOn: false, ts: now }, target);
  } else if (command === 'power-on') {
    broadcastSSE('power-on', { powerOn: true, ts: now }, target);
    broadcastSSE('config-updated', { deviceId: target, powerOn: true, ts: now }, target);
  }

  res.json({ ok: true, command, target: req.params.id, ts: now });
});

app.post('/api/admin/alerts/check', requireAuth, async (req, res) => {
  const parsedNow = parseStrictFiniteNumber(req.body?.now);
  const now = parsedNow !== null ? parsedNow : Date.now();
  const result = await evaluateOfflineAlerts({
    db: { listDevices, setDeviceOfflineAlertSent },
    mailer: alertMailer,
    now,
  });
  res.json({ ok: true, checkedAt: now, ...result });
});

// -------------------- ADMIN: APK RELEASES --------------------
app.get('/api/admin/apk', requireAuth, async (_req, res) => {
  res.json(await listApkReleases());
});

app.post('/api/admin/apk/upload', requireAuth, apkUpload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No APK file uploaded' });
  const versionCode = parseStrictFiniteNumber(req.body?.versionCode);
  const versionName = typeof req.body?.versionName === 'string' ? req.body.versionName.trim() : '';
  const changelog = typeof req.body?.changelog === 'string' ? req.body.changelog.trim() : '';
  const mandatory = req.body?.mandatory === 'true' || req.body?.mandatory === true ? 1 : 0;

  if (versionCode === null || !Number.isInteger(versionCode) || versionCode < 1 || !versionName) {
    if (!USE_BLOB && req.file.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    return res.status(400).json({ error: 'Valid integer versionCode >= 1 and versionName are required' });
  }

  const fileBuf = USE_BLOB ? req.file.buffer : fs.readFileSync(req.file.path);
  const sha256 = crypto.createHash('sha256').update(fileBuf).digest('hex');
  const id = `apk-${crypto.randomUUID().slice(0, 8)}`;
  const now = Date.now();

  let downloadUrl = null;
  const storedFilename = req.file.filename || req.file.originalname;

  if (USE_BLOB) {
    const blob = await put(`apks/${Date.now()}-${req.file.originalname}`, fileBuf, {
      access: 'public',
      contentType: 'application/vnd.android.package-archive',
    });
    downloadUrl = blob.url;
  }

  try {
    const created = await createApkRelease({
      id,
      version_code: versionCode,
      version_name: versionName,
      filename: storedFilename,
      download_url: downloadUrl,
      size_bytes: req.file.size,
      sha256,
      changelog,
      mandatory,
      created_at: now,
    });

    if (mandatory) {
      await setDeviceCommandTimestamp(null, 'apk_check_at', now);
      broadcastSSE('apk-update', { versionCode, versionName, ts: now });
    }

    res.status(201).json(created);
  } catch (err) {
    if (!USE_BLOB && req.file.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    return res.status(409).json({ error: `Release error (duplicate versionCode?): ${err.message}` });
  }
});

app.post('/api/admin/apk/url', requireAuth, async (req, res) => {
  if (!isPlainObject(req.body)) {
    return res.status(400).json({ error: 'Request body must be a JSON object' });
  }
  const versionCode = parseStrictFiniteNumber(req.body.versionCode);
  const versionName = typeof req.body.versionName === 'string' ? req.body.versionName.trim() : '';
  const downloadUrl = typeof req.body.downloadUrl === 'string' ? req.body.downloadUrl.trim() : '';
  const sha256 = typeof req.body.sha256 === 'string' ? req.body.sha256.trim().toLowerCase() : '';
  const changelog = typeof req.body.changelog === 'string' ? req.body.changelog.trim() : '';
  const mandatory = req.body.mandatory === true || req.body.mandatory === 'true' || req.body.mandatory === 1 ? 1 : 0;

  if (
    versionCode === null ||
    !Number.isInteger(versionCode) ||
    versionCode < 1 ||
    !versionName ||
    !downloadUrl
  ) {
    return res.status(400).json({ error: 'Valid integer versionCode >= 1, versionName, and downloadUrl are required' });
  }
  if (!validateHttpUrl(downloadUrl)) {
    return res.status(400).json({ error: 'Invalid or unsafe downloadUrl; only http and https URLs are allowed' });
  }

  const id = `apk-${crypto.randomUUID().slice(0, 8)}`;
  const now = Date.now();
  const filename = path.basename(downloadUrl.split('?')[0]) || `adtv-kiosk-${versionName}.apk`;

  try {
    const created = await createApkRelease({
      id,
      version_code: versionCode,
      version_name: versionName,
      filename,
      download_url: downloadUrl,
      size_bytes: 0,
      sha256,
      changelog,
      mandatory,
      created_at: now,
    });

    if (mandatory) {
      await setDeviceCommandTimestamp(null, 'apk_check_at', now);
      broadcastSSE('apk-update', { versionCode, versionName, ts: now });
    }

    res.status(201).json(created);
  } catch (err) {
    return res.status(409).json({ error: `Release error (duplicate versionCode?): ${err.message}` });
  }
});

app.delete('/api/admin/apk/:id', requireAuth, async (req, res) => {
  const row = await getApkRelease(req.params.id);
  if (!row) return res.status(404).json({ error: 'APK release not found' });
  await deleteApkRelease(req.params.id);
  if (!row.download_url && !USE_BLOB) {
    const fullPath = path.join(getApkDir(), path.basename(row.filename));
    if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
  }
  res.json({ ok: true });
});

// -------------------- ERROR HANDLER --------------------
const BUSBOY_PARSE_ERROR_RE =
  /^(Malformed part header|Unexpected end of form|Unexpected end of file|Part terminated early|Multipart: Boundary not found|Malformed content type|Missing Content-Type|Unsupported content type)/i;

function isMultipartParseError(err) {
  if (!err || typeof err !== 'object') return false;
  const msg = typeof err.message === 'string' ? err.message : '';
  if (BUSBOY_PARSE_ERROR_RE.test(msg)) return true;
  if (typeof err.stack === 'string' && /[/\\]busboy[/\\]/.test(err.stack) && !err.code) {
    return true;
  }
  return false;
}

function sanitizeMultipartErrorMessage(err) {
  const raw = typeof err?.message === 'string' ? err.message.trim() : '';
  if (!raw) return 'Malformed multipart upload';
  if (
    raw.includes(getUploadsDir()) ||
    raw.includes(getApkDir()) ||
    /[A-Za-z]:\\/.test(raw) ||
    /\/(uploads|apks)\//.test(raw)
  ) {
    return 'Malformed multipart upload';
  }
  return raw;
}

app.use((err, _req, res, _next) => {
  if (err?.name === 'MulterError') {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    return res.status(status).json({ error: err.message || 'Upload error' });
  }
  if (isMultipartParseError(err)) {
    return res.status(400).json({ error: sanitizeMultipartErrorMessage(err) });
  }
  const status =
    err instanceof ValidationError ||
    err instanceof DriveUploadError ||
    (Number.isInteger(err?.status) && err.status >= 400 && err.status < 600)
      ? err.status
      : Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : 500;
  if (status >= 500) {
    console.error('API Error:', err);
  }
  res.status(status).json({ error: err instanceof Error ? err.message : 'Internal Server Error' });
});

// -------------------- FRONTEND SPA (Local / Docker) --------------------
if (!process.env.VERCEL && fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

let httpServer = null;
let ssePingTimer = null;

export function startServer({ port = PORT, host, enableMonitor = true, monitorIntervalMs = 60_000 } = {}) {
  if (!ssePingTimer) {
    ssePingTimer = setInterval(() => {
      for (const [deviceId, clients] of [...sseClients.entries()]) {
        for (const res of [...clients]) {
          safeSseWrite(deviceId, res, ': ping\n\n');
        }
      }
    }, 25_000);
    ssePingTimer.unref?.();
  }

  if (enableMonitor) {
    startOfflineMonitor({
      db: { listDevices, setDeviceOfflineAlertSent },
      getMailer: () => alertMailer,
      intervalMs: monitorIntervalMs,
    });
  }

  if (!httpServer) {
    const onListen = () => {
      const addr = httpServer.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      console.log(
        `AdTV WebPanel server running on http://localhost:${actualPort} (DB: ${USE_FIREBASE ? 'Firebase Firestore' : 'SQLite'})`
      );
    };
    httpServer = host ? app.listen(port, host, onListen) : app.listen(port, onListen);
  }

  return httpServer;
}

export async function stopServer() {
  if (ssePingTimer) {
    clearInterval(ssePingTimer);
    ssePingTimer = null;
  }
  stopOfflineMonitor();
  for (const [deviceId, clients] of [...sseClients.entries()]) {
    for (const res of [...clients]) {
      try {
        res.end();
      } catch {
        // ignore close error
      }
      removeSseClient(deviceId, res);
    }
  }
  if (httpServer) {
    const srv = httpServer;
    httpServer = null;
    await new Promise((resolve) => srv.close(() => resolve()));
  }
}

function isEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    const entry = fs.realpathSync(path.resolve(process.argv[1]));
    const self = fs.realpathSync(fileURLToPath(import.meta.url));
    return process.platform === 'win32'
      ? entry.toLowerCase() === self.toLowerCase()
      : entry === self;
  } catch {
    return false;
  }
}

if (!process.env.VERCEL && isEntrypoint() && process.env.ADTV_NO_LISTEN !== '1') {
  startServer();
}

export default app;
