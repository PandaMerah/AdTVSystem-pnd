import test, { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';

const execFileAsync = promisify(execFile);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'adtv-m1-test-'));
const mainDataDir = path.join(tmpRoot, 'main-data');
const migrationDataDir = path.join(tmpRoot, 'migration-data');
fs.mkdirSync(mainDataDir, { recursive: true });
fs.mkdirSync(migrationDataDir, { recursive: true });

process.env.DATA_DIR = mainDataDir;
process.env.ALERT_MAIL_TRANSPORT = 'memory';
process.env.ADTV_NO_LISTEN = '1';

const dbModule = await import('../server/db.mjs');
const serverModule = await import('../server/index.mjs');
const mailerModule = await import('../server/alerts/mailer.mjs');
const monitorModule = await import('../server/alerts/offlineMonitor.mjs');

const {
  ensureDb,
  closeDb,
  listDevices,
  getDevice,
  updateDevice,
  applyDeviceCommand,
  createMedia,
  getPlayerConfigForDevice,
  registerDeviceByCode,
  upsertDeviceHeartbeat,
  setDeviceOfflineAlertSent,
} = dbModule;

const { app, startServer, stopServer, setAlertMailer } = serverModule;
const { createMemoryMailer, createSmtpMailer, createMailerFromEnv } = mailerModule;
const { evaluateOfflineAlerts } = monitorModule;

let baseUrl = '';
let adminToken = '';
const memoryMailer = createMemoryMailer({ mode: 'memory', isConfigured: true });

async function apiJson(pathname, { method = 'GET', token, body, headers: extraHeaders = {} } = {}) {
  const headers = { ...extraHeaders };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, headers: res.headers, data: json };
}

describe('Milestone M1 — Core Schema, Pairing, Dashboard & Alerts Backend', () => {
  before(async () => {
    await ensureDb();
    setAlertMailer(memoryMailer);
    const server = startServer({ port: 0, host: '127.0.0.1', enableMonitor: false });
    await new Promise((resolve) => {
      if (server.listening) return resolve();
      server.once('listening', resolve);
    });
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const loginRes = await apiJson('/api/auth/login', {
      method: 'POST',
      body: {
        username: process.env.ADMIN_USERNAME || 'admin',
        password: process.env.ADMIN_PASSWORD || 'admin123',
      },
    });
    assert.equal(loginRes.status, 200);
    adminToken = loginRes.data.token;
    assert.ok(adminToken);
  });

  after(async () => {
    await stopServer();
    closeDb();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('1. Seeds default playlist + 3 demo SVG images and enforces admin auth guards', async () => {
    const unauthDashboard = await apiJson('/api/admin/dashboard');
    assert.equal(unauthDashboard.status, 401);

    const unauthRegister = await apiJson('/api/admin/devices/register', {
      method: 'POST',
      body: { registrationCode: 'ABC123' },
    });
    assert.equal(unauthRegister.status, 401);

    const playlistsRes = await apiJson('/api/admin/playlists', { token: adminToken });
    assert.equal(playlistsRes.status, 200);
    const defPlaylist = playlistsRes.data.find((p) => p.id === 'default-playlist');
    assert.ok(defPlaylist, 'default-playlist must exist');
    assert.equal(defPlaylist.items.length, 3);
    assert.ok(defPlaylist.items.every((it) => it.type === 'image'));

    const mediaRes = await apiJson('/api/admin/media', { token: adminToken });
    assert.equal(mediaRes.status, 200);
    assert.equal(mediaRes.data.length, 3);
    assert.ok(mediaRes.data.every((m) => m.mime_type === 'image/svg+xml'));

    const lobbyPlayer = await apiJson('/api/player/tv-lobby-01');
    assert.equal(lobbyPlayer.status, 200);
    assert.equal(lobbyPlayer.data.registered, true);
    assert.equal(lobbyPlayer.data.playlist.id, 'default-playlist');
    assert.equal(lobbyPlayer.data.playlist.items.length, 3);
  });

  it('2. Migrates a pre-M1 SQLite database safely (media CHECK + devices backfill + FK intact)', async () => {
    // Build a pre-M1 SQLite DB in migrationDataDir
    const legacyDbPath = path.join(migrationDataDir, 'adtv.db');
    const legacySql = new DatabaseSync(legacyDbPath);
    legacySql.exec('PRAGMA foreign_keys = ON;');
    legacySql.exec(`
      CREATE TABLE media (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('image', 'video', 'web')),
        url TEXT NOT NULL,
        filename TEXT,
        mime_type TEXT,
        size_bytes INTEGER DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE playlists (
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
        sidebar_body TEXT NOT NULL DEFAULT 'Welcome!',
        revision TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE playlist_items (
        id TEXT PRIMARY KEY,
        playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
        media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
        sort_order INTEGER NOT NULL DEFAULT 0,
        duration_sec INTEGER NOT NULL DEFAULT 10,
        transition TEXT NOT NULL DEFAULT 'fade' CHECK(transition IN ('fade', 'slide', 'zoom', 'none')),
        muted INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        location TEXT NOT NULL DEFAULT '',
        playlist_id TEXT REFERENCES playlists(id) ON DELETE SET NULL,
        version_code INTEGER DEFAULT 0,
        version_name TEXT DEFAULT 'unknown',
        is_device_owner INTEGER DEFAULT 0,
        ip_address TEXT DEFAULT '',
        resolution TEXT DEFAULT '',
        current_slide TEXT DEFAULT '',
        last_seen INTEGER DEFAULT 0,
        reload_at INTEGER DEFAULT 0,
        apk_check_at INTEGER DEFAULT 0
      );
      CREATE TABLE apk_releases (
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

    const now = Date.now();
    legacySql
      .prepare('INSERT INTO media (id, title, type, url, filename, mime_type, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run('legacy-img-1', 'Legacy Image', 'image', 'https://example.com/1.png', null, 'image/png', 100, now);
    legacySql
      .prepare('INSERT INTO playlists (id, name, revision, updated_at) VALUES (?, ?, ?, ?)')
      .run('legacy-pl-1', 'Legacy Playlist', 'rev1', now);
    legacySql
      .prepare('INSERT INTO playlist_items (id, playlist_id, media_id, sort_order) VALUES (?, ?, ?, ?)')
      .run('legacy-item-1', 'legacy-pl-1', 'legacy-img-1', 0);
    legacySql
      .prepare('INSERT INTO devices (id, name, location, playlist_id) VALUES (?, ?, ?, ?)')
      .run('tv-legacy-01', 'Legacy Screen', 'Lobby', 'legacy-pl-1');
    legacySql.close();

    // Switch DATA_DIR to migrationDataDir and run ensureDb()
    closeDb();
    process.env.DATA_DIR = migrationDataDir;
    await ensureDb();

    const migratedDevices = await listDevices();
    const legacyDevice = migratedDevices.find((d) => d.id === 'tv-legacy-01');
    assert.ok(legacyDevice);
    assert.equal(legacyDevice.registered, 1);
    assert.equal(legacyDevice.registered_by, 'legacy');
    assert.equal(legacyDevice.power_on, 1);

    // Confirm inserting extended media types works without CHECK violation
    const docMedia = await createMedia({
      id: 'migrated-doc-1',
      title: 'Menu PDF',
      type: 'document',
      url: '/uploads/menu.pdf',
      filename: 'menu.pdf',
      mime_type: 'application/pdf',
      size_bytes: 2048,
      created_at: now + 1,
    });
    assert.equal(docMedia.type, 'document');

    const ytMedia = await createMedia({
      id: 'migrated-yt-1',
      title: 'Promo Video',
      type: 'youtube',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      filename: null,
      mime_type: null,
      size_bytes: 0,
      created_at: now + 2,
    });
    assert.equal(ytMedia.type, 'youtube');

    const ttMedia = await createMedia({
      id: 'migrated-tt-1',
      title: 'TikTok Clip',
      type: 'tiktok',
      url: 'https://www.tiktok.com/@adtv/video/123',
      filename: null,
      mime_type: null,
      size_bytes: 0,
      created_at: now + 3,
    });
    assert.equal(ttMedia.type, 'tiktok');

    const igMedia = await createMedia({
      id: 'migrated-ig-1',
      title: 'Instagram Reel',
      type: 'instagram',
      url: 'https://www.instagram.com/reel/abc/',
      filename: null,
      mime_type: null,
      size_bytes: 0,
      created_at: now + 4,
    });
    assert.equal(igMedia.type, 'instagram');

    // Verify playlist_items FK was preserved across media table rebuild, and re-running ensureDb does not overwrite unregistered devices
    await upsertDeviceHeartbeat('tv-migrated-unpaired', { versionCode: 1 });
    closeDb();
    await ensureDb();

    const migratedUnpaired = await getDevice('tv-migrated-unpaired');
    assert.equal(migratedUnpaired.registered, 0);

    const checkDb = new DatabaseSync(legacyDbPath, { readOnly: true });
    const items = checkDb.prepare('SELECT * FROM playlist_items').all();
    assert.equal(items.length, 1);
    assert.equal(items[0].media_id, 'legacy-img-1');
    checkDb.close();

    // Restore mainDataDir for remaining tests
    closeDb();
    process.env.DATA_DIR = mainDataDir;
    await ensureDb();
  });

  it('3. Creates unregistered pairing sessions with unique codes, null playlist, and idempotence', async () => {
    const p1 = await apiJson('/api/player/tv-unpaired-01');
    assert.equal(p1.status, 200);
    assert.equal(p1.data.registered, false);
    assert.match(p1.data.registrationCode, /^[A-Z0-9]{6,8}$/);
    assert.equal(p1.data.playlist, null);
    assert.equal(p1.data.device.registered, 0);
    assert.equal(p1.data.device.drive_config, undefined);
    assert.equal(p1.data.device.offline_alert_email, undefined);

    // Idempotent repeat call keeps the same registration code
    const p2 = await apiJson('/api/player/tv-unpaired-01');
    assert.equal(p2.status, 200);
    assert.equal(p2.data.registered, false);
    assert.equal(p2.data.registrationCode, p1.data.registrationCode);

    // POST /api/player/register-session works both with deviceId and auto-generated deviceId
    const s1 = await apiJson('/api/player/register-session', {
      method: 'POST',
      body: { deviceId: 'tv-unpaired-01' },
    });
    assert.equal(s1.status, 200);
    assert.equal(s1.data.registrationCode, p1.data.registrationCode);
    assert.equal(s1.data.playlist, null);

    const s2 = await apiJson('/api/player/register-session', {
      method: 'POST',
      body: {},
    });
    assert.equal(s2.status, 200);
    assert.equal(s2.data.registered, false);
    assert.match(s2.data.device.id, /^tv-/);
    assert.match(s2.data.registrationCode, /^[A-Z0-9]{6,8}$/);
    assert.notEqual(s2.data.registrationCode, p1.data.registrationCode);

    // Revision endpoint while unregistered returns playlistId: null & revision: ''
    const rev = await apiJson('/api/player/tv-unpaired-01/revision');
    assert.equal(rev.status, 200);
    assert.equal(rev.data.registered, false);
    assert.equal(rev.data.playlistId, null);
    assert.equal(rev.data.revision, '');
    assert.equal(rev.data.powerOn, true);
  });

  it('4. Stores extended heartbeat telemetry without flipping registered status from 0 to 1', async () => {
    const hbExisting = await apiJson('/api/devices/tv-unpaired-01/heartbeat', {
      method: 'POST',
      body: {
        versionCode: 4,
        versionName: '1.4.0',
        isDeviceOwner: true,
        resolution: '3840x2160',
        orientation: 'portrait',
        hardwareVersion: 'Amlogic-S905X4',
        softwareVersion: 'Android 13 / 1.4.0',
        ramTotalMb: 4096,
        ramFreeMb: 2150,
        storageTotalMb: 32768,
        storageFreeMb: 19400,
        uptimeSec: 86400,
        ipAddress: '10.0.0.42',
        currentSlide: 'Unpaired',
      },
    });
    assert.equal(hbExisting.status, 200);
    assert.equal(hbExisting.data.ok, true);
    assert.equal(hbExisting.data.registered, false);

    const dev = await getDevice('tv-unpaired-01');
    assert.equal(dev.registered, 0);
    assert.equal(dev.ram_total_mb, 4096);
    assert.equal(dev.ram_free_mb, 2150);
    assert.equal(dev.storage_total_mb, 32768);
    assert.equal(dev.storage_free_mb, 19400);
    assert.equal(dev.uptime_sec, 86400);
    assert.equal(dev.software_version, 'Android 13 / 1.4.0');
    assert.equal(dev.hardware_version, 'Amlogic-S905X4');
    assert.equal(dev.orientation, 'portrait');
    assert.equal(dev.ip_address, '10.0.0.42');

    // Brand-new unseen deviceId via heartbeat also starts unregistered (0)
    const hbNew = await apiJson('/api/devices/tv-unseen-hb/heartbeat', {
      method: 'POST',
      body: {
        versionCode: 2,
        ramTotalMb: 2048,
        storageFreeMb: 8192,
      },
    });
    assert.equal(hbNew.status, 200);
    assert.equal(hbNew.data.registered, false);
    const unseenDev = await getDevice('tv-unseen-hb');
    assert.equal(unseenDev.registered, 0);
    assert.match(unseenDev.registration_code, /^[A-Z0-9]{6,8}$/);
  });

  it('5. Claims screen via registrationCode (404/200/409), normalizes code, and broadcasts SSE events', async () => {
    const playerBefore = await apiJson('/api/player/tv-unpaired-01');
    const rawCode = playerBefore.data.registrationCode;
    const formattedCode = `  ${rawCode.slice(0, 3).toLowerCase()}-${rawCode.slice(3).toLowerCase()}  `;

    // Invalid code -> 404
    const badClaim = await apiJson('/api/admin/devices/register', {
      method: 'POST',
      token: adminToken,
      body: { registrationCode: 'ZZZZZZ' },
    });
    assert.equal(badClaim.status, 404);

    // Connect live SSE listener for tv-unpaired-01
    const sseController = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/events?deviceId=tv-unpaired-01`, {
      signal: sseController.signal,
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = '';

    async function readSseUntil(predicate, timeoutMs = 3000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (predicate(sseBuffer)) return sseBuffer;
        const chunkPromise = reader.read();
        const timeoutPromise = new Promise((_, rej) =>
          setTimeout(() => rej(new Error('Timed out waiting for SSE event')), Math.max(50, deadline - Date.now()))
        );
        const { value, done } = await Promise.race([chunkPromise, timeoutPromise]);
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });
      }
      assert.ok(predicate(sseBuffer), `Expected SSE buffer to match predicate, got:\n${sseBuffer}`);
      return sseBuffer;
    }

    await readSseUntil((buf) => buf.includes('event: connected'));

    // Claim screen with formatted code -> 200
    const claimRes = await apiJson('/api/admin/devices/register', {
      method: 'POST',
      token: adminToken,
      body: {
        registrationCode: formattedCode,
        name: 'Cafeteria Display',
        location: 'Building B',
      },
    });
    assert.equal(claimRes.status, 200);
    assert.equal(claimRes.data.device.id, 'tv-unpaired-01');
    assert.equal(claimRes.data.device.registered, 1);
    assert.equal(claimRes.data.device.name, 'Cafeteria Display');
    assert.equal(claimRes.data.device.location, 'Building B');
    assert.equal(claimRes.data.device.playlist_id, 'default-playlist');

    await readSseUntil((buf) => buf.includes('event: registered') && buf.includes('event: config-updated'));
    sseController.abort();
    try {
      await reader.cancel();
    } catch {
      // ignore abort cancel
    }

    // Duplicate claim -> 409
    const dupClaim = await apiJson('/api/admin/devices/register', {
      method: 'POST',
      token: adminToken,
      body: { registrationCode: rawCode },
    });
    assert.equal(dupClaim.status, 409);

    // Player config & revision now reflect registered state and default playlist
    const playerAfter = await apiJson('/api/player/tv-unpaired-01');
    assert.equal(playerAfter.status, 200);
    assert.equal(playerAfter.data.registered, true);
    assert.equal(playerAfter.data.playlist.id, 'default-playlist');

    const revAfter = await apiJson('/api/player/tv-unpaired-01/revision');
    assert.equal(revAfter.status, 200);
    assert.equal(revAfter.data.registered, true);
    assert.equal(revAfter.data.playlistId, 'default-playlist');
    assert.ok(revAfter.data.revision.length > 0);
  });

  it('6. Computes accurate dashboard stats while preserving GET /api/admin/devices array compatibility', async () => {
    // At this point:
    // - tv-lobby-01: registered=1, last_seen=0 (offline)
    // - tv-unpaired-01: registered=1, recent heartbeat (online)
    // - tv-unseen-hb: registered=0, recent heartbeat (online)
    // - auto-generated tv-xxx from test 3: registered=0, recent getPlayerConfig (online)
    const dashRes = await apiJson('/api/admin/dashboard', { token: adminToken });
    assert.equal(dashRes.status, 200);
    assert.equal(dashRes.data.stats.total, 4);
    assert.equal(dashRes.data.stats.registered, 2);
    assert.equal(dashRes.data.stats.unregistered, 2);
    assert.equal(dashRes.data.stats.online, 3);
    assert.equal(dashRes.data.stats.offline, 1);
    assert.equal(dashRes.data.counts.playlists, 1);
    assert.equal(dashRes.data.counts.media, 3);

    const devicesArrayRes = await apiJson('/api/admin/devices', { token: adminToken });
    assert.equal(devicesArrayRes.status, 200);
    assert.equal(Array.isArray(devicesArrayRes.data), true);
    assert.equal(devicesArrayRes.data.length, 4);

    const devicesWithStatsRes = await apiJson('/api/admin/devices?includeStats=1', { token: adminToken });
    assert.equal(devicesWithStatsRes.status, 200);
    assert.deepEqual(devicesWithStatsRes.data.stats, dashRes.data.stats);
    assert.equal(devicesWithStatsRes.data.devices.length, 4);
  });

  it('7. Updates settings, masks drive secrets, propagates emergency contact, and dispatches commands', async () => {
    const updateRes = await apiJson('/api/admin/devices/tv-unpaired-01', {
      method: 'PUT',
      token: adminToken,
      body: {
        name: 'Cafeteria East TV',
        location: 'Floor 2',
        network_settings: { mode: 'static', ipAddress: '10.0.0.50', dns: '1.1.1.1' },
        sound_display_settings: { volume: 65, muted: false, brightness: 80, orientation: 'landscape' },
        working_hours: { enabled: true, start: '07:30', end: '21:00', days: [1, 2, 3, 4, 5], timezone: 'Asia/Singapore' },
        offline_alert_minutes: 15,
        offline_alert_email: 'ops@example.com',
        emergency_contact: {
          enabled: true,
          name: 'Facilities Desk',
          phone: '+1-555-0199',
          email: 'help@example.com',
          message: 'Contact Facilities if screen is disconnected.',
        },
        drive_config: {
          enabled: true,
          mode: 'screen',
          email: 'screen-drive@example.com',
          folderId: 'folder-abc',
          clientId: 'cid-123',
          clientSecret: 'super-secret-value',
          refreshToken: 'refresh-secret-token',
        },
      },
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.data.name, 'Cafeteria East TV');
    assert.equal(updateRes.data.network_settings.ipAddress, '10.0.0.50');
    assert.equal(updateRes.data.sound_display_settings.volume, 65);
    assert.equal(updateRes.data.working_hours.enabled, true);
    assert.equal(updateRes.data.offline_alert_minutes, 15);
    assert.equal(updateRes.data.offline_alert_email, 'ops@example.com');
    assert.equal(updateRes.data.drive_config.folderId, 'folder-abc');
    assert.equal(updateRes.data.drive_config.clientSecret, '***');
    assert.equal(updateRes.data.drive_config.refreshToken, '***');

    // Updating another field while passing masked '***' preserves real DB secrets
    const partialUpdate = await apiJson('/api/admin/devices/tv-unpaired-01', {
      method: 'PUT',
      token: adminToken,
      body: {
        drive_config: {
          enabled: true,
          mode: 'screen',
          email: 'screen-drive@example.com',
          folderId: 'folder-xyz',
          clientId: 'cid-123',
          clientSecret: '***',
          refreshToken: '***',
        },
      },
    });
    assert.equal(partialUpdate.status, 200);
    const rawStored = await getDevice('tv-unpaired-01');
    assert.equal(rawStored.drive_config.folderId, 'folder-xyz');
    assert.equal(rawStored.drive_config.clientSecret, 'super-secret-value');
    assert.equal(rawStored.drive_config.refreshToken, 'refresh-secret-token');

    // Public player endpoint propagates emergency contact & strips drive_config / alert email
    const playerCfg = await apiJson('/api/player/tv-unpaired-01');
    assert.equal(playerCfg.status, 200);
    assert.equal(playerCfg.data.emergencyContact.enabled, true);
    assert.equal(playerCfg.data.emergencyContact.phone, '+1-555-0199');
    assert.equal(playerCfg.data.device.drive_config, undefined);
    assert.equal(playerCfg.data.device.offline_alert_email, undefined);

    // Commands: 404 missing device, 400 invalid command, power-off/power-on/reload/apk-update
    const missingCmd = await apiJson('/api/admin/devices/non-existent/command', {
      method: 'POST',
      token: adminToken,
      body: { command: 'reload' },
    });
    assert.equal(missingCmd.status, 404);

    const badCmd = await apiJson('/api/admin/devices/tv-unpaired-01/command', {
      method: 'POST',
      token: adminToken,
      body: { command: 'explode' },
    });
    assert.equal(badCmd.status, 400);

    const powerOff = await apiJson('/api/admin/devices/tv-unpaired-01/command', {
      method: 'POST',
      token: adminToken,
      body: { command: 'power-off' },
    });
    assert.equal(powerOff.status, 200);

    let rev = await apiJson('/api/player/tv-unpaired-01/revision');
    assert.equal(rev.data.powerOn, false);
    const revAfterOff = rev.data.settingsRevision;

    const powerOn = await apiJson('/api/admin/devices/tv-unpaired-01/command', {
      method: 'POST',
      token: adminToken,
      body: { command: 'power-on' },
    });
    assert.equal(powerOn.status, 200);

    const reloadCmd = await apiJson('/api/admin/devices/tv-unpaired-01/command', {
      method: 'POST',
      token: adminToken,
      body: { command: 'reload' },
    });
    assert.equal(reloadCmd.status, 200);

    const apkCmd = await apiJson('/api/admin/devices/tv-unpaired-01/command', {
      method: 'POST',
      token: adminToken,
      body: { command: 'apk-update' },
    });
    assert.equal(apkCmd.status, 200);

    rev = await apiJson('/api/player/tv-unpaired-01/revision');
    assert.equal(rev.data.powerOn, true);
    assert.ok(rev.data.settingsRevision > revAfterOff);
    assert.ok(rev.data.reloadAt > 0);
    assert.ok(rev.data.apkCheckAt > 0);
  });

  it('8. Evaluates offline alerts once past threshold, skips unconfigured/unregistered, resets on heartbeat, and sends via SMTP', async () => {
    memoryMailer.clear();

    // Configure an unregistered device with offline alert fields to prove monitor ignores unregistered screens
    await apiJson('/api/admin/devices/tv-unseen-hb', {
      method: 'PUT',
      token: adminToken,
      body: {
        offline_alert_minutes: 5,
        offline_alert_email: 'ignored@example.com',
      },
    });

    const dev = await getDevice('tv-unpaired-01');
    const lastSeen = dev.last_seen;

    // Within 15-minute threshold -> no alerts
    const beforeThreshold = await apiJson('/api/admin/alerts/check', {
      method: 'POST',
      token: adminToken,
      body: { now: lastSeen + 10 * 60_000 },
    });
    assert.equal(beforeThreshold.status, 200);
    assert.equal(beforeThreshold.data.sent.length, 0);
    assert.equal(memoryMailer.sent.length, 0);

    // Unconfigured mailer does NOT mutate offline_alert_sent_at
    const unconfiguredMailer = createMailerFromEnv({});
    assert.equal(unconfiguredMailer.isConfigured, false);
    const unconfiguredEval = await evaluateOfflineAlerts({
      db: { listDevices, setDeviceOfflineAlertSent },
      mailer: unconfiguredMailer,
      now: lastSeen + 20 * 60_000,
    });
    assert.equal(unconfiguredEval.sent.length, 0);
    assert.deepEqual(unconfiguredEval.skipped, ['tv-unpaired-01']);
    assert.equal((await getDevice('tv-unpaired-01')).offline_alert_sent_at, null);

    // Past threshold with configured memoryMailer -> sends exactly 1 alert
    const pastThreshold = await apiJson('/api/admin/alerts/check', {
      method: 'POST',
      token: adminToken,
      body: { now: lastSeen + 20 * 60_000 },
    });
    assert.equal(pastThreshold.status, 200);
    assert.equal(pastThreshold.data.sent.length, 1);
    assert.equal(pastThreshold.data.sent[0].deviceId, 'tv-unpaired-01');
    assert.equal(memoryMailer.sent.length, 1);
    assert.equal(memoryMailer.sent[0].to, 'ops@example.com');
    assert.match(memoryMailer.sent[0].subject, /Cafeteria East TV/);

    // Repeat check does not duplicate alert
    const repeatCheck = await apiJson('/api/admin/alerts/check', {
      method: 'POST',
      token: adminToken,
      body: { now: lastSeen + 30 * 60_000 },
    });
    assert.equal(repeatCheck.status, 200);
    assert.equal(repeatCheck.data.sent.length, 0);
    assert.equal(memoryMailer.sent.length, 1);

    // Heartbeat resets offline_alert_sent_at -> next offline episode triggers a new alert
    await apiJson('/api/devices/tv-unpaired-01/heartbeat', {
      method: 'POST',
      body: { currentSlide: 'Recovered' },
    });
    const refreshed = await getDevice('tv-unpaired-01');
    assert.equal(refreshed.offline_alert_sent_at, null);

    const nextEpisode = await apiJson('/api/admin/alerts/check', {
      method: 'POST',
      token: adminToken,
      body: { now: refreshed.last_seen + 16 * 60_000 },
    });
    assert.equal(nextEpisode.status, 200);
    assert.equal(nextEpisode.data.sent.length, 1);
    assert.equal(memoryMailer.sent.length, 2);

    // Verify createSmtpMailer against a local net.createServer() mock SMTP server
    const received = { commands: [], data: '' };
    const smtpServer = net.createServer((socket) => {
      let mode = 'cmd';
      let buf = '';
      socket.write('220 mock.adtv.local ESMTP Ready\r\n');
      socket.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        if (mode === 'cmd') {
          let idx;
          while ((idx = buf.indexOf('\r\n')) !== -1) {
            const line = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            received.commands.push(line);
            const upper = line.toUpperCase();
            if (upper.startsWith('EHLO')) {
              socket.write('250-mock.adtv.local\r\n250 AUTH PLAIN LOGIN\r\n');
            } else if (upper.startsWith('AUTH PLAIN')) {
              socket.write('235 2.7.0 Authentication successful\r\n');
            } else if (upper.startsWith('MAIL FROM:')) {
              socket.write('250 2.1.0 OK\r\n');
            } else if (upper.startsWith('RCPT TO:')) {
              socket.write('250 2.1.5 OK\r\n');
            } else if (upper === 'DATA') {
              mode = 'data';
              socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
              break;
            } else if (upper === 'QUIT') {
              socket.write('221 2.0.0 Bye\r\n');
              socket.end();
              return;
            } else {
              socket.write('250 OK\r\n');
            }
          }
        }
        if (mode === 'data') {
          const endIdx = buf.indexOf('\r\n.\r\n');
          if (endIdx !== -1) {
            received.data = buf.slice(0, endIdx);
            buf = buf.slice(endIdx + 5);
            mode = 'cmd';
            socket.write('250 2.0.0 Queued\r\n');
          }
        }
      });
    });

    await new Promise((resolve) => smtpServer.listen(0, '127.0.0.1', resolve));
    const smtpAddr = smtpServer.address();
    try {
      const smtpMailer = createSmtpMailer({
        host: '127.0.0.1',
        port: smtpAddr.port,
        secure: false,
        useStartTls: false,
        user: 'adtv-bot',
        pass: 's3cr3t',
        from: 'AdTV Alerts <alerts@adtv.local>',
      });
      const smtpRes = await smtpMailer.sendMail({
        to: 'ops@example.com',
        subject: 'Screen Offline Test',
        text: 'Line 1\n.Leading dot line',
      });
      assert.deepEqual(smtpRes.accepted, ['ops@example.com']);
      assert.ok(received.commands.some((c) => c.startsWith('EHLO ')));
      assert.ok(
        received.commands.includes(
          `AUTH PLAIN ${Buffer.from('\u0000adtv-bot\u0000s3cr3t', 'utf8').toString('base64')}`
        )
      );
      assert.ok(received.commands.includes('MAIL FROM:<alerts@adtv.local>'));
      assert.ok(received.commands.includes('RCPT TO:<ops@example.com>'));
      assert.ok(received.commands.includes('QUIT'));
      assert.ok(received.data.includes('Subject: Screen Offline Test'));
      assert.ok(received.data.includes('..Leading dot line'));
    } finally {
      await new Promise((resolve) => smtpServer.close(() => resolve()));
    }
  });

  it('9. Serializes and atomically resolves concurrent unknown-device creation in SQLite and Firestore', async () => {
    const [p1, hb, p2] = await Promise.all([
      getPlayerConfigForDevice('tv-race-test'),
      upsertDeviceHeartbeat('tv-race-test', { versionCode: 1, ramTotalMb: 2048 }),
      getPlayerConfigForDevice('tv-race-test'),
    ]);

    assert.equal(p1.registered, false);
    assert.equal(hb.registered, false);
    assert.equal(p2.registered, false);
    assert.match(p1.registrationCode, /^[A-Z0-9]{6,8}$/);
    assert.equal(hb.device.registration_code, p1.registrationCode);
    assert.equal(p2.registrationCode, p1.registrationCode);

    const persisted = await getDevice('tv-race-test');
    assert.equal(persisted.registered, 0);
    assert.equal(persisted.registration_code, p1.registrationCode);
    assert.equal(persisted.version_code, 1);
    assert.equal(persisted.ram_total_mb, 2048);

    // Reverse call order (heartbeat first alongside player config)
    const [hb2, p3] = await Promise.all([
      upsertDeviceHeartbeat('tv-race-test-2', { versionCode: 2 }),
      getPlayerConfigForDevice('tv-race-test-2'),
    ]);
    assert.equal(hb2.registered, false);
    assert.equal(p3.registered, false);
    assert.equal(p3.registrationCode, hb2.device.registration_code);

    // Verify Firestore branch (with runTransaction and with ref.create fallback) in isolated child process
    const firestoreProbeScript = `
      import module from 'node:module';
      import assert from 'node:assert/strict';

      const store = { media: new Map(), playlists: new Map(), devices: new Map(), apk_releases: new Map() };
      function makeDocRef(col, id) {
        return {
          id,
          async get() {
            await Promise.resolve();
            const d = store[col].get(id);
            return { exists: Boolean(d), id, data: () => (d ? structuredClone(d) : undefined) };
          },
          async set(data) {
            await Promise.resolve();
            store[col].set(id, structuredClone(data));
          },
          async create(data) {
            await Promise.resolve();
            if (store[col].has(id)) {
              const err = new Error('ALREADY_EXISTS');
              err.code = 6;
              throw err;
            }
            store[col].set(id, structuredClone(data));
          },
          async update(patch) {
            await Promise.resolve();
            const cur = store[col].get(id);
            if (!cur) throw new Error('NOT_FOUND');
            store[col].set(id, { ...cur, ...structuredClone(patch) });
          },
          async delete() { store[col].delete(id); },
        };
      }
      function makeCol(col) {
        return {
          doc: (id) => makeDocRef(col, id),
          orderBy: () => makeCol(col),
          limit: () => makeCol(col),
          where: (field, _op, val) => ({
            limit: () => ({
              async get() {
                await Promise.resolve();
                const docs = [...store[col].entries()]
                  .filter(([, v]) => v[field] === val)
                  .map(([id, v]) => ({ id, data: () => structuredClone(v), ref: makeDocRef(col, id) }));
                return { empty: docs.length === 0, docs };
              },
            }),
          }),
          async get() {
            await Promise.resolve();
            const docs = [...store[col].entries()].map(([id, v]) => ({
              id,
              data: () => structuredClone(v),
              ref: makeDocRef(col, id),
            }));
            return { empty: docs.length === 0, docs };
          },
        };
      }

      const firestoreInstance = {
        collection: (name) => makeCol(name),
        async runTransaction(fn) {
          const tx = {
            get: (ref) => ref.get(),
            set: (ref, data) => store.devices.set(ref.id, structuredClone(data)),
            update: (ref, patch) => store.devices.set(ref.id, { ...store.devices.get(ref.id), ...structuredClone(patch) }),
          };
          return fn(tx);
        },
      };

      const loaderCode = \`
        export function resolve(specifier, context, next) {
          if (specifier === 'firebase-admin/app' || specifier === 'firebase-admin/firestore') {
            return { url: 'mock://' + specifier, shortCircuit: true };
          }
          return next(specifier, context);
        }
        export function load(url, context, next) {
          if (url === 'mock://firebase-admin/app') {
            return { format: 'module', shortCircuit: true, source: 'export const getApps = () => [1]; export const initializeApp = () => {}; export const cert = (x) => x;' };
          }
          if (url === 'mock://firebase-admin/firestore') {
            return { format: 'module', shortCircuit: true, source: 'export const getFirestore = () => globalThis.__MOCK_FS__;' };
          }
          return next(url, context);
        }
      \`;
      globalThis.__MOCK_FS__ = firestoreInstance;
      module.register('data:text/javascript,' + encodeURIComponent(loaderCode), import.meta.url);

      process.env.FIREBASE_PROJECT_ID = 'mock-project';
      process.env.FIREBASE_CLIENT_EMAIL = 'mock@example.com';
      process.env.FIREBASE_PRIVATE_KEY = 'mock-key';

      const db = await import('./server/db.mjs');
      await db.ensureDb();

      const [fp1, fhb, fp2] = await Promise.all([
        db.getPlayerConfigForDevice('tv-fs-race'),
        db.upsertDeviceHeartbeat('tv-fs-race', { versionCode: 3 }),
        db.getPlayerConfigForDevice('tv-fs-race'),
      ]);
      assert.equal(fp1.registered, false);
      assert.equal(fhb.registered, false);
      assert.equal(fp2.registered, false);
      assert.equal(fhb.device.registration_code, fp1.registrationCode);
      assert.equal(fp2.registrationCode, fp1.registrationCode);
      assert.equal(store.devices.get('tv-fs-race').registration_code, fp1.registrationCode);

      // Concurrent registerDeviceByCode in Firestore -> only 1 succeeds
      const [c1, c2] = await Promise.all([
        db.registerDeviceByCode(fp1.registrationCode, { playlist_id: '' }),
        db.registerDeviceByCode(fp1.registrationCode, { playlist_id: '' }),
      ]);
      const statuses = [c1.status, c2.status].sort();
      assert.deepEqual(statuses, ['already_registered', 'registered']);
      const winner = c1.status === 'registered' ? c1.device : c2.device;
      assert.equal(winner.playlist_id, 'default-playlist');

      // Also test fallback when runTransaction is absent (uses ref.create + lock)
      delete firestoreInstance.runTransaction;
      const [fp3, fhb2] = await Promise.all([
        db.getPlayerConfigForDevice('tv-fs-race-notx'),
        db.upsertDeviceHeartbeat('tv-fs-race-notx', { versionCode: 5 }),
      ]);
      assert.equal(fhb2.device.registration_code, fp3.registrationCode);
      assert.equal(store.devices.get('tv-fs-race-notx').registration_code, fp3.registrationCode);

      // Firestore replacePlaylistItems rejects nonexistent media_id with ValidationError (400) without mutating playlist
      await db.createPlaylist({
        id: 'fs-pl-check',
        name: 'FS Check',
        layout: 'fullscreen',
        ticker_text: '',
        ticker_speed: 35,
        bg_color: '#09090b',
        accent_color: '#6366f1',
        show_clock: 1,
        show_branding: 1,
        branding_title: 'AdTV',
        sidebar_title: 'Info',
        sidebar_body: '',
        revision: 'r1',
        updated_at: Date.now(),
      });
      await assert.rejects(
        () => db.replacePlaylistItems('fs-pl-check', [{ media_id: 'missing-fs-media', duration_sec: 5 }]),
        (err) => err?.name === 'ValidationError' && err?.status === 400
      );
      await assert.rejects(
        () =>
          db.replacePlaylistItems('fs-pl-check', [
            { id: 'dup-fs', media_id: 'media-demo-1', duration_sec: 5 },
            { id: 'dup-fs', media_id: 'media-demo-2', duration_sec: 5 },
          ]),
        (err) => err?.name === 'ValidationError' && err?.status === 400
      );
      await assert.rejects(
        () => db.replacePlaylistItems('fs-pl-check', [{ id: '   ', media_id: 'media-demo-1', duration_sec: 5 }]),
        (err) => err?.name === 'ValidationError' && err?.status === 400
      );
      const fsPlAfter = await db.getPlaylistWithItems('fs-pl-check');
      assert.deepEqual(fsPlAfter.items, []);
      assert.deepEqual(store.playlists.get('fs-pl-check').items, []);
    `;

    const webPanelRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
    const { stderr } = await execFileAsync(process.execPath, ['--input-type=module', '-e', firestoreProbeScript], {
      cwd: webPanelRoot,
      env: { ...process.env, ADTV_NO_LISTEN: '1' },
    });
    assert.equal(stderr.trim(), '');
  });

  it('10. Enforces atomic claims, playlist_id="" fallback, finite telemetry preservation, and Drive "***" safety', async () => {
    const devBefore = await getDevice('tv-race-test');
    assert.ok(devBefore?.registration_code);

    // Simultaneous claims of the same registration code -> exactly one registered, one already_registered
    const [claimA, claimB] = await Promise.all([
      registerDeviceByCode(devBefore.registration_code, { name: 'Race Winner', playlist_id: '' }),
      registerDeviceByCode(devBefore.registration_code, { name: 'Race Loser', playlist_id: '' }),
    ]);
    const statuses = [claimA.status, claimB.status].sort();
    assert.deepEqual(statuses, ['already_registered', 'registered']);
    const claimed = claimA.status === 'registered' ? claimA.device : claimB.device;
    assert.equal(claimed.registered, 1);
    assert.equal(claimed.playlist_id, 'default-playlist');

    // HTTP POST /api/admin/devices/register with playlist_id: "" also falls back to default-playlist
    const dev2 = await getDevice('tv-race-test-2');
    const httpClaim = await apiJson('/api/admin/devices/register', {
      method: 'POST',
      token: adminToken,
      body: {
        registrationCode: dev2.registration_code,
        name: 'Empty Playlist Fallback TV',
        playlist_id: '',
      },
    });
    assert.equal(httpClaim.status, 200);
    assert.equal(httpClaim.data.device.playlist_id, 'default-playlist');

    // Invalid telemetry (null / '' / 'N/A' / NaN) preserves prior valid numeric values
    const beforeTelemetry = await getDevice('tv-unpaired-01');
    assert.equal(beforeTelemetry.ram_total_mb, 4096);
    assert.equal(beforeTelemetry.uptime_sec, 86400);

    await upsertDeviceHeartbeat('tv-unpaired-01', {
      versionCode: 'bad',
      ramTotalMb: null,
      ramFreeMb: '',
      storageTotalMb: 'N/A',
      storageFreeMb: Number.NaN,
      uptimeSec: 'N/A',
      softwareVersion: null,
    });

    const afterTelemetry = await getDevice('tv-unpaired-01');
    assert.equal(afterTelemetry.version_code, beforeTelemetry.version_code);
    assert.equal(afterTelemetry.ram_total_mb, 4096);
    assert.equal(afterTelemetry.ram_free_mb, 2150);
    assert.equal(afterTelemetry.storage_total_mb, 32768);
    assert.equal(afterTelemetry.storage_free_mb, 19400);
    assert.equal(afterTelemetry.uptime_sec, 86400);
    assert.equal(afterTelemetry.software_version, beforeTelemetry.software_version);

    // mergeDriveConfig: sending '***' without prior secrets must NOT store literal '***'
    const noPriorSecretPut = await apiJson('/api/admin/devices/tv-race-test', {
      method: 'PUT',
      token: adminToken,
      body: {
        drive_config: {
          enabled: true,
          mode: 'screen',
          folderId: 'folder-safe',
          clientSecret: '***',
          refreshToken: '***',
        },
      },
    });
    assert.equal(noPriorSecretPut.status, 200);
    const storedAfterMask = await getDevice('tv-race-test');
    assert.equal(storedAfterMask.drive_config.folderId, 'folder-safe');
    assert.equal(storedAfterMask.drive_config.clientSecret, undefined);
    assert.equal(storedAfterMask.drive_config.refreshToken, undefined);
  });

  it('11. HTML-escapes offline alert email bodies and enforces SMTP connect/TLS timeoutMs', async () => {
    memoryMailer.clear();

    const oldSeen = Date.now() - 30 * 60_000;
    await upsertDeviceHeartbeat('tv-race-test', { currentSlide: 'XSS Check' });
    const latest = await getDevice('tv-race-test');

    const upd = await apiJson('/api/admin/devices/tv-race-test', {
      method: 'PUT',
      token: adminToken,
      body: {
        name: '<script>alert(1)</script>',
        location: '<img src=x onerror=alert(2)>',
        offline_alert_minutes: 5,
        offline_alert_email: 'xss-check@example.com',
      },
    });
    assert.equal(upd.status, 200);

    const evalRes = await evaluateOfflineAlerts({
      db: { listDevices, setDeviceOfflineAlertSent },
      mailer: memoryMailer,
      now: Math.max(latest.last_seen, oldSeen) + 10 * 60_000,
    });
    assert.ok(evalRes.sent.some((s) => s.deviceId === 'tv-race-test'));
    const xssMail = memoryMailer.sent.find((m) => m.to === 'xss-check@example.com');
    assert.ok(xssMail);
    assert.ok(!xssMail.html.includes('<script>'));
    assert.ok(!xssMail.html.includes('<img '));
    assert.ok(xssMail.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(xssMail.html.includes('&lt;img src=x onerror=alert(2)&gt;'));

    // Hanging TLS handshake (never completes secureConnect) respects pre-connect socket timeoutMs
    const bhSockets = new Set();
    const blackholeServer = net.createServer((socket) => {
      bhSockets.add(socket);
      socket.on('close', () => bhSockets.delete(socket));
      socket.on('error', () => {});
    });
    await new Promise((resolve) => blackholeServer.listen(0, '127.0.0.1', resolve));
    const bhAddr = blackholeServer.address();
    try {
      const tlsMailer = createSmtpMailer({
        host: '127.0.0.1',
        port: bhAddr.port,
        secure: true,
        timeoutMs: 150,
      });
      await assert.rejects(
        () =>
          tlsMailer.sendMail({
            to: 'ops@example.com',
            subject: 'Timeout Test',
            text: 'Should time out before secureConnect completes',
          }),
        /SMTP timeout after 150ms/
      );
    } finally {
      for (const s of bhSockets) {
        s.destroy();
      }
      blackholeServer.closeAllConnections?.();
      await new Promise((resolve) => blackholeServer.close(() => resolve()));
    }

    // Hanging STARTTLS upgrade handshake also respects timeoutMs without DEP0123
    const startTlsSockets = new Set();
    const startTlsBlackhole = net.createServer((socket) => {
      startTlsSockets.add(socket);
      socket.on('close', () => startTlsSockets.delete(socket));
      socket.on('error', () => {});
      let buf = '';
      let upgraded = false;
      socket.write('220 mock.adtv.local ESMTP\r\n');
      socket.on('data', (chunk) => {
        if (upgraded) return;
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\r\n')) !== -1) {
          const line = buf.slice(0, idx).toUpperCase();
          buf = buf.slice(idx + 2);
          if (line.startsWith('EHLO')) {
            socket.write('250-mock.adtv.local\r\n250 STARTTLS\r\n');
          } else if (line === 'STARTTLS') {
            upgraded = true;
            socket.write('220 Ready to start TLS\r\n');
            break;
          }
        }
      });
    });
    await new Promise((resolve) => startTlsBlackhole.listen(0, '127.0.0.1', resolve));
    const stAddr = startTlsBlackhole.address();
    try {
      const startTlsMailer = createSmtpMailer({
        host: '127.0.0.1',
        port: stAddr.port,
        secure: false,
        useStartTls: true,
        timeoutMs: 150,
      });
      await assert.rejects(
        () =>
          startTlsMailer.sendMail({
            to: 'ops@example.com',
            subject: 'STARTTLS Timeout Test',
            text: 'Should time out before STARTTLS completes',
          }),
        /SMTP timeout after 150ms/
      );
    } finally {
      for (const s of startTlsSockets) {
        s.destroy();
      }
      startTlsBlackhole.closeAllConnections?.();
      await new Promise((resolve) => startTlsBlackhole.close(() => resolve()));
    }
  });

  it('12. Validates playlist items/layouts, clamps sound_display_settings, sanitizes negative telemetry, supports ?now=, and guards duplicate device IDs', async () => {
    // 1. Playlist GET 404, invalid layout 400, non-finite ticker_speed 400
    const missingPlGet = await apiJson('/api/admin/playlists/nonexistent-pl', { token: adminToken });
    assert.equal(missingPlGet.status, 404);

    const badLayoutCreate = await apiJson('/api/admin/playlists', {
      method: 'POST',
      token: adminToken,
      body: { name: 'Bad Layout PL', layout: 'diagonal', ticker_speed: 35 },
    });
    assert.equal(badLayoutCreate.status, 400);
    assert.ok(badLayoutCreate.data?.error);

    const badSpeedCreate = await apiJson('/api/admin/playlists', {
      method: 'POST',
      token: adminToken,
      body: { name: 'Bad Speed PL', layout: 'fullscreen', ticker_speed: 'fast' },
    });
    assert.equal(badSpeedCreate.status, 400);

    const validPl = await apiJson('/api/admin/playlists', {
      method: 'POST',
      token: adminToken,
      body: { name: 'Validation PL', layout: 'fullscreen' },
    });
    assert.equal(validPl.status, 201);

    const badLayoutUpdate = await apiJson(`/api/admin/playlists/${validPl.data.id}`, {
      method: 'PUT',
      token: adminToken,
      body: { layout: 'hexagonal' },
    });
    assert.equal(badLayoutUpdate.status, 400);

    // 2. [T2-F6-02] Playlist items validation: non-array, missing media_id, nonexistent media_id, non-finite duration_sec, missing playlist 404
    const missingPlItems = await apiJson('/api/admin/playlists/nonexistent-pl/items', {
      method: 'PUT',
      token: adminToken,
      body: { items: [] },
    });
    assert.equal(missingPlItems.status, 404);

    const nonArrayItems = await apiJson(`/api/admin/playlists/${validPl.data.id}/items`, {
      method: 'PUT',
      token: adminToken,
      body: { items: 'not-an-array' },
    });
    assert.equal(nonArrayItems.status, 400);

    const missingMediaField = await apiJson(`/api/admin/playlists/${validPl.data.id}/items`, {
      method: 'PUT',
      token: adminToken,
      body: { items: [{ duration_sec: 5 }] },
    });
    assert.equal(missingMediaField.status, 400);

    const nonexistentMedia = await apiJson(`/api/admin/playlists/${validPl.data.id}/items`, {
      method: 'PUT',
      token: adminToken,
      body: { items: [{ media_id: 'does-not-exist-media', duration_sec: 5 }] },
    });
    assert.equal(nonexistentMedia.status, 400);
    assert.match(nonexistentMedia.data.error, /does-not-exist-media/);

    const badDuration = await apiJson(`/api/admin/playlists/${validPl.data.id}/items`, {
      method: 'PUT',
      token: adminToken,
      body: { items: [{ media_id: 'media-demo-1', duration_sec: 'abc' }] },
    });
    assert.equal(badDuration.status, 400);

    const clampedDuration = await apiJson(`/api/admin/playlists/${validPl.data.id}/items`, {
      method: 'PUT',
      token: adminToken,
      body: { items: [{ media_id: 'media-demo-1', duration_sec: 0 }] },
    });
    assert.equal(clampedDuration.status, 200);
    assert.equal(clampedDuration.data.items[0].duration_sec, 2);

    // 3. Duplicate device ID on POST /api/admin/devices -> 409, and invalid orientation/negative alert minutes on POST
    const badOrientCreate = await apiJson('/api/admin/devices', {
      method: 'POST',
      token: adminToken,
      body: { id: 'tv-dup-guard', sound_display_settings: { orientation: 'diagonal' } },
    });
    assert.equal(badOrientCreate.status, 400);

    const devCreate1 = await apiJson('/api/admin/devices', {
      method: 'POST',
      token: adminToken,
      body: {
        id: 'tv-dup-guard',
        name: 'Dup Guard TV',
        offline_alert_minutes: -5,
        sound_display_settings: { volume: -10, brightness: 500, orientation: 'reverse-portrait' },
      },
    });
    assert.equal(devCreate1.status, 201);
    assert.equal(devCreate1.data.offline_alert_minutes, 0);
    assert.equal(devCreate1.data.sound_display_settings.volume, 0);
    assert.equal(devCreate1.data.sound_display_settings.brightness, 100);
    assert.equal(devCreate1.data.sound_display_settings.orientation, 'reverse-portrait');

    const devCreateDup = await apiJson('/api/admin/devices', {
      method: 'POST',
      token: adminToken,
      body: { id: 'tv-dup-guard', name: 'Dup Guard 2' },
    });
    assert.equal(devCreateDup.status, 409);
    assert.ok(devCreateDup.data?.error);

    // 4. [T2-F8-03] PUT /api/admin/devices/:id rejects invalid orientations and clamps volume/brightness/offline_alert_minutes
    for (const badOrient of ['diagonal', 'upside-down-99', 123, '']) {
      const badOrientPut = await apiJson('/api/admin/devices/tv-dup-guard', {
        method: 'PUT',
        token: adminToken,
        body: { sound_display_settings: { orientation: badOrient } },
      });
      assert.equal(badOrientPut.status, 400, `Expected 400 for orientation=${String(badOrient)}`);
    }

    const clampedPut = await apiJson('/api/admin/devices/tv-dup-guard', {
      method: 'PUT',
      token: adminToken,
      body: {
        offline_alert_minutes: -12,
        sound_display_settings: { volume: -5, brightness: 999, orientation: 'portrait' },
      },
    });
    assert.equal(clampedPut.status, 200);
    assert.equal(clampedPut.data.offline_alert_minutes, 0);
    assert.equal(clampedPut.data.sound_display_settings.volume, 0);
    assert.equal(clampedPut.data.sound_display_settings.brightness, 100);
    assert.equal(clampedPut.data.sound_display_settings.orientation, 'portrait');

    // 5. [T2-F9-02] Negative and non-numeric heartbeat telemetry never persists < 0
    const negHbNew = await apiJson('/api/devices/tv-neg-telemetry/heartbeat', {
      method: 'POST',
      body: {
        ramTotalMb: -100,
        ramFreeMb: -50,
        storageTotalMb: -200,
        storageFreeMb: -10,
        uptimeSec: 'abc',
        versionCode: -3,
      },
    });
    assert.equal(negHbNew.status, 200);
    const negDev = await getDevice('tv-neg-telemetry');
    assert.equal(negDev.ram_total_mb, 0);
    assert.equal(negDev.ram_free_mb, 0);
    assert.equal(negDev.storage_total_mb, 0);
    assert.equal(negDev.storage_free_mb, 0);
    assert.equal(negDev.uptime_sec, 0);
    assert.equal(negDev.version_code, 0);

    // Valid telemetry followed by negative update preserves prior >= 0 values
    await apiJson('/api/devices/tv-neg-telemetry/heartbeat', {
      method: 'POST',
      body: { ramTotalMb: 2048, uptimeSec: 120, versionCode: 2 },
    });
    await apiJson('/api/devices/tv-neg-telemetry/heartbeat', {
      method: 'POST',
      body: { ramTotalMb: -999, uptimeSec: -5, versionCode: -1 },
    });
    const preservedDev = await getDevice('tv-neg-telemetry');
    assert.equal(preservedDev.ram_total_mb, 2048);
    assert.equal(preservedDev.uptime_sec, 120);
    assert.equal(preservedDev.version_code, 2);

    // 6. Optional ?now=<epochMs> on GET /api/admin/devices and GET /api/admin/dashboard (64999ms online vs 65000ms offline)
    const hbWindow = await apiJson('/api/devices/tv-dup-guard/heartbeat', {
      method: 'POST',
      body: { versionCode: 1 },
    });
    assert.equal(hbWindow.status, 200);
    const t0 = hbWindow.data.serverTime;

    const devsInside = await apiJson(`/api/admin/devices?now=${t0 + 64_999}`, { token: adminToken });
    assert.equal(devsInside.status, 200);
    assert.equal(devsInside.data.find((d) => d.id === 'tv-dup-guard')?.online, true);

    const devsBoundary = await apiJson(`/api/admin/devices?now=${t0 + 65_000}`, { token: adminToken });
    assert.equal(devsBoundary.status, 200);
    assert.equal(devsBoundary.data.find((d) => d.id === 'tv-dup-guard')?.online, false);

    const dashInside = await apiJson(`/api/admin/dashboard?now=${t0 + 64_999}`, { token: adminToken });
    const dashBoundary = await apiJson(`/api/admin/dashboard?now=${t0 + 65_000}`, { token: adminToken });
    assert.equal(dashInside.status, 200);
    assert.equal(dashBoundary.status, 200);
    assert.equal(dashInside.data.devices.find((d) => d.id === 'tv-dup-guard')?.online, true);
    assert.equal(dashBoundary.data.devices.find((d) => d.id === 'tv-dup-guard')?.online, false);
    assert.ok(dashBoundary.data.stats.offline > dashInside.data.stats.offline);
  });

  it('13. Rejects duplicate/colliding item.id, whitespace/array numeric coercion, and invalid playlist/device string or null inputs', async () => {
    // 1. Duplicate / invalid / cross-playlist colliding item.id in PUT /api/admin/playlists/:id/items
    const plCreate = await apiJson('/api/admin/playlists', {
      method: 'POST',
      token: adminToken,
      body: { name: 'Item ID Check', layout: 'fullscreen' },
    });
    assert.equal(plCreate.status, 201);
    const plId = plCreate.data.id;

    // Duplicate item.id in same items array -> 400
    const dupSameRes = await apiJson(`/api/admin/playlists/${plId}/items`, {
      method: 'PUT',
      token: adminToken,
      body: {
        items: [
          { id: 'dup-id-1', media_id: 'media-demo-1', duration_sec: 5 },
          { id: 'dup-id-1', media_id: 'media-demo-2', duration_sec: 5 },
        ],
      },
    });
    assert.equal(dupSameRes.status, 400);
    assert.match(dupSameRes.data.error, /Duplicate item id/);

    // Invalid explicit item.id ('', '   ', null, 123) -> 400
    for (const badItemId of ['', '   ', null, 123]) {
      const badIdRes = await apiJson(`/api/admin/playlists/${plId}/items`, {
        method: 'PUT',
        token: adminToken,
        body: { items: [{ id: badItemId, media_id: 'media-demo-1', duration_sec: 5 }] },
      });
      assert.equal(badIdRes.status, 400, `Expected 400 for item.id=${JSON.stringify(badItemId)}`);
    }

    // Cross-playlist colliding item.id ('item-1' belongs to default-playlist) -> 200 with regenerated unique ID
    const crossCollideRes = await apiJson(`/api/admin/playlists/${plId}/items`, {
      method: 'PUT',
      token: adminToken,
      body: {
        items: [
          { id: 'item-1', media_id: 'media-demo-1', duration_sec: 5 },
          { id: 'custom-pl-item-2', media_id: 'media-demo-2', duration_sec: 6 },
        ],
      },
    });
    assert.equal(crossCollideRes.status, 200);
    assert.equal(crossCollideRes.data.items.length, 2);
    assert.notEqual(crossCollideRes.data.items[0].id, 'item-1');
    assert.equal(crossCollideRes.data.items[1].id, 'custom-pl-item-2');

    // Same-playlist reorder preserving its own item.id -> 200 and preserves ID
    const preservedId = crossCollideRes.data.items[0].id;
    const reorderRes = await apiJson(`/api/admin/playlists/${plId}/items`, {
      method: 'PUT',
      token: adminToken,
      body: {
        items: [
          { id: 'custom-pl-item-2', media_id: 'media-demo-2', duration_sec: 6 },
          { id: preservedId, media_id: 'media-demo-1', duration_sec: 5 },
        ],
      },
    });
    assert.equal(reorderRes.status, 200);
    assert.equal(reorderRes.data.items[0].id, 'custom-pl-item-2');
    assert.equal(reorderRes.data.items[1].id, preservedId);

    // default-playlist still keeps original item-1
    const defPl = await apiJson('/api/admin/playlists/default-playlist', { token: adminToken });
    assert.equal(defPl.status, 200);
    assert.equal(defPl.data.items[0].id, 'item-1');

    // 2. Whitespace '   ' and array [] / [5] non-scalar numeric coercion rejection
    await apiJson('/api/devices/tv-ws-array/heartbeat', {
      method: 'POST',
      body: {
        versionCode: 7,
        ramTotalMb: 4096,
        ramFreeMb: 2048,
        storageTotalMb: 32768,
        storageFreeMb: 16000,
        uptimeSec: 500,
      },
    });
    for (const badScalar of ['   ', [], [5]]) {
      await apiJson('/api/devices/tv-ws-array/heartbeat', {
        method: 'POST',
        body: {
          versionCode: badScalar,
          ramTotalMb: badScalar,
          ramFreeMb: badScalar,
          storageTotalMb: badScalar,
          storageFreeMb: badScalar,
          uptimeSec: badScalar,
        },
      });
    }
    const wsDev = await getDevice('tv-ws-array');
    assert.equal(wsDev.version_code, 7);
    assert.equal(wsDev.ram_total_mb, 4096);
    assert.equal(wsDev.ram_free_mb, 2048);
    assert.equal(wsDev.storage_total_mb, 32768);
    assert.equal(wsDev.storage_free_mb, 16000);
    assert.equal(wsDev.uptime_sec, 500);

    for (const badNum of ['   ', [], [5]]) {
      const badVol = await apiJson('/api/admin/devices/tv-ws-array', {
        method: 'PUT',
        token: adminToken,
        body: { sound_display_settings: { volume: badNum } },
      });
      assert.equal(badVol.status, 400);

      const badBright = await apiJson('/api/admin/devices/tv-ws-array', {
        method: 'PUT',
        token: adminToken,
        body: { sound_display_settings: { brightness: badNum } },
      });
      assert.equal(badBright.status, 400);

      const badAlert = await apiJson('/api/admin/devices/tv-ws-array', {
        method: 'PUT',
        token: adminToken,
        body: { offline_alert_minutes: badNum },
      });
      assert.equal(badAlert.status, 400);

      const badSpeedPost = await apiJson('/api/admin/playlists', {
        method: 'POST',
        token: adminToken,
        body: { name: 'Bad Speed', layout: 'fullscreen', ticker_speed: badNum },
      });
      assert.equal(badSpeedPost.status, 400);

      const badSpeedPut = await apiJson(`/api/admin/playlists/${plId}`, {
        method: 'PUT',
        token: adminToken,
        body: { ticker_speed: badNum },
      });
      assert.equal(badSpeedPut.status, 400);

      const badDur = await apiJson(`/api/admin/playlists/${plId}/items`, {
        method: 'PUT',
        token: adminToken,
        body: { items: [{ media_id: 'media-demo-1', duration_sec: badNum }] },
      });
      assert.equal(badDur.status, 400);
    }

    // Blank null/'' duration_sec still defaults cleanly to 10 (200)
    const blankDur = await apiJson(`/api/admin/playlists/${plId}/items`, {
      method: 'PUT',
      token: adminToken,
      body: {
        items: [
          { media_id: 'media-demo-1', duration_sec: null },
          { media_id: 'media-demo-2', duration_sec: '' },
        ],
      },
    });
    assert.equal(blankDur.status, 200);
    assert.equal(blankDur.data.items[0].duration_sec, 10);
    assert.equal(blankDur.data.items[1].duration_sec, 10);

    // 3. POST/PUT playlists & devices null/object/empty string & ticker_speed alignment
    for (const badName of [null, '', '   ', { obj: 1 }, 123, []]) {
      const badPlPost = await apiJson('/api/admin/playlists', {
        method: 'POST',
        token: adminToken,
        body: { name: badName },
      });
      assert.equal(badPlPost.status, 400, `Expected 400 for POST playlist name=${JSON.stringify(badName)}`);

      const badPlPut = await apiJson(`/api/admin/playlists/${plId}`, {
        method: 'PUT',
        token: adminToken,
        body: { name: badName },
      });
      assert.equal(badPlPut.status, 400, `Expected 400 for PUT playlist name=${JSON.stringify(badName)}`);
    }

    for (const field of ['ticker_text', 'bg_color', 'accent_color', 'branding_title', 'sidebar_title', 'sidebar_body']) {
      for (const badVal of [null, { obj: 1 }, 123, []]) {
        const resPost = await apiJson('/api/admin/playlists', {
          method: 'POST',
          token: adminToken,
          body: { name: 'Valid PL', [field]: badVal },
        });
        assert.equal(resPost.status, 400, `Expected 400 for POST playlist ${field}=${JSON.stringify(badVal)}`);

        const resPut = await apiJson(`/api/admin/playlists/${plId}`, {
          method: 'PUT',
          token: adminToken,
          body: { [field]: badVal },
        });
        assert.equal(resPut.status, 400, `Expected 400 for PUT playlist ${field}=${JSON.stringify(badVal)}`);
      }
    }

    for (const badSpeed of [null, '']) {
      const badSpeedPost = await apiJson('/api/admin/playlists', {
        method: 'POST',
        token: adminToken,
        body: { name: 'Speed Gap', layout: 'fullscreen', ticker_speed: badSpeed },
      });
      assert.equal(badSpeedPost.status, 400);
    }

    // Device POST/PUT string & object validation
    for (const badDevBody of [
      { id: null },
      { id: { obj: 1 } },
      { id: '   ' },
      { name: null },
      { name: { obj: 1 } },
      { name: '   ' },
      { location: null },
      { location: { obj: 1 } },
      { offline_alert_email: null },
      { offline_alert_email: { obj: 1 } },
      { playlist_id: { obj: 1 } },
    ]) {
      const badDevPost = await apiJson('/api/admin/devices', {
        method: 'POST',
        token: adminToken,
        body: badDevBody,
      });
      assert.equal(badDevPost.status, 400, `Expected 400 for POST device ${JSON.stringify(badDevBody)}`);
    }

    for (const badDevPutBody of [
      { name: null },
      { name: { obj: 1 } },
      { name: '   ' },
      { location: null },
      { location: { obj: 1 } },
      { offline_alert_email: null },
      { offline_alert_email: { obj: 1 } },
      { playlist_id: { obj: 1 } },
    ]) {
      const badDevPut = await apiJson('/api/admin/devices/tv-ws-array', {
        method: 'PUT',
        token: adminToken,
        body: badDevPutBody,
      });
      assert.equal(badDevPut.status, 400, `Expected 400 for PUT device ${JSON.stringify(badDevPutBody)}`);
    }
  });

  it('14. Tier 5 hardening: serializes concurrent updateDevice/commands (SQLite & Firestore), offline monitor races, APK URL/version validation, proxy headers, default-playlist protection, power_on strings, and Vercel auth', async () => {
    // 1) Concurrent updateDevice in SQLite must not lose updates or clobber settings_revision
    await apiJson('/api/admin/devices', {
      method: 'POST',
      token: adminToken,
      body: { id: 'tv-conc-update', name: 'Conc Update TV' },
    });
    const beforeConc = await getDevice('tv-conc-update');
    const revBefore = beforeConc.settings_revision;

    await Promise.all([
      updateDevice('tv-conc-update', {
        working_hours: { enabled: true, start: '09:00', end: '17:00', days: [1, 2, 3], timezone: 'UTC' },
      }),
      updateDevice('tv-conc-update', {
        emergency_contact: { enabled: true, name: 'Conc Desk', phone: '555-1212', email: 'c@adtv.io', message: 'Call' },
      }),
      applyDeviceCommand('tv-conc-update', 'power-off', Date.now()),
    ]);

    const afterConc = await getDevice('tv-conc-update');
    assert.equal(afterConc.settings_revision, revBefore + 3);
    assert.equal(afterConc.working_hours.enabled, true);
    assert.deepEqual(afterConc.working_hours.days, [1, 2, 3]);
    assert.equal(afterConc.emergency_contact.enabled, true);
    assert.equal(afterConc.emergency_contact.name, 'Conc Desk');
    assert.equal(afterConc.power_on, 0);

    // 2) Concurrent updateDevice in Firestore mock (with async yields)
    const firestoreConcurrencyScript = `
      import module from 'node:module';
      import assert from 'node:assert/strict';

      const store = { media: new Map(), playlists: new Map(), devices: new Map(), apk_releases: new Map(), settings: new Map() };
      const tick = () => new Promise((r) => setTimeout(r, 15));
      function makeDocRef(col, id) {
        return {
          id,
          async get() {
            await tick();
            const d = store[col].get(id);
            return { exists: Boolean(d), id, data: () => (d ? structuredClone(d) : undefined) };
          },
          async set(data) { await tick(); store[col].set(id, structuredClone(data)); },
          async update(patch) {
            await tick();
            const cur = store[col].get(id);
            if (!cur) throw new Error('NOT_FOUND');
            store[col].set(id, { ...cur, ...structuredClone(patch) });
          },
          async delete() { store[col].delete(id); },
        };
      }
      function makeCol(col) {
        return {
          doc: (id) => makeDocRef(col, id),
          orderBy: () => makeCol(col),
          limit: () => makeCol(col),
          where: () => ({ limit: () => ({ async get() { return { empty: true, docs: [] }; } }) }),
          async get() {
            await tick();
            const docs = [...store[col].entries()].map(([id, v]) => ({ id, data: () => structuredClone(v), ref: makeDocRef(col, id) }));
            return { empty: docs.length === 0, docs };
          },
        };
      }
      globalThis.__MOCK_FS_CONC__ = { collection: (n) => makeCol(n) };
      const loaderCode = \`
        export function resolve(specifier, context, next) {
          if (specifier === 'firebase-admin/app' || specifier === 'firebase-admin/firestore') {
            return { url: 'mock://' + specifier, shortCircuit: true };
          }
          return next(specifier, context);
        }
        export function load(url, context, next) {
          if (url === 'mock://firebase-admin/app') {
            return { format: 'module', shortCircuit: true, source: 'export const getApps = () => [1]; export const initializeApp = () => {}; export const cert = (x) => x;' };
          }
          if (url === 'mock://firebase-admin/firestore') {
            return { format: 'module', shortCircuit: true, source: 'export const getFirestore = () => globalThis.__MOCK_FS_CONC__;' };
          }
          return next(url, context);
        }
      \`;
      module.register('data:text/javascript,' + encodeURIComponent(loaderCode), import.meta.url);
      process.env.FIREBASE_PROJECT_ID = 'mock-project';
      process.env.FIREBASE_CLIENT_EMAIL = 'mock@example.com';
      process.env.FIREBASE_PRIVATE_KEY = 'mock-key';

      const db = await import('./server/db.mjs');
      await db.ensureDb();
      await db.createDevice({ id: 'fs-conc-1', name: 'FS Conc', registered: 1 });
      const d0 = await db.getDevice('fs-conc-1');
      await Promise.all([
        db.updateDevice('fs-conc-1', { working_hours: { enabled: true, start: '10:00', end: '18:00', days: [2, 4], timezone: 'UTC' } }),
        db.updateDevice('fs-conc-1', { emergency_contact: { enabled: true, name: 'FS Ops', phone: '999', email: 'fs@adtv.io', message: 'Help' } }),
      ]);
      const d1 = await db.getDevice('fs-conc-1');
      assert.equal(d1.settings_revision, d0.settings_revision + 2);
      assert.equal(d1.working_hours.enabled, true);
      assert.equal(d1.emergency_contact.enabled, true);
    `;
    const webPanelRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
    const fsConcRes = await execFileAsync(process.execPath, ['--input-type=module', '-e', firestoreConcurrencyScript], {
      cwd: webPanelRoot,
      env: { ...process.env, ADTV_NO_LISTEN: '1' },
    });
    assert.equal(fsConcRes.stderr.trim(), '');

    // 3) Concurrent evaluateOfflineAlerts & heartbeat-during-SMTP race
    await apiJson('/api/admin/devices', {
      method: 'POST',
      token: adminToken,
      body: {
        id: 'tv-alert-race',
        name: 'Alert Race TV',
        offline_alert_minutes: 2,
        offline_alert_email: 'race-alert@example.com',
      },
    });
    const hbRace = await apiJson('/api/devices/tv-alert-race/heartbeat', {
      method: 'POST',
      body: { versionCode: 1 },
    });
    const tRace = hbRace.data.serverTime;

    let mailCount = 0;
    const slowMailer = {
      isConfigured: true,
      async sendMail() {
        await new Promise((r) => setTimeout(r, 40));
        mailCount += 1;
        return { accepted: ['race-alert@example.com'] };
      },
    };
    const [e1, e2] = await Promise.all([
      evaluateOfflineAlerts({ db: { listDevices, setDeviceOfflineAlertSent }, mailer: slowMailer, now: tRace + 180_000 }),
      evaluateOfflineAlerts({ db: { listDevices, setDeviceOfflineAlertSent }, mailer: slowMailer, now: tRace + 180_000 }),
    ]);
    assert.equal(mailCount, 1);
    assert.equal(e1.sent.length + e2.sent.length, 1);

    // Heartbeat arriving mid-SMTP-send must leave offline_alert_sent_at === null
    await apiJson('/api/devices/tv-alert-race/heartbeat', {
      method: 'POST',
      body: { versionCode: 1 },
    });
    const tRecoveryBase = (await getDevice('tv-alert-race')).last_seen;
    let recoveryTriggered = false;
    const midFlightRecoveryMailer = {
      isConfigured: true,
      async sendMail() {
        if (!recoveryTriggered) {
          recoveryTriggered = true;
          await upsertDeviceHeartbeat('tv-alert-race', { currentSlide: 'Recovered Mid-Send' });
        }
        return { accepted: ['race-alert@example.com'] };
      },
    };
    await evaluateOfflineAlerts({
      db: { listDevices, setDeviceOfflineAlertSent },
      mailer: midFlightRecoveryMailer,
      now: tRecoveryBase + 180_000,
    });
    const devAfterMidRecovery = await getDevice('tv-alert-race');
    assert.equal(devAfterMidRecovery.offline_alert_sent_at, null);

    // 4) POST /command with array [], power_on: '0'/'false', DELETE default-playlist
    const arrCmd = await apiJson('/api/admin/devices/tv-conc-update/command', {
      method: 'POST',
      token: adminToken,
      body: [],
    });
    assert.equal(arrCmd.status, 400);

    const pwrStrZero = await apiJson('/api/admin/devices/tv-conc-update', {
      method: 'PUT',
      token: adminToken,
      body: { power_on: '1' },
    });
    assert.equal(pwrStrZero.status, 200);
    assert.equal(pwrStrZero.data.power_on, 1);

    const pwrStrOff = await apiJson('/api/admin/devices/tv-conc-update', {
      method: 'PUT',
      token: adminToken,
      body: { power_on: '0' },
    });
    assert.equal(pwrStrOff.status, 200);
    assert.equal(pwrStrOff.data.power_on, 0);

    const pwrInvalid = await apiJson('/api/admin/devices/tv-conc-update', {
      method: 'PUT',
      token: adminToken,
      body: { power_on: 'invalid-bool' },
    });
    assert.equal(pwrInvalid.status, 400);

    const delDef = await apiJson('/api/admin/playlists/default-playlist', {
      method: 'DELETE',
      token: adminToken,
    });
    assert.equal(delDef.status, 409);

    // 5) APK URL validation, versionCode boolean/float rejection, and GET /api/apk/latest multi-valued proxy headers
    const badApkJs = await apiJson('/api/admin/apk/url', {
      method: 'POST',
      token: adminToken,
      body: { versionCode: 99, versionName: '9.9.0', downloadUrl: 'javascript:alert(1)' },
    });
    assert.equal(badApkJs.status, 400);

    const badApkBool = await apiJson('/api/admin/apk/url', {
      method: 'POST',
      token: adminToken,
      body: { versionCode: true, versionName: '9.9.0', downloadUrl: 'https://example.com/app.apk' },
    });
    assert.equal(badApkBool.status, 400);

    const apkForm = new FormData();
    apkForm.append('file', new Blob([Buffer.from('fake-apk')], { type: 'application/vnd.android.package-archive' }), 'app.apk');
    apkForm.append('versionCode', 'true');
    apkForm.append('versionName', '1.0.2');
    const badUploadRes = await fetch(`${baseUrl}/api/admin/apk/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: apkForm,
    });
    assert.equal(badUploadRes.status, 400);

    const okApkForm = new FormData();
    okApkForm.append('file', new Blob([Buffer.from('valid-apk-bytes')], { type: 'application/vnd.android.package-archive' }), 'kiosk-v2.apk');
    okApkForm.append('versionCode', '2');
    okApkForm.append('versionName', '1.0.2');
    const okUploadRes = await fetch(`${baseUrl}/api/admin/apk/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: okApkForm,
    });
    assert.equal(okUploadRes.status, 201);

    const latestRes = await apiJson('/api/apk/latest', {
      headers: {
        'x-forwarded-proto': 'https, http',
        'x-forwarded-host': 'cdn.adtv.example, internal.local',
      },
    });
    assert.equal(latestRes.status, 200);
    assert.ok(latestRes.data.downloadUrl.startsWith('https://cdn.adtv.example/api/apk/download/'));

    // 6) Vercel fail-closed auth check when AUTH_SECRET / ADMIN_PASSWORD are absent
    const vercelAuthCheckScript = `
      import assert from 'node:assert/strict';
      process.env.VERCEL = '1';
      delete process.env.AUTH_SECRET;
      delete process.env.ADMIN_PASSWORD;
      const auth = await import('./server/auth.mjs');
      assert.throws(() => auth.verifyCredentials('admin', 'admin123'));
      assert.throws(() => auth.issueToken('admin'));
      assert.equal(auth.verifyToken('bad.token'), null);
    `;
    const vercelAuthRes = await execFileAsync(process.execPath, ['--input-type=module', '-e', vercelAuthCheckScript], {
      cwd: webPanelRoot,
      env: { ...process.env, ADTV_NO_LISTEN: '1' },
    });
    assert.equal(vercelAuthRes.stderr.trim(), '');
  });

  it('15. Tier 5 N2 regression: coerces playlist show_clock and show_branding strings ("0"/"false"/"1"/"true") and rejects invalid values', async () => {
    const postFalse = await apiJson('/api/admin/playlists', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Bool String Off',
        layout: 'fullscreen',
        show_clock: '0',
        show_branding: 'false',
      },
    });
    assert.equal(postFalse.status, 201);
    assert.equal(postFalse.data.show_clock, 0);
    assert.equal(postFalse.data.show_branding, 0);
    const plId = postFalse.data.id;

    const putOn = await apiJson(`/api/admin/playlists/${plId}`, {
      method: 'PUT',
      token: adminToken,
      body: {
        show_clock: 'true',
        show_branding: '1',
      },
    });
    assert.equal(putOn.status, 200);
    assert.equal(putOn.data.show_clock, 1);
    assert.equal(putOn.data.show_branding, 1);

    const putOff = await apiJson(`/api/admin/playlists/${plId}`, {
      method: 'PUT',
      token: adminToken,
      body: {
        show_clock: 'false',
        show_branding: '0',
      },
    });
    assert.equal(putOff.status, 200);
    assert.equal(putOff.data.show_clock, 0);
    assert.equal(putOff.data.show_branding, 0);

    for (const badBool of ['not-a-bool', null, 2, -1, '', []]) {
      const badPostClock = await apiJson('/api/admin/playlists', {
        method: 'POST',
        token: adminToken,
        body: { name: 'Bad Bool', show_clock: badBool },
      });
      assert.equal(badPostClock.status, 400, `Expected 400 for POST show_clock=${JSON.stringify(badBool)}`);

      const badPutBrand = await apiJson(`/api/admin/playlists/${plId}`, {
        method: 'PUT',
        token: adminToken,
        body: { show_branding: badBool },
      });
      assert.equal(badPutBrand.status, 400, `Expected 400 for PUT show_branding=${JSON.stringify(badBool)}`);
    }

    // Direct db.mjs createPlaylist / updatePlaylist coercion & ValidationError checks
    await assert.rejects(
      () =>
        dbModule.createPlaylist({
          id: 'pl-bad-bool-db',
          name: 'Bad DB',
          layout: 'fullscreen',
          ticker_text: '',
          ticker_speed: 35,
          bg_color: '#000',
          accent_color: '#fff',
          show_clock: 'invalid',
          show_branding: 1,
          branding_title: 'AdTV',
          sidebar_title: '',
          sidebar_body: '',
          revision: 'r1',
          updated_at: Date.now(),
        }),
      (err) => err instanceof dbModule.ValidationError && err.status === 400
    );
    await assert.rejects(
      () => dbModule.updatePlaylist(plId, { show_clock: 'invalid' }),
      (err) => err instanceof dbModule.ValidationError && err.status === 400
    );
  });
});
