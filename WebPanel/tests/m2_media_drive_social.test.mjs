import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';

const execFileAsync = promisify(execFile);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'adtv-m2-test-'));
const mainDataDir = path.join(tmpRoot, 'main-data');
const socialFile = path.join(tmpRoot, 'social-links.json');
const m1MigrationDir = path.join(tmpRoot, 'm1-migration');
const dynamicSwitchDir = path.join(tmpRoot, 'dynamic-switch');
fs.mkdirSync(mainDataDir, { recursive: true });
fs.mkdirSync(m1MigrationDir, { recursive: true });
fs.mkdirSync(dynamicSwitchDir, { recursive: true });

process.env.DATA_DIR = mainDataDir;
process.env.SOCIAL_LINKS_FILE = socialFile;
process.env.ALERT_MAIL_TRANSPORT = 'memory';
process.env.ADTV_NO_LISTEN = '1';
delete process.env.GOOGLE_DRIVE_CONFIG;

const dbModule = await import('../server/db.mjs');
const serverModule = await import('../server/index.mjs');
const driveModule = await import('../server/storage/googleDrive.mjs');
const socialModule = await import('../server/storage/socialLinks.mjs');

const {
  ensureDb,
  closeDb,
  getDataDir,
  getUploadsDir,
  getApkDir,
  getMedia,
  createMedia,
  getPlaylistWithItems,
  getStandardDriveConfig,
  setStandardDriveConfig,
  getDevice,
} = dbModule;

const { app: _app, startServer, stopServer } = serverModule;
const { createGoogleDriveAdapter, DriveUploadError, detectUploadedMediaType } = driveModule;
const { parseSocialUrl, readSocialLinks, addSocialLink, removeSocialLink, withSocialSyncLock } = socialModule;

let baseUrl = '';
let adminToken = '';

async function apiJson(pathname, { method = 'GET', token, body, rawBody, headers: extraHeaders = {} } = {}) {
  const headers = { ...extraHeaders };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined && rawBody === undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, headers: res.headers, text, data: json };
}

async function uploadMultipart(pathname, { token, filename = 'test.png', mimeType = 'image/png', buffer = Buffer.from('fake'), fieldName = 'file', fields = {} } = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null) {
      form.append(k, String(v));
    }
  }
  if (buffer !== null && buffer !== undefined) {
    form.append(fieldName, new Blob([buffer], { type: mimeType }), filename);
  }
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: 'POST',
    headers,
    body: form,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, data: json, text };
}

describe('Milestone M2 — Media Types, Google Drive Adapter & Social Links JSON', () => {
  before(async () => {
    await ensureDb();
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

  it('1. Dynamic directory helpers follow DATA_DIR and SOCIAL_LINKS_FILE changes at runtime', () => {
    assert.equal(getDataDir(), mainDataDir);
    assert.equal(getUploadsDir(), path.join(mainDataDir, 'uploads'));
    assert.equal(getApkDir(), path.join(mainDataDir, 'apks'));

    const prevDataDir = process.env.DATA_DIR;
    const prevSocialFile = process.env.SOCIAL_LINKS_FILE;
    try {
      process.env.DATA_DIR = dynamicSwitchDir;
      delete process.env.SOCIAL_LINKS_FILE;
      assert.equal(getDataDir(), dynamicSwitchDir);
      assert.equal(getUploadsDir(), path.join(dynamicSwitchDir, 'uploads'));
      assert.equal(getApkDir(), path.join(dynamicSwitchDir, 'apks'));
      assert.equal(
        socialModule.resolveSocialLinksFile(),
        path.join(dynamicSwitchDir, 'social-links.json')
      );
    } finally {
      process.env.DATA_DIR = prevDataDir;
      process.env.SOCIAL_LINKS_FILE = prevSocialFile;
    }
  });

  it('2. Uploads image, video, and PDF (document), rejects unsupported files/MulterError, and serves /uploads dynamically', async () => {
    const imgUp = await uploadMultipart('/api/admin/media/upload', {
      token: adminToken,
      filename: 'promo.png',
      mimeType: 'image/png',
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      fields: { title: 'Promo PNG' },
    });
    assert.equal(imgUp.status, 201);
    assert.equal(imgUp.data.type, 'image');
    assert.equal(imgUp.data.storage_account, 'local');
    assert.equal(imgUp.data.storage_provider, 'local');
    assert.ok(imgUp.data.url.startsWith('/uploads/'));

    const staticFetch = await fetch(`${baseUrl}${imgUp.data.url}`);
    assert.equal(staticFetch.status, 200);

    const vidUp = await uploadMultipart('/api/admin/media/upload', {
      token: adminToken,
      filename: 'spot.mp4',
      mimeType: 'video/mp4',
      buffer: Buffer.from('fake-mp4-bytes'),
      fields: { title: 'Promo MP4' },
    });
    assert.equal(vidUp.status, 201);
    assert.equal(vidUp.data.type, 'video');
    assert.equal(vidUp.data.mime_type, 'video/mp4');

    const pdfUp = await uploadMultipart('/api/admin/media/upload', {
      token: adminToken,
      filename: 'menu.pdf',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from('%PDF-1.4 mock'),
      fields: { title: 'Lunch Menu PDF' },
    });
    assert.equal(pdfUp.status, 201);
    assert.equal(pdfUp.data.type, 'document');
    assert.equal(pdfUp.data.mime_type, 'application/pdf');
    assert.ok(Number(pdfUp.data.size_bytes) > 0);

    // Unsupported file types must return 400 and leave zero orphan disk files or DB rows
    const uploadsBefore = fs.readdirSync(getUploadsDir());
    const mediaBefore = (await apiJson('/api/admin/media', { token: adminToken })).data.length;

    const exeUp = await uploadMultipart('/api/admin/media/upload', {
      token: adminToken,
      filename: 'malware.exe',
      mimeType: 'application/x-msdownload',
      buffer: Buffer.from('MZ'),
      fields: { title: 'Bad EXE' },
    });
    assert.equal(exeUp.status, 400);
    assert.ok(exeUp.data.error);

    const htmlUp = await uploadMultipart('/api/admin/media/upload', {
      token: adminToken,
      filename: 'page.html',
      mimeType: 'text/html',
      buffer: Buffer.from('<html></html>'),
      fields: { title: 'Bad HTML' },
    });
    assert.equal(htmlUp.status, 400);
    assert.ok(htmlUp.data.error);

    // Missing file -> 400; wrong field name (MulterError) -> 400 (never 500)
    const missingFile = await uploadMultipart('/api/admin/media/upload', {
      token: adminToken,
      buffer: null,
      fields: { title: 'No File' },
    });
    assert.equal(missingFile.status, 400);

    const wrongField = await uploadMultipart('/api/admin/media/upload', {
      token: adminToken,
      fieldName: 'wrongFieldName',
      filename: 'promo.png',
      mimeType: 'image/png',
      buffer: Buffer.from('png'),
    });
    assert.equal(wrongField.status, 400);
    assert.ok(wrongField.data.error);

    const uploadsAfter = fs.readdirSync(getUploadsDir());
    const mediaAfter = (await apiJson('/api/admin/media', { token: adminToken })).data.length;
    assert.deepEqual(uploadsAfter, uploadsBefore);
    assert.equal(mediaAfter, mediaBefore);

    assert.throws(
      () => detectUploadedMediaType('application/x-msdownload', 'dropper.exe'),
      (err) => err instanceof DriveUploadError && err.status === 400
    );
  });

  it('3. Hardens POST /api/admin/media/url validation and prevents SOCIAL_LINKS_FILE creation on invalid social URLs', async () => {
    // Ensure socialFile does not exist initially
    assert.equal(fs.existsSync(socialFile), false);

    // Non-plain-object body, non-string title/url, whitespace, invalid/null/empty type, unsafe protocols
    const invalidPayloads = [
      [],
      { title: 123, url: 'https://example.com', type: 'web' },
      { title: 'Valid', url: { href: 'https://example.com' }, type: 'web' },
      { title: '   ', url: 'https://example.com', type: 'web' },
      { title: 'Valid', url: '   ', type: 'web' },
      { title: 'Bad Type Null', url: 'https://example.com', type: null },
      { title: 'Bad Type Empty', url: 'https://example.com', type: '' },
      { title: 'Bad Type Exe', url: 'https://example.com', type: 'exe' },
      { title: 'JS Proto', url: 'javascript:alert(1)', type: 'web' },
      { title: 'Data Proto', url: 'data:text/html,hi', type: 'web' },
      { title: 'FTP Proto', url: 'ftp://files.example.com/a', type: 'web' },
      { title: 'Malformed', url: 'not-a-url', type: 'web' },
      { title: 'Bad YT', url: 'https://evil.example.com/v/123', type: 'youtube' },
      { title: 'Bad TT', url: 'https://tiktok.com/', type: 'tiktok' },
      { title: 'Bad IG', url: 'https://instagram.com/explore/', type: 'instagram' },
      { title: 'Cross Platform', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', type: 'tiktok' },
    ];

    for (const payload of invalidPayloads) {
      const res = await apiJson('/api/admin/media/url', {
        method: 'POST',
        token: adminToken,
        body: payload,
      });
      assert.equal(res.status, 400, `Expected 400 for payload ${JSON.stringify(payload)}, got ${res.status}`);
      assert.ok(res.data.error);
    }

    // Critical: SOCIAL_LINKS_FILE must NOT have been created by any invalid request or read
    assert.equal(fs.existsSync(socialFile), false);
    const emptyRead = await readSocialLinks();
    assert.deepEqual(emptyRead.links, []);
    assert.equal(fs.existsSync(socialFile), false);

    // Default type === undefined -> 'web'
    const webRes = await apiJson('/api/admin/media/url', {
      method: 'POST',
      token: adminToken,
      body: { title: 'Weather Board', url: 'https://example.com/weather' },
    });
    assert.equal(webRes.status, 201);
    assert.equal(webRes.data.type, 'web');
    assert.equal(webRes.data.storage_account, 'external-url');
  });

  it('4. Persists YouTube/TikTok/Instagram to SOCIAL_LINKS_FILE, tolerates {}, syncs DB & player, and cleans up on DELETE', async () => {
    // Write "{}" into SOCIAL_LINKS_FILE to simulate empty/corrupt initial JSON
    fs.writeFileSync(socialFile, '{}', 'utf8');

    const mediaBefore = await apiJson('/api/admin/media', { token: adminToken });
    assert.equal(mediaBefore.status, 200);

    const ytWatch = await apiJson('/api/admin/media/url', {
      method: 'POST',
      token: adminToken,
      body: { title: 'YT Watch', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', type: 'youtube' },
    });
    assert.equal(ytWatch.status, 201);
    assert.equal(ytWatch.data.embed_url, 'https://www.youtube.com/embed/dQw4w9WgXcQ');
    assert.equal(ytWatch.data.embedUrl, 'https://www.youtube.com/embed/dQw4w9WgXcQ');

    const ytShort = await apiJson('/api/admin/media/url', {
      method: 'POST',
      token: adminToken,
      body: { title: 'YT Short', url: 'https://youtube.com/shorts/abcdefghijk', type: 'youtube' },
    });
    assert.equal(ytShort.status, 201);
    assert.equal(ytShort.data.embed_url, 'https://www.youtube.com/embed/abcdefghijk');

    const ytBe = await apiJson('/api/admin/media/url', {
      method: 'POST',
      token: adminToken,
      body: { title: 'YT Share', url: 'https://youtu.be/xyz12345678', type: 'youtube' },
    });
    assert.equal(ytBe.status, 201);

    const ytEmbed = await apiJson('/api/admin/media/url', {
      method: 'POST',
      token: adminToken,
      body: { title: 'YT Embed', url: 'https://www.youtube.com/embed/embed123456', type: 'youtube' },
    });
    assert.equal(ytEmbed.status, 201);

    const ttRes = await apiJson('/api/admin/media/url', {
      method: 'POST',
      token: adminToken,
      body: { title: 'TT Clip', url: 'https://www.tiktok.com/@brand/video/7234567890123456789', type: 'tiktok' },
    });
    assert.equal(ttRes.status, 201);
    assert.equal(ttRes.data.embed_url, 'https://www.tiktok.com/embed/v2/7234567890123456789');

    const igPost = await apiJson('/api/admin/media/url', {
      method: 'POST',
      token: adminToken,
      body: { title: 'IG Post', url: 'https://www.instagram.com/p/CAbCdEf1234/', type: 'instagram' },
    });
    assert.equal(igPost.status, 201);
    assert.equal(igPost.data.embed_url, 'https://www.instagram.com/p/CAbCdEf1234/embed');

    const igReel = await apiJson('/api/admin/media/url', {
      method: 'POST',
      token: adminToken,
      body: { title: 'IG Reel', url: 'https://www.instagram.com/reel/CxYz123AbCd/', type: 'instagram' },
    });
    assert.equal(igReel.status, 201);
    assert.equal(igReel.data.embed_url, 'https://www.instagram.com/reel/CxYz123AbCd/embed');

    const igTv = await apiJson('/api/admin/media/url', {
      method: 'POST',
      token: adminToken,
      body: { title: 'IG TV', url: 'https://www.instagram.com/tv/IgtvCode99/', type: 'instagram' },
    });
    assert.equal(igTv.status, 201);
    assert.equal(igTv.data.embed_url, 'https://www.instagram.com/tv/IgtvCode99/embed');

    // Verify invalid social URL does NOT modify existing SOCIAL_LINKS_FILE
    const rawBeforeInvalid = fs.readFileSync(socialFile, 'utf8');
    const badYt = await apiJson('/api/admin/media/url', {
      method: 'POST',
      token: adminToken,
      body: { title: 'Bad YT 2', url: 'https://evil.example.com/v/123', type: 'youtube' },
    });
    assert.equal(badYt.status, 400);
    assert.equal(fs.readFileSync(socialFile, 'utf8'), rawBeforeInvalid);

    // Verify GET /api/admin/media/social-links
    const socialEndpoint = await apiJson('/api/admin/media/social-links', { token: adminToken });
    assert.equal(socialEndpoint.status, 200);
    assert.equal(socialEndpoint.data.links.length, 8);

    // Pre-populate an external entry directly in SOCIAL_LINKS_FILE and verify GET /api/admin/media backfills it
    await addSocialLink({
      id: 'media-ext-sync-1',
      title: 'Synced External YT',
      type: 'youtube',
      url: 'https://youtu.be/syncVid9999',
    });
    const listAfterSync = await apiJson('/api/admin/media', { token: adminToken });
    assert.equal(listAfterSync.status, 200);
    assert.ok(listAfterSync.data.some((m) => m.id === 'media-ext-sync-1' && m.embed_url === 'https://www.youtube.com/embed/syncVid9999'));

    // Add YT, TT, IG to playlist and verify GET /api/player/:deviceId returns embed URLs
    const plRes = await apiJson('/api/admin/playlists', {
      method: 'POST',
      token: adminToken,
      body: { name: 'Social Playback Playlist', layout: 'fullscreen' },
    });
    assert.equal(plRes.status, 201);
    const playlistId = plRes.data.id;

    const putItems = await apiJson(`/api/admin/playlists/${playlistId}/items`, {
      method: 'PUT',
      token: adminToken,
      body: {
        items: [
          { media_id: ytWatch.data.id, duration_sec: 10 },
          { media_id: ttRes.data.id, duration_sec: 10 },
          { media_id: igReel.data.id, duration_sec: 10 },
        ],
      },
    });
    assert.equal(putItems.status, 200);

    const devRes = await apiJson('/api/admin/devices', {
      method: 'POST',
      token: adminToken,
      body: { id: 'tv-social-player', name: 'Social Player', playlist_id: playlistId },
    });
    assert.equal(devRes.status, 201);

    const playerRes = await apiJson('/api/player/tv-social-player');
    assert.equal(playerRes.status, 200);
    assert.equal(playerRes.data.registered, true);
    assert.equal(playerRes.data.playlist.items.length, 3);
    assert.equal(playerRes.data.playlist.items[0].type, 'youtube');
    assert.equal(playerRes.data.playlist.items[0].url, 'https://www.youtube.com/embed/dQw4w9WgXcQ');
    assert.equal(playerRes.data.playlist.items[0].original_url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    assert.equal(playerRes.data.playlist.items[1].type, 'tiktok');
    assert.equal(playerRes.data.playlist.items[1].url, 'https://www.tiktok.com/embed/v2/7234567890123456789');
    assert.equal(playerRes.data.playlist.items[2].type, 'instagram');
    assert.equal(playerRes.data.playlist.items[2].url, 'https://www.instagram.com/reel/CxYz123AbCd/embed');

    // DELETE removes from DB, playlist, and SOCIAL_LINKS_FILE
    const delRes = await apiJson(`/api/admin/media/${ttRes.data.id}`, {
      method: 'DELETE',
      token: adminToken,
    });
    assert.equal(delRes.status, 200);

    const diskAfterDel = JSON.parse(fs.readFileSync(socialFile, 'utf8'));
    assert.equal(diskAfterDel.links.some((l) => l.id === ttRes.data.id), false);
    const playerAfterDel = await apiJson('/api/player/tv-social-player');
    assert.equal(playerAfterDel.data.playlist.items.length, 2);
  });

  it('5. Manages standard & per-screen Drive config secrets, GOOGLE_DRIVE_CONFIG env fallback, and auto/screen/standard routing', async () => {
    // Unauth guard
    assert.equal((await apiJson('/api/admin/storage/drive')).status, 401);
    assert.equal((await apiJson('/api/admin/storage/drive', { method: 'PUT', body: {} })).status, 401);

    // Invalid bodies -> 400
    assert.equal(
      (await apiJson('/api/admin/storage/drive', { method: 'PUT', token: adminToken, body: ['bad'] })).status,
      400
    );

    // Env fallback when DB has no setting yet
    process.env.GOOGLE_DRIVE_CONFIG = JSON.stringify({
      enabled: true,
      mode: 'mock',
      folderId: 'env-folder-1',
      clientSecret: 'ENV_SECRET_XYZ',
    });
    const envGet = await apiJson('/api/admin/storage/drive', { token: adminToken });
    assert.equal(envGet.status, 200);
    assert.equal(envGet.data.folderId, 'env-folder-1');
    assert.equal(envGet.data.clientSecret, '***');
    assert.ok(!envGet.text.includes('ENV_SECRET_XYZ'));
    delete process.env.GOOGLE_DRIVE_CONFIG;

    // Persist standard Drive config via PUT -> secrets masked in BOTH PUT and GET
    const putStd = await apiJson('/api/admin/storage/drive', {
      method: 'PUT',
      token: adminToken,
      body: {
        enabled: true,
        mode: 'mock',
        folderId: 'std-folder-1',
        clientId: 'std-cid',
        clientSecret: 'RAW_STD_SECRET_999',
        refreshToken: 'RAW_STD_REFRESH_999',
      },
    });
    assert.equal(putStd.status, 200);
    assert.ok(!putStd.text.includes('RAW_STD_SECRET_999'));
    assert.ok(!putStd.text.includes('RAW_STD_REFRESH_999'));
    assert.equal(putStd.data.clientSecret, '***');
    assert.equal(putStd.data.refreshToken, '***');
    assert.equal(putStd.data.hasClientSecret, true);
    assert.equal(putStd.data.hasRefreshToken, true);

    const getStd = await apiJson('/api/admin/storage/drive', { token: adminToken });
    assert.equal(getStd.status, 200);
    assert.ok(!getStd.text.includes('RAW_STD_SECRET_999'));
    assert.equal(getStd.data.clientSecret, '***');

    // Sending '***' preserves prior secrets in DB
    const preservePut = await apiJson('/api/admin/storage/drive', {
      method: 'PUT',
      token: adminToken,
      body: {
        enabled: true,
        mode: 'mock',
        folderId: 'std-folder-2',
        clientId: 'std-cid',
        clientSecret: '***',
        refreshToken: '***',
      },
    });
    assert.equal(preservePut.status, 200);
    const rawStdDb = await getStandardDriveConfig();
    assert.equal(rawStdDb.folderId, 'std-folder-2');
    assert.equal(rawStdDb.clientSecret, 'RAW_STD_SECRET_999');
    assert.equal(rawStdDb.refreshToken, 'RAW_STD_REFRESH_999');

    // Sending '***' for a secret key with no prior value must NOT store literal '***'
    const noPrior = await setStandardDriveConfig({
      enabled: true,
      mode: 'mock',
      folderId: 'std-folder-3',
      accessToken: '***',
    });
    assert.equal(noPrior.accessToken, undefined);

    // PUT /api/admin/devices/:id validates drive_config is object or null
    const devCreate = await apiJson('/api/admin/devices', {
      method: 'POST',
      token: adminToken,
      body: { id: 'tv-drive-route', name: 'Drive Screen' },
    });
    assert.equal(devCreate.status, 201);

    const badDevDrive = await apiJson('/api/admin/devices/tv-drive-route', {
      method: 'PUT',
      token: adminToken,
      body: { drive_config: ['not-an-object'] },
    });
    assert.equal(badDevDrive.status, 400);

    // Invalid storageMode & screen mode without screen drive_config -> 400
    const badMode = await uploadMultipart('/api/admin/media/upload', {
      token: adminToken,
      filename: 'a.png',
      mimeType: 'image/png',
      buffer: Buffer.from('png'),
      fields: { storageMode: 'invalid-mode' },
    });
    assert.equal(badMode.status, 400);

    const missingScreenDrive = await uploadMultipart('/api/admin/media/upload', {
      token: adminToken,
      filename: 'a.png',
      mimeType: 'image/png',
      buffer: Buffer.from('png'),
      fields: { storageMode: 'screen', screenId: 'tv-drive-route' },
    });
    assert.equal(missingScreenDrive.status, 400);

    // With only standard enabled, storageMode=auto routes to standard (and cleans temp disk file)
    const uploadsBefore = fs.readdirSync(getUploadsDir()).length;
    const autoStd = await uploadMultipart('/api/admin/media/upload', {
      token: adminToken,
      filename: 'std-auto.png',
      mimeType: 'image/png',
      buffer: Buffer.from('png'),
      fields: { title: 'Auto Standard', screenId: 'tv-drive-route', storageMode: 'auto' },
    });
    assert.equal(autoStd.status, 201);
    assert.equal(autoStd.data.storage_account, 'standard');
    assert.equal(autoStd.data.storage_provider, 'google-drive-standard');
    assert.equal(autoStd.data.storageProvider, 'google-drive-standard');
    assert.equal(fs.readdirSync(getUploadsDir()).length, uploadsBefore);

    // Configure per-screen Drive -> auto routes to screen, explicit 'standard' overrides to standard
    const putScr = await apiJson('/api/admin/devices/tv-drive-route', {
      method: 'PUT',
      token: adminToken,
      body: {
        drive_config: {
          enabled: true,
          mode: 'mock',
          folderId: 'scr-folder-1',
          clientId: 'scr-cid',
          refreshToken: 'RAW_SCR_REFRESH_888',
        },
      },
    });
    assert.equal(putScr.status, 200);
    assert.ok(!putScr.text.includes('RAW_SCR_REFRESH_888'));

    const autoScr = await uploadMultipart('/api/admin/media/upload', {
      token: adminToken,
      filename: 'scr-auto.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4'),
      fields: { title: 'Screen PDF', screenId: 'tv-drive-route', storageMode: 'auto' },
    });
    assert.equal(autoScr.status, 201);
    assert.equal(autoScr.data.type, 'document');
    assert.equal(autoScr.data.storage_account, 'screen');
    assert.equal(autoScr.data.storage_provider, 'google-drive-screen');
    assert.equal(autoScr.data.screen_id, 'tv-drive-route');

    const forcedStd = await uploadMultipart('/api/admin/media/upload', {
      token: adminToken,
      filename: 'forced-std.mp4',
      mimeType: 'video/mp4',
      buffer: Buffer.from('mp4'),
      fields: { title: 'Forced Standard', screenId: 'tv-drive-route', storageMode: 'standard' },
    });
    assert.equal(forcedStd.status, 201);
    assert.equal(forcedStd.data.storage_account, 'standard');
    assert.equal(forcedStd.data.storage_provider, 'google-drive-standard');
  });

  it('6. Executes OAuth Drive token exchange + multipart/related upload and leaves zero orphans on 502/422 failure', async () => {
    let serverMode = 'ok';
    let seenTokenBody = '';
    let seenUploadAuth = '';
    let seenUploadContentType = '';
    let seenUploadBody = '';

    const mockOAuthServer = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const bodyStr = Buffer.concat(chunks).toString('utf8');
        if (req.url === '/token') {
          seenTokenBody = bodyStr;
          if (serverMode === 'token_500') {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'server_error' }));
            return;
          }
          if (serverMode === 'invalid_grant') {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Token expired' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ access_token: 'oauth-access-token-abc', expires_in: 3600 }));
          return;
        }
        if (req.url === '/upload') {
          seenUploadAuth = req.headers.authorization || '';
          seenUploadContentType = req.headers['content-type'] || '';
          seenUploadBody = bodyStr;
          if (serverMode === 'upload_500') {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'upload_failed' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'drive-file-98765',
              webContentLink: 'https://drive.google.com/uc?id=drive-file-98765&export=download',
            })
          );
          return;
        }
        res.writeHead(404).end();
      });
    });

    await new Promise((resolve) => mockOAuthServer.listen(0, '127.0.0.1', resolve));
    const addr = mockOAuthServer.address();
    const oauthBase = `http://127.0.0.1:${addr.port}`;

    try {
      await apiJson('/api/admin/storage/drive', {
        method: 'PUT',
        token: adminToken,
        body: {
          enabled: true,
          mode: 'oauth',
          folderId: 'oauth-folder-1',
          clientId: 'oauth-cid',
          clientSecret: 'oauth-csec',
          refreshToken: 'oauth-rtok',
          tokenUrl: `${oauthBase}/token`,
          uploadUrl: `${oauthBase}/upload`,
        },
      });

      const uploadsBefore = fs.readdirSync(getUploadsDir()).length;
      const mediaBefore = (await apiJson('/api/admin/media', { token: adminToken })).data.length;

      // Success path
      const okUpload = await uploadMultipart('/api/admin/media/upload', {
        token: adminToken,
        filename: 'oauth-banner.png',
        mimeType: 'image/png',
        buffer: Buffer.from('PNG_BINARY_PAYLOAD'),
        fields: { title: 'OAuth Banner', storageMode: 'standard' },
      });
      assert.equal(okUpload.status, 201);
      assert.equal(okUpload.data.drive_file_id, 'drive-file-98765');
      assert.equal(okUpload.data.url, 'https://drive.google.com/uc?id=drive-file-98765&export=download');
      assert.match(seenTokenBody, /grant_type=refresh_token/);
      assert.equal(seenUploadAuth, 'Bearer oauth-access-token-abc');
      assert.match(seenUploadContentType, /^multipart\/related; boundary=/);
      assert.ok(seenUploadBody.includes('"parents":["oauth-folder-1"]'));
      assert.ok(seenUploadBody.includes('PNG_BINARY_PAYLOAD'));
      assert.equal(fs.readdirSync(getUploadsDir()).length, uploadsBefore);

      // Token HTTP 500 -> 502 with zero orphan DB row or disk file
      serverMode = 'token_500';
      const tokenFail = await uploadMultipart('/api/admin/media/upload', {
        token: adminToken,
        filename: 'fail1.png',
        mimeType: 'image/png',
        buffer: Buffer.from('FAIL1'),
        fields: { title: 'Fail Token', storageMode: 'standard' },
      });
      assert.equal(tokenFail.status, 502);
      assert.ok(tokenFail.data.error);

      // Invalid grant -> 422
      serverMode = 'invalid_grant';
      const grantFail = await uploadMultipart('/api/admin/media/upload', {
        token: adminToken,
        filename: 'fail2.png',
        mimeType: 'image/png',
        buffer: Buffer.from('FAIL2'),
        fields: { title: 'Fail Grant', storageMode: 'standard' },
      });
      assert.equal(grantFail.status, 422);
      assert.ok(grantFail.data.error);

      // Upload HTTP 500 -> 502
      serverMode = 'upload_500';
      const uploadFail = await uploadMultipart('/api/admin/media/upload', {
        token: adminToken,
        filename: 'fail3.png',
        mimeType: 'image/png',
        buffer: Buffer.from('FAIL3'),
        fields: { title: 'Fail Upload', storageMode: 'standard' },
      });
      assert.equal(uploadFail.status, 502);
      assert.ok(uploadFail.data.error);

      assert.equal(fs.readdirSync(getUploadsDir()).length, uploadsBefore);
      assert.equal((await apiJson('/api/admin/media', { token: adminToken })).data.length, mediaBefore + 1);

      // Unit test createGoogleDriveAdapter with injectable fetchImpl (missing creds & network failure)
      const unitAdapter = createGoogleDriveAdapter({
        fetchImpl: async () => {
          throw new Error('ECONNREFUSED');
        },
      });
      await assert.rejects(
        () =>
          unitAdapter.uploadMedia({
            buffer: Buffer.from('x'),
            filename: 'x.png',
            mimeType: 'image/png',
            mediaId: 'm-unit-1',
            storageMode: 'standard',
            standardDriveConfig: { enabled: true, mode: 'oauth', clientId: 'c' },
          }),
        (err) => err instanceof DriveUploadError && err.status === 400
      );
      await assert.rejects(
        () =>
          unitAdapter.uploadMedia({
            buffer: Buffer.from('x'),
            filename: 'x.png',
            mimeType: 'image/png',
            mediaId: 'm-unit-2',
            storageMode: 'standard',
            standardDriveConfig: {
              enabled: true,
              mode: 'oauth',
              clientId: 'c',
              clientSecret: 's',
              refreshToken: 'r',
            },
          }),
        (err) => err instanceof DriveUploadError && err.status === 502
      );
    } finally {
      await new Promise((resolve) => mockOAuthServer.close(() => resolve()));
    }
  });

  it('7. Migrates M1-era media columns (PRAGMA table_info) and verifies Firestore parity', async () => {
    // 1) M1 -> M2 SQLite column migration
    const m1DbPath = path.join(m1MigrationDir, 'adtv.db');
    const sql = new DatabaseSync(m1DbPath);
    sql.exec(`
      CREATE TABLE media (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('image', 'video', 'document', 'web', 'youtube', 'tiktok', 'instagram')),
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
        last_seen INTEGER DEFAULT 0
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
    sql.close();

    closeDb();
    process.env.DATA_DIR = m1MigrationDir;
    await ensureDb();

    const inspectDb = new DatabaseSync(m1DbPath, { readOnly: true });
    const colNames = inspectDb.prepare('PRAGMA table_info(media)').all().map((c) => c.name);
    inspectDb.close();
    for (const requiredCol of ['embed_url', 'storage_account', 'storage_provider', 'drive_file_id', 'screen_id']) {
      assert.ok(colNames.includes(requiredCol), `Missing migrated media column: ${requiredCol}`);
    }

    const migratedMedia = await createMedia({
      id: 'm1-compat-yt',
      title: 'Compat YT',
      type: 'youtube',
      url: 'https://youtu.be/dQw4w9WgXcQ',
      filename: null,
      mime_type: null,
      size_bytes: 0,
      embed_url: 'https://www.youtube.com/embed/dQw4w9WgXcQ',
      storage_account: 'social-json',
      storage_provider: 'social-json',
      created_at: Date.now(),
    });
    assert.equal(migratedMedia.embed_url, 'https://www.youtube.com/embed/dQw4w9WgXcQ');

    closeDb();
    process.env.DATA_DIR = mainDataDir;
    await ensureDb();

    // 2) Firestore parity probe in isolated child process
    const firestoreProbeScript = `
      import module from 'node:module';
      import assert from 'node:assert/strict';

      const store = {
        media: new Map(),
        playlists: new Map(),
        devices: new Map(),
        apk_releases: new Map(),
        settings: new Map(),
      };
      function makeDocRef(col, id) {
        return {
          id,
          async get() {
            await Promise.resolve();
            const d = store[col]?.get(id);
            return { exists: Boolean(d), id, data: () => (d ? structuredClone(d) : undefined) };
          },
          async set(data) {
            await Promise.resolve();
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
          where: () => ({ limit: () => ({ async get() { return { empty: true, docs: [] }; } }) }),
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
      globalThis.__MOCK_FS_M2__ = {
        collection: (name) => makeCol(name),
        async runTransaction(fn) {
          return fn({
            get: (ref) => ref.get(),
            set: (ref, data) => ref.set(data),
            update: (ref, patch) => ref.update(patch),
          });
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
            return { format: 'module', shortCircuit: true, source: 'export const getFirestore = () => globalThis.__MOCK_FS_M2__;' };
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

      // Settings & Standard Drive Config in Firestore
      await db.setStandardDriveConfig({
        enabled: true,
        mode: 'mock',
        folderId: 'fs-folder',
        clientSecret: 'FS_SECRET_1',
      });
      const preserved = await db.setStandardDriveConfig({
        enabled: true,
        mode: 'mock',
        folderId: 'fs-folder-2',
        clientSecret: '***',
      });
      assert.equal(preserved.clientSecret, 'FS_SECRET_1');
      assert.equal((await db.getStandardDriveConfig()).folderId, 'fs-folder-2');

      // M2 media + hydratePlaylist in Firestore
      const created = await db.createMedia({
        id: 'fs-yt-1',
        title: 'FS YouTube',
        type: 'youtube',
        url: 'https://youtu.be/dQw4w9WgXcQ',
        embed_url: 'https://www.youtube.com/embed/dQw4w9WgXcQ',
        storage_account: 'social-json',
        storage_provider: 'social-json',
        created_at: Date.now(),
      });
      assert.equal(created.embedUrl, 'https://www.youtube.com/embed/dQw4w9WgXcQ');
      assert.equal(created.storageProvider, 'social-json');

      const pl = await db.createPlaylist({
        id: 'fs-pl-1',
        name: 'FS Playlist',
        layout: 'fullscreen',
        ticker_text: '',
        ticker_speed: 35,
        bg_color: '#000',
        accent_color: '#fff',
        show_clock: 1,
        show_branding: 1,
        branding_title: 'AdTV',
        sidebar_title: '',
        sidebar_body: '',
        revision: 'rev1',
        updated_at: Date.now(),
      });
      assert.equal(pl.id, 'fs-pl-1');
      const hydrated = await db.replacePlaylistItems('fs-pl-1', [{ media_id: 'fs-yt-1', duration_sec: 12 }]);
      assert.equal(hydrated.items.length, 1);
      assert.equal(hydrated.items[0].url, 'https://www.youtube.com/embed/dQw4w9WgXcQ');
      assert.equal(hydrated.items[0].original_url, 'https://youtu.be/dQw4w9WgXcQ');
      assert.equal(hydrated.items[0].storageProvider, 'social-json');
      console.log('FIRESTORE_M2_PARITY_OK');
    `;

    const childRes = await execFileAsync(process.execPath, ['--input-type=module', '-e', firestoreProbeScript], {
      cwd: path.resolve('.'),
    });
    assert.ok(childRes.stdout.includes('FIRESTORE_M2_PARITY_OK'), childRes.stdout);
  });

  it('8. Serializes concurrent GET /api/admin/media backfill and prevents DELETE + GET social-link resurrection', async () => {
    // 1) 10 concurrent GET /api/admin/media requests with an un-synced entry in SOCIAL_LINKS_FILE
    await addSocialLink({
      id: 'media-race-backfill-1',
      title: 'Concurrent Backfill YT',
      type: 'youtube',
      url: 'https://youtu.be/raceBackfill1',
    });
    assert.equal(await getMedia('media-race-backfill-1'), null);

    const concurrentGets = await Promise.all(
      Array.from({ length: 10 }, () => apiJson('/api/admin/media', { token: adminToken }))
    );
    for (const res of concurrentGets) {
      assert.equal(res.status, 200, `Expected 200 on concurrent GET, got ${res.status}: ${res.text}`);
      const matches = res.data.filter((m) => m.id === 'media-race-backfill-1');
      assert.equal(matches.length, 1);
    }

    // 2) Concurrent DELETE /api/admin/media/:id + GET /api/admin/media across 10 trials must never resurrect
    for (let i = 0; i < 10; i++) {
      const created = await apiJson('/api/admin/media/url', {
        method: 'POST',
        token: adminToken,
        body: {
          title: `Race Delete YT ${i}`,
          url: `https://www.youtube.com/watch?v=raceDel${String(i).padStart(4, '0')}`,
          type: 'youtube',
        },
      });
      assert.equal(created.status, 201);
      const targetId = created.data.id;

      const [delRes, get1, get2, get3] = await Promise.all([
        apiJson(`/api/admin/media/${targetId}`, { method: 'DELETE', token: adminToken }),
        apiJson('/api/admin/media', { token: adminToken }),
        apiJson('/api/admin/media', { token: adminToken }),
        apiJson('/api/admin/media', { token: adminToken }),
      ]);

      assert.equal(delRes.status, 200);
      assert.equal(get1.status, 200);
      assert.equal(get2.status, 200);
      assert.equal(get3.status, 200);

      // After both settle, item MUST be absent from BOTH DB and social-links.json
      const afterMedia = await apiJson('/api/admin/media', { token: adminToken });
      assert.equal(afterMedia.status, 200);
      assert.equal(afterMedia.data.some((m) => m.id === targetId), false, `Trial ${i}: resurrected in DB`);

      const afterSocial = await readSocialLinks();
      assert.equal(
        afterSocial.links.some((l) => l.id === targetId),
        false,
        `Trial ${i}: still present in social-links.json`
      );
      assert.equal(await getMedia(targetId), null, `Trial ${i}: DB row still exists`);
    }
  });

  it('9. Rejects OAuth HTTP 200 HTML/missing-id upload responses (502, zero orphans) and sanitizes CR/LF in MIME/filename', async () => {
    let uploadResponseMode = 'html_200';
    const mockOAuthBadUploadServer = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        if (req.url === '/token') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ access_token: 'oauth-token-valid', expires_in: 3600 }));
          return;
        }
        if (req.url === '/upload') {
          if (uploadResponseMode === 'html_200') {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end('<html><body>502 Bad Gateway disguised as 200</body></html>');
            return;
          }
          if (uploadResponseMode === 'missing_id_200') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ name: 'missing-id.png' }));
            return;
          }
          if (uploadResponseMode === 'empty_id_200') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ id: '   ' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 'drive-ok-1' }));
          return;
        }
        res.writeHead(404).end();
      });
    });

    await new Promise((resolve) => mockOAuthBadUploadServer.listen(0, '127.0.0.1', resolve));
    const addr = mockOAuthBadUploadServer.address();
    const oauthBase = `http://127.0.0.1:${addr.port}`;

    try {
      const cfgRes = await apiJson('/api/admin/storage/drive', {
        method: 'PUT',
        token: adminToken,
        body: {
          enabled: true,
          mode: 'oauth',
          folderId: 'oauth-folder-bad-res',
          clientId: 'oauth-cid',
          clientSecret: 'oauth-csec',
          refreshToken: 'oauth-rtok',
          tokenUrl: `${oauthBase}/token`,
          uploadUrl: `${oauthBase}/upload`,
        },
      });
      assert.equal(cfgRes.status, 200);

      const uploadsBefore = fs.readdirSync(getUploadsDir()).length;
      const mediaBefore = (await apiJson('/api/admin/media', { token: adminToken })).data.length;

      for (const mode of ['html_200', 'missing_id_200', 'empty_id_200']) {
        uploadResponseMode = mode;
        const res = await uploadMultipart('/api/admin/media/upload', {
          token: adminToken,
          filename: `${mode}.png`,
          mimeType: 'image/png',
          buffer: Buffer.from('PNG_BYTES'),
          fields: { title: `Should Fail ${mode}`, storageMode: 'standard' },
        });
        assert.equal(res.status, 502, `Expected 502 for ${mode}, got ${res.status}: ${res.text}`);
        assert.ok(res.data.error);
      }

      assert.equal(fs.readdirSync(getUploadsDir()).length, uploadsBefore);
      assert.equal((await apiJson('/api/admin/media', { token: adminToken })).data.length, mediaBefore);

      // MIME / filename CR/LF sanitization
      assert.throws(
        () => detectUploadedMediaType('image/png\r\nX-Injected: evil', 'safe.png'),
        (err) => err instanceof DriveUploadError && err.status === 400
      );
      const cleanFromDirtyName = detectUploadedMediaType('application/octet-stream', 'promo\r\n.png');
      assert.equal(cleanFromDirtyName.type, 'image');
      assert.equal(cleanFromDirtyName.mimeType, 'image/png');

      let capturedMultipartBody = '';
      const crlfAdapter = createGoogleDriveAdapter({
        fetchImpl: async (_url, opts) => {
          capturedMultipartBody = Buffer.isBuffer(opts.body) ? opts.body.toString('utf8') : String(opts.body);
          return new Response(JSON.stringify({ id: 'drive-sanitized-1' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        },
      });

      const sanitizedResult = await crlfAdapter.uploadMedia({
        buffer: Buffer.from('ABC'),
        filename: 'bad\r\nname.png',
        mimeType: 'image/png\r\nX-Evil: 1',
        mediaId: 'm-crlf-1',
        storageMode: 'standard',
        standardDriveConfig: {
          enabled: true,
          mode: 'oauth',
          accessToken: 'tok-123',
        },
      });
      assert.equal(sanitizedResult.driveFileId, 'drive-sanitized-1');
      assert.equal(capturedMultipartBody.includes('X-Evil:'), false);
      assert.equal(capturedMultipartBody.includes('Content-Type: image/png\r\n\r\n'), true);
      assert.equal(capturedMultipartBody.includes('"name":"bad name.png"'), true);
    } finally {
      await new Promise((resolve) => mockOAuthBadUploadServer.close(() => resolve()));
    }
  });

  it('10. Sanitizes disk/Blob upload extensions & fallback titles, maps malformed multipart to 400 without path leakage, and normalizes Windows lock keys', async () => {
    const resetDrive = await apiJson('/api/admin/storage/drive', {
      method: 'PUT',
      token: adminToken,
      body: { enabled: false, mode: 'mock' },
    });
    assert.equal(resetDrive.status, 200);

    const buildRawMultipart = (dispositionSuffix, { contentType = 'image/png', payload = 'PNG_BYTES', close = true } = {}) => {
      const boundary = `----AdTvTestBoundary${Date.now()}${Math.random().toString(16).slice(2, 8)}`;
      const parts = [
        `--${boundary}\r\n`,
        `Content-Disposition: form-data; name="file"; ${dispositionSuffix}\r\n`,
        `Content-Type: ${contentType}\r\n\r\n`,
        payload,
      ];
      if (close) {
        parts.push(`\r\n--${boundary}--\r\n`);
      }
      return {
        contentType: `multipart/form-data; boundary=${boundary}`,
        body: Buffer.from(parts.join(''), 'utf8'),
      };
    };

    // 1) filename*=UTF-8''evil.png%00 with image/png -> 201, sanitized title & valid disk file, no DATA_DIR leak
    {
      const mp = buildRawMultipart("filename*=UTF-8''evil.png%00");
      const res = await apiJson('/api/admin/media/upload', {
        method: 'POST',
        token: adminToken,
        headers: { 'Content-Type': mp.contentType },
        rawBody: mp.body,
      });
      assert.equal(res.status, 201, `Expected 201 for %00 filename*, got ${res.status}: ${res.text}`);
      assert.equal(/[\r\n\0]/.test(res.data.title), false);
      assert.equal(res.data.title, 'evil.png');
      assert.equal(res.text.includes(mainDataDir), false);
      assert.ok(res.data.url.startsWith('/uploads/') && res.data.url.endsWith('.png'));
    }

    // 2) filename="evil.png%0d%0a" with image/png -> 201, sanitized title & valid disk file
    {
      const mp = buildRawMultipart('filename="evil.png%0d%0a"');
      const res = await apiJson('/api/admin/media/upload', {
        method: 'POST',
        token: adminToken,
        headers: { 'Content-Type': mp.contentType },
        rawBody: mp.body,
      });
      assert.equal(res.status, 201, `Expected 201 for %0d%0a filename, got ${res.status}: ${res.text}`);
      assert.equal(/[\r\n\0]/.test(res.data.title), false);
      assert.equal(res.data.title, 'evil.png');
      assert.equal(res.text.includes(mainDataDir), false);
      assert.ok(res.data.url.startsWith('/uploads/') && res.data.url.endsWith('.png'));
    }

    // 3) filename*=UTF-8''evil%0D%0A.png -> 201, title strips CR/LF
    {
      const mp = buildRawMultipart("filename*=UTF-8''evil%0D%0A.png");
      const res = await apiJson('/api/admin/media/upload', {
        method: 'POST',
        token: adminToken,
        headers: { 'Content-Type': mp.contentType },
        rawBody: mp.body,
      });
      assert.equal(res.status, 201, `Expected 201 for embedded CR/LF filename*, got ${res.status}: ${res.text}`);
      assert.equal(/[\r\n\0]/.test(res.data.title), false);
      assert.equal(res.data.title, 'evil .png');
    }

    // 4) Control-char-only originalname falls back to generated media id
    {
      const mp = buildRawMultipart("filename*=UTF-8''%0D%0A%00");
      const res = await apiJson('/api/admin/media/upload', {
        method: 'POST',
        token: adminToken,
        headers: { 'Content-Type': mp.contentType },
        rawBody: mp.body,
      });
      assert.equal(res.status, 201, `Expected 201 for control-char-only filename*, got ${res.status}: ${res.text}`);
      assert.equal(res.data.title, res.data.id);
      assert.equal(/[\r\n\0]/.test(res.data.title), false);
    }

    const uploadsBeforeFailures = fs.readdirSync(getUploadsDir()).length;

    // 5) filename="evil.p<n>g" with application/octet-stream -> 400 (never 500), no DATA_DIR leak, zero orphan temp files
    {
      const mp = buildRawMultipart('filename="evil.p<n>g"', { contentType: 'application/octet-stream' });
      const res = await apiJson('/api/admin/media/upload', {
        method: 'POST',
        token: adminToken,
        headers: { 'Content-Type': mp.contentType },
        rawBody: mp.body,
      });
      assert.equal(res.status, 400, `Expected 400 for evil.p<n>g, got ${res.status}: ${res.text}`);
      assert.equal(res.text.includes(mainDataDir), false);
      assert.ok(res.data?.error);
      assert.equal(fs.readdirSync(getUploadsDir()).length, uploadsBeforeFailures);
    }

    // 6) Malformed part header (raw unescaped newline inside header) -> 400, no DATA_DIR leak, zero orphan temp files
    {
      const mp = buildRawMultipart('filename="evil\n.png"');
      const res = await apiJson('/api/admin/media/upload', {
        method: 'POST',
        token: adminToken,
        headers: { 'Content-Type': mp.contentType },
        rawBody: mp.body,
      });
      assert.equal(res.status, 400, `Expected 400 for malformed part header, got ${res.status}: ${res.text}`);
      assert.equal(res.text.includes(mainDataDir), false);
      assert.ok(res.data?.error);
      assert.equal(fs.readdirSync(getUploadsDir()).length, uploadsBeforeFailures);
    }

    // 7) Truncated multipart body (missing closing boundary) -> 400, no DATA_DIR leak, zero orphan temp files
    {
      const mp = buildRawMultipart('filename="truncated.png"', { close: false });
      const res = await apiJson('/api/admin/media/upload', {
        method: 'POST',
        token: adminToken,
        headers: { 'Content-Type': mp.contentType },
        rawBody: mp.body,
      });
      assert.equal(res.status, 400, `Expected 400 for truncated multipart body, got ${res.status}: ${res.text}`);
      assert.equal(res.text.includes(mainDataDir), false);
      assert.ok(res.data?.error);
      assert.equal(fs.readdirSync(getUploadsDir()).length, uploadsBeforeFailures);
    }

    // 8) Missing multipart boundary -> 400, no DATA_DIR leak
    {
      const res = await apiJson('/api/admin/media/upload', {
        method: 'POST',
        token: adminToken,
        headers: { 'Content-Type': 'multipart/form-data' },
        rawBody: Buffer.from('not-a-valid-multipart-payload', 'utf8'),
      });
      assert.equal(res.status, 400, `Expected 400 for missing boundary, got ${res.status}: ${res.text}`);
      assert.equal(res.text.includes(mainDataDir), false);
      assert.ok(res.data?.error);
    }

    // 9) Windows lock-key casing normalization (nested lock with differing path case must not deadlock on win32)
    if (process.platform === 'win32') {
      const upperPath = path.join(tmpRoot, 'CASING-SOCIAL.json').toUpperCase();
      const lowerPath = upperPath.toLowerCase();
      const lockedValue = await Promise.race([
        withSocialSyncLock(
          async () =>
            withSocialSyncLock(async () => 'reentrant-case-ok', {
              filePath: lowerPath,
            }),
          { filePath: upperPath }
        ),
        new Promise((_, reject) => setTimeout(() => reject(new Error('lock_casing_deadlock')), 1500)),
      ]);
      assert.equal(lockedValue, 'reentrant-case-ok');
    }
  });

  it('11. Tier 5 hardening: sets sandboxed/nosniff/attachment headers for /uploads/*.svg and cleans up local files on DB failure', async () => {
    // 1) SVG upload returns 201 and /uploads/*.svg serves hardened headers
    const svgUp = await uploadMultipart('/api/admin/media/upload', {
      token: adminToken,
      filename: 'xss-test.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      fields: { title: 'SVG Hardening Test' },
    });
    assert.equal(svgUp.status, 201);
    assert.ok(svgUp.data.url.startsWith('/uploads/') && svgUp.data.url.endsWith('.svg'));

    const svgRes = await fetch(`${baseUrl}${svgUp.data.url}`);
    assert.equal(svgRes.status, 200);
    assert.equal(svgRes.headers.get('x-content-type-options'), 'nosniff');
    assert.match(svgRes.headers.get('content-security-policy') || '', /sandbox/i);
    assert.match(svgRes.headers.get('content-disposition') || '', /attachment/i);

    // 2) Forced createMedia failure after local file save cleans up disk file in uploads/
    const dbFailDir = path.join(tmpRoot, 'db-fail-cleanup');
    fs.mkdirSync(dbFailDir, { recursive: true });
    const cleanupScript = `
      import fs from 'node:fs';
      import path from 'node:path';
      import assert from 'node:assert/strict';
      import { DatabaseSync } from 'node:sqlite';

      process.env.DATA_DIR = ${JSON.stringify(dbFailDir)};
      process.env.ADTV_NO_LISTEN = '1';
      process.env.ALERT_MAIL_TRANSPORT = 'memory';

      const dbMod = await import('./server/db.mjs');
      const srvMod = await import('./server/index.mjs');
      await dbMod.ensureDb();

      // Inject a BEFORE INSERT trigger on media to simulate a DB failure after multer writes to disk
      const sql = new DatabaseSync(path.join(${JSON.stringify(dbFailDir)}, 'adtv.db'));
      sql.exec(\`
        CREATE TRIGGER fail_media_insert BEFORE INSERT ON media
        WHEN NEW.title = '__FORCE_DB_FAILURE__'
        BEGIN
          SELECT RAISE(ABORT, 'simulated DB failure');
        END;
      \`);
      sql.close();

      const srv = srvMod.startServer({ port: 0, host: '127.0.0.1', enableMonitor: false });
      await new Promise((r) => (srv.listening ? r() : srv.once('listening', r)));
      const url = 'http://127.0.0.1:' + srv.address().port;

      try {
        const login = await fetch(url + '/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'admin', password: process.env.ADMIN_PASSWORD || 'admin123' }),
        });
        const { token } = await login.json();

        const uploadsBefore = fs.readdirSync(dbMod.getUploadsDir());
        const form = new FormData();
        form.append('title', '__FORCE_DB_FAILURE__');
        form.append('file', new Blob([Buffer.from('PNG_BYTES')], { type: 'image/png' }), 'leak-check.png');
        const upRes = await fetch(url + '/api/admin/media/upload', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token },
          body: form,
        });
        assert.equal(upRes.status, 500);
        const uploadsAfter = fs.readdirSync(dbMod.getUploadsDir());
        assert.deepEqual(uploadsAfter, uploadsBefore);
      } finally {
        await srvMod.stopServer();
        dbMod.closeDb();
      }
    `;
    const webPanelRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
    const cleanupRes = await execFileAsync(process.execPath, ['--input-type=module', '-e', cleanupScript], {
      cwd: webPanelRoot,
      env: { ...process.env, ADTV_NO_LISTEN: '1' },
    });
    assert.ok(cleanupRes.stdout.includes('AdTV WebPanel server running'));
  });

  it('12. Tier 5 N1 regression: rejects disguised active-web uploads (.xhtml/.xml/.shtml) with 400 + disk cleanup and enforces non-inline CSP/disposition fallback on /uploads', async () => {
    const uploadsBefore = fs.readdirSync(getUploadsDir());
    const mediaBefore = (await apiJson('/api/admin/media', { token: adminToken })).data.length;

    const disguisedCases = [
      { filename: 'xss.xhtml', mimeType: 'image/png', body: '<html xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></html>' },
      { filename: 'xss.xht', mimeType: 'image/jpeg', body: '<html xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></html>' },
      { filename: 'xss.xml', mimeType: 'image/png', body: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>' },
      { filename: 'xss.xsl', mimeType: 'image/png', body: '<xsl:stylesheet/>' },
      { filename: 'xss.xslt', mimeType: 'image/png', body: '<xsl:stylesheet/>' },
      { filename: 'xss.shtml', mimeType: 'image/png', body: '<!--#exec cmd="id"--><script>alert(1)</script>' },
      { filename: 'xss.shtm', mimeType: 'image/png', body: '<script>alert(1)</script>' },
      { filename: 'xss.mhtml', mimeType: 'image/png', body: 'From: a' },
      { filename: 'xss.mht', mimeType: 'image/png', body: 'From: a' },
      { filename: 'xss.html', mimeType: 'image/png', body: '<script>alert(1)</script>' },
      { filename: 'xss.xhtml', mimeType: 'video/mp4', body: '<script>alert(1)</script>' },
      { filename: 'xss.xhtml', mimeType: 'application/pdf', body: '<script>alert(1)</script>' },
      { filename: 'mismatch.png', mimeType: 'application/pdf', body: '%PDF-1.4' },
      { filename: 'mismatch.svg', mimeType: 'video/mp4', body: '<svg/>' },
    ];

    for (const tc of disguisedCases) {
      const res = await uploadMultipart('/api/admin/media/upload', {
        token: adminToken,
        filename: tc.filename,
        mimeType: tc.mimeType,
        buffer: Buffer.from(tc.body),
        fields: { title: `Disguised ${tc.filename}` },
      });
      assert.equal(res.status, 400, `Expected 400 for ${tc.filename} (${tc.mimeType}), got ${res.status}: ${res.text}`);
      assert.ok(res.data?.error);
    }

    // Zero orphan files written to disk and zero media rows inserted
    assert.deepEqual(fs.readdirSync(getUploadsDir()), uploadsBefore);
    assert.equal((await apiJson('/api/admin/media', { token: adminToken })).data.length, mediaBefore);

    // Direct unit checks on detectUploadedMediaType
    assert.throws(
      () => detectUploadedMediaType('image/png', 'xss.xhtml'),
      (err) => err instanceof DriveUploadError && err.status === 400 && err.code === 'UNSUPPORTED_MEDIA_TYPE'
    );
    assert.throws(
      () => detectUploadedMediaType('image/xhtml+xml', 'noext'),
      (err) => err instanceof DriveUploadError && err.status === 400 && err.code === 'UNSUPPORTED_MEDIA_TYPE'
    );
    const noExtPng = detectUploadedMediaType('image/png', 'noext');
    assert.equal(noExtPng.type, 'image');
    assert.equal(noExtPng.mimeType, 'image/png');

    // Non-inline extension (.ico) serves CSP sandbox + attachment; safe raster (.png) serves inline without attachment
    const icoUp = await uploadMultipart('/api/admin/media/upload', {
      token: adminToken,
      filename: 'favicon.ico',
      mimeType: 'image/x-icon',
      buffer: Buffer.from([0, 0, 1, 0]),
      fields: { title: 'Favicon ICO' },
    });
    assert.equal(icoUp.status, 201);
    const icoRes = await fetch(`${baseUrl}${icoUp.data.url}`);
    assert.equal(icoRes.status, 200);
    assert.equal(icoRes.headers.get('x-content-type-options'), 'nosniff');
    assert.match(icoRes.headers.get('content-security-policy') || '', /sandbox/i);
    assert.match(icoRes.headers.get('content-disposition') || '', /attachment/i);

    const pngUp = await uploadMultipart('/api/admin/media/upload', {
      token: adminToken,
      filename: 'safe-inline.png',
      mimeType: 'image/png',
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      fields: { title: 'Safe Inline PNG' },
    });
    assert.equal(pngUp.status, 201);
    const pngRes = await fetch(`${baseUrl}${pngUp.data.url}`);
    assert.equal(pngRes.status, 200);
    assert.equal(pngRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(pngRes.headers.get('content-disposition'), null);
  });
});
