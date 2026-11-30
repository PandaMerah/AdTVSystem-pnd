import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  MINIMAL_MP4_BUFFER,
  MINIMAL_PDF_BUFFER,
  MINIMAL_PNG_BUFFER,
  createApiClient,
  createSmtpLoopbackSink,
  fileExists,
  getArtifactPaths,
  getDashboardStats,
  getDevicesList,
  getSentAlertCount,
  isDeviceOnline,
  isDeviceRegistered,
  normalizeServerUrl,
  pickField,
  readAllTextInDir,
  readJsonFile,
  registerScreenViaPlayer,
  startTarget,
} from '../lib/harness.mjs';

describe('Tier 1 — Happy-Path Feature Coverage (F1–F13, 65 tests)', () => {
  let target;
  let client;

  before(async () => {
    target = await startTarget();
    client = createApiClient(target.baseUrl, target);
    const loginRes = await client.login(target.adminUsername, target.adminPassword);
    assert.equal(loginRes.status, 200, 'Admin login must succeed');
    assert.ok(loginRes.token, 'Admin login must return Bearer token');
  });

  after(async () => {
    await target?.stop();
  });

  // ==================== F1: Dashboard Screen Metrics (R1) ====================
  describe('F1 — Dashboard Screen Metrics', () => {
    test('[T1-F1-01] Dashboard metrics endpoint returns required count fields & invariants', async () => {
      const dash = await client.json('/api/admin/dashboard');
      assert.equal(dash.status, 200, 'GET /api/admin/dashboard must return HTTP 200');
      const { res, stats } = await getDashboardStats(client);
      assert.equal(res.status, 200);
      assert.ok(stats && typeof stats === 'object', 'Dashboard stats must be returned by server');
      for (const k of ['total', 'online', 'offline', 'registered', 'unregistered']) {
        assert.equal(typeof stats[k], 'number', `stats.${k} must be a number`);
        assert.ok(Number.isInteger(stats[k]) && stats[k] >= 0, `stats.${k} must be non-negative int`);
      }
      assert.equal(stats.online + stats.offline, stats.total);
      assert.equal(stats.registered + stats.unregistered, stats.total);
    });

    test('[T1-F1-02] Unpaired player session increments unregistered & total counts', async () => {
      const { stats: s0 } = await getDashboardStats(client);
      const pRes = await client.json('/api/player/e2e-t1-f1-unpaired-01', { withAuth: false });
      assert.equal(pRes.status, 200);
      const { stats: s1 } = await getDashboardStats(client);
      assert.equal(s1.total, s0.total + 1);
      assert.equal(s1.unregistered, s0.unregistered + 1);
      assert.equal(s1.registered, s0.registered);
    });

    test('[T1-F1-03] Active heartbeat increments online and decrements offline counts', async () => {
      const devId = 'e2e-t1-f1-online-01';
      const created = await client.json('/api/admin/devices', {
        method: 'POST',
        body: { id: devId, name: 'F1 Online Screen' },
      });
      assert.ok([200, 201].includes(created.status));
      const { stats: s0 } = await getDashboardStats(client);
      const hb = await client.json(`/api/devices/${devId}/heartbeat`, {
        method: 'POST',
        withAuth: false,
        body: { versionCode: 1, versionName: '1.0.0' },
      });
      assert.equal(hb.status, 200);
      const { stats: s1 } = await getDashboardStats(client);
      assert.equal(s1.online, s0.online + 1);
      assert.equal(s1.offline, s0.offline - 1);
      const { devices } = await getDevicesList(client);
      const found = devices.find((d) => d.id === devId);
      assert.ok(found, 'Device should be listed');
      assert.equal(isDeviceOnline(found), true);
    });

    test('[T1-F1-04] Registering an unpaired screen updates registered vs unregistered counts', async () => {
      const devId = 'e2e-t1-f1-pair-01';
      const pRes = await client.json(`/api/player/${devId}`, { withAuth: false });
      assert.equal(pRes.status, 200);
      const code = pRes.data.registrationCode || pRes.data.device?.registration_code;
      const { stats: s0 } = await getDashboardStats(client);
      const reg = await client.json('/api/admin/devices/register', {
        method: 'POST',
        body: { registrationCode: code, name: 'F1 Paired TV' },
      });
      assert.ok([200, 201].includes(reg.status));
      const { stats: s1 } = await getDashboardStats(client);
      assert.equal(s1.total, s0.total);
      assert.equal(s1.registered, s0.registered + 1);
      assert.equal(s1.unregistered, s0.unregistered - 1);
    });

    test('[T1-F1-05] Deleting a screen decrements total and its status bucket', async () => {
      const devId = 'e2e-t1-f1-del-01';
      await registerScreenViaPlayer(client, devId, { name: 'F1 Delete TV' });
      const { stats: s0 } = await getDashboardStats(client);
      const delRes = await client.json(`/api/admin/devices/${devId}`, { method: 'DELETE' });
      assert.equal(delRes.status, 200);
      const { stats: s1 } = await getDashboardStats(client);
      assert.equal(s1.total, s0.total - 1);
      assert.equal(s1.registered, s0.registered - 1);
    });
  });

  // ==================== F2: Expanded Media Types (R2) ====================
  describe('F2 — Expanded Media Types', () => {
    test('[T1-F2-01] Upload image file creates image media asset', async () => {
      const up = await client.uploadMultipart('/api/admin/media/upload', {
        filename: 'promo.png',
        mimeType: 'image/png',
        buffer: MINIMAL_PNG_BUFFER,
        fields: { title: 'Promo PNG' },
      });
      assert.equal(up.status, 201);
      assert.equal(up.data.type, 'image');
      assert.equal(up.data.title, 'Promo PNG');
      assert.ok(up.data.id && up.data.url);
      if (String(up.data.url).startsWith('/uploads/')) {
        const fetched = await fetch(`${client.baseUrl}${up.data.url}`);
        assert.equal(fetched.status, 200);
      }
    });

    test('[T1-F2-02] Upload video file creates video media asset', async () => {
      const up = await client.uploadMultipart('/api/admin/media/upload', {
        filename: 'spot.mp4',
        mimeType: 'video/mp4',
        buffer: MINIMAL_MP4_BUFFER,
        fields: { title: 'Promo MP4' },
      });
      assert.equal(up.status, 201);
      assert.equal(up.data.type, 'video');
      assert.match(String(up.data.mime_type || ''), /video\/mp4/i);
      const list = await client.json('/api/admin/media');
      assert.equal(list.status, 200);
      assert.ok(list.data.some((m) => m.id === up.data.id));
    });

    test('[T1-F2-03] Upload PDF document creates document media asset', async () => {
      const up = await client.uploadMultipart('/api/admin/media/upload', {
        filename: 'menu.pdf',
        mimeType: 'application/pdf',
        buffer: MINIMAL_PDF_BUFFER,
        fields: { title: 'Lunch Menu PDF' },
      });
      assert.equal(up.status, 201);
      assert.equal(up.data.type, 'document');
      assert.equal(up.data.mime_type, 'application/pdf');
      assert.ok(up.data.url);
      assert.ok(Number(up.data.size_bytes) > 0);
    });

    test('[T1-F2-04] Add live web page URL creates web media asset', async () => {
      const res = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'Weather Board', url: 'https://example.com/weather', type: 'web' },
      });
      assert.equal(res.status, 201);
      assert.equal(res.data.type, 'web');
      assert.equal(res.data.url, 'https://example.com/weather');
      const list = await client.json('/api/admin/media');
      assert.ok(list.data.some((m) => m.id === res.data.id));
    });

    test('[T1-F2-05] Add YouTube, TikTok, and Instagram video links creates respective media assets', async () => {
      const yt = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'YT Clip', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', type: 'youtube' },
      });
      const tt = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'TT Clip', url: 'https://www.tiktok.com/@adtv/video/7123456789012345678', type: 'tiktok' },
      });
      const ig = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'IG Reel', url: 'https://www.instagram.com/reel/CxYz123AbCd/', type: 'instagram' },
      });
      assert.equal(yt.status, 201);
      assert.equal(yt.data.type, 'youtube');
      assert.equal(tt.status, 201);
      assert.equal(tt.data.type, 'tiktok');
      assert.equal(ig.status, 201);
      assert.equal(ig.data.type, 'instagram');
      const list = await client.json('/api/admin/media');
      const ids = new Set(list.data.map((m) => m.id));
      assert.ok(ids.has(yt.data.id) && ids.has(tt.data.id) && ids.has(ig.data.id));
    });
  });

  // ==================== F3: Google Drive Storage Routing (R2) ====================
  describe('F3 — Google Drive Storage Routing', () => {
    test('[T1-F3-01] Configure and retrieve standard Google Drive account settings', async () => {
      const putRes = await client.json('/api/admin/storage/drive', {
        method: 'PUT',
        body: {
          enabled: true,
          mode: 'mock',
          folderId: 'std-folder-1',
          clientId: 'std-cid',
          clientSecret: 'super-secret-value-123',
          refreshToken: 'std-refresh-secret-123',
        },
      });
      assert.equal(putRes.status, 200);
      const getRes = await client.json('/api/admin/storage/drive');
      assert.equal(getRes.status, 200);
      assert.equal(getRes.data.enabled, true);
      assert.equal(getRes.data.folderId, 'std-folder-1');
      assert.notEqual(getRes.data.clientSecret, 'super-secret-value-123');
      assert.notEqual(getRes.data.refreshToken, 'std-refresh-secret-123');
    });

    test('[T1-F3-02] Configure per-screen Google Drive settings on a device', async () => {
      const devId = 'e2e-t1-f3-scr-1';
      await registerScreenViaPlayer(client, devId, { name: 'Drive Screen 1' });
      const putRes = await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: {
          drive_config: {
            enabled: true,
            mode: 'mock',
            folderId: 'scr1-folder',
            clientId: 'scr1-cid',
            refreshToken: 'scr1-refresh-secret',
          },
        },
      });
      assert.equal(putRes.status, 200);
      const { devices } = await getDevicesList(client);
      const found = devices.find((d) => d.id === devId);
      assert.ok(found?.drive_config);
      assert.equal(found.drive_config.enabled, true);
      assert.equal(found.drive_config.folderId, 'scr1-folder');
      assert.notEqual(found.drive_config.refreshToken, 'scr1-refresh-secret');
    });

    test('[T1-F3-03] Upload routes to per-screen Google Drive when screenId has drive_config', async () => {
      const devId = 'e2e-t1-f3-scr-route';
      await registerScreenViaPlayer(client, devId, { name: 'Drive Route Screen' });
      await client.json('/api/admin/storage/drive', {
        method: 'PUT',
        body: { enabled: true, mode: 'mock', folderId: 'std-folder', clientId: 'std-cid', refreshToken: 'std-ref' },
      });
      await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: {
          drive_config: { enabled: true, mode: 'mock', folderId: 'scr-folder', clientId: 'scr-cid', refreshToken: 'scr-ref' },
        },
      });
      const up = await client.uploadMultipart('/api/admin/media/upload', {
        filename: 'scr.png',
        mimeType: 'image/png',
        buffer: MINIMAL_PNG_BUFFER,
        fields: { title: 'Per-Screen Upload', screenId: devId, storageMode: 'auto' },
      });
      assert.equal(up.status, 201);
      assert.ok(
        up.data.storage_account === 'screen' || up.data.storageProvider === 'google-drive-screen',
        `Expected screen Drive routing, got ${JSON.stringify(up.data)}`
      );
    });

    test('[T1-F3-04] Upload falls back to standard Google Drive when screen has no drive_config', async () => {
      const devId = 'e2e-t1-f3-scr-fallback';
      await registerScreenViaPlayer(client, devId, { name: 'No Drive Screen' });
      await client.json('/api/admin/storage/drive', {
        method: 'PUT',
        body: { enabled: true, mode: 'mock', folderId: 'std-folder', clientId: 'std-cid', refreshToken: 'std-ref' },
      });
      const up = await client.uploadMultipart('/api/admin/media/upload', {
        filename: 'std.png',
        mimeType: 'image/png',
        buffer: MINIMAL_PNG_BUFFER,
        fields: { title: 'Standard Fallback Upload', screenId: devId, storageMode: 'auto' },
      });
      assert.equal(up.status, 201);
      assert.ok(
        up.data.storage_account === 'standard' || up.data.storageProvider === 'google-drive-standard',
        `Expected standard Drive fallback, got ${JSON.stringify(up.data)}`
      );
    });

    test('[T1-F3-05] Explicit storageMode standard overrides per-screen Drive config', async () => {
      const devId = 'e2e-t1-f3-scr-override';
      await registerScreenViaPlayer(client, devId, { name: 'Override Screen' });
      await client.json('/api/admin/storage/drive', {
        method: 'PUT',
        body: { enabled: true, mode: 'mock', folderId: 'std-folder', clientId: 'std-cid', refreshToken: 'std-ref' },
      });
      await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: {
          drive_config: { enabled: true, mode: 'mock', folderId: 'scr-folder', clientId: 'scr-cid', refreshToken: 'scr-ref' },
        },
      });
      const up = await client.uploadMultipart('/api/admin/media/upload', {
        filename: 'override.png',
        mimeType: 'image/png',
        buffer: MINIMAL_PNG_BUFFER,
        fields: { title: 'Override Upload', screenId: devId, storageMode: 'standard' },
      });
      assert.equal(up.status, 201);
      assert.ok(
        up.data.storage_account === 'standard' || up.data.storageProvider === 'google-drive-standard',
        `Expected standard Drive override, got ${JSON.stringify(up.data)}`
      );
    });
  });

  // ==================== F4: Social Links JSON Store & Playback (R2) ====================
  describe('F4 — Social Links JSON Store & Playback', () => {
    test('[T1-F4-01] YouTube link persists to SOCIAL_LINKS_FILE JSON file', async () => {
      const res = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'YT Launch', url: 'https://www.youtube.com/watch?v=9bZkp7q19f0', type: 'youtube' },
      });
      assert.equal(res.status, 201);
      assert.ok(target.socialLinksFile, 'SOCIAL_LINKS_FILE must be known');
      const raw = await fs.readFile(target.socialLinksFile, 'utf8');
      const json = JSON.parse(raw);
      const entries = Array.isArray(json) ? json : json.links || [];
      assert.ok(
        entries.some((e) => (e.id === res.data.id || e.title === 'YT Launch') && e.type === 'youtube'),
        'SOCIAL_LINKS_FILE must contain YouTube entry'
      );
    });

    test('[T1-F4-02] TikTok link persists to SOCIAL_LINKS_FILE with embed metadata', async () => {
      const res = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'TT Trend', url: 'https://www.tiktok.com/@brand/video/7234567890123456789', type: 'tiktok' },
      });
      assert.equal(res.status, 201);
      const raw = await fs.readFile(target.socialLinksFile, 'utf8');
      assert.match(raw, /7234567890123456789/);
      assert.match(raw, /tiktok/i);
    });

    test('[T1-F4-03] Instagram link persists to SOCIAL_LINKS_FILE with embed metadata', async () => {
      const res = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'IG Promo', url: 'https://www.instagram.com/p/CAbCdEf1234/', type: 'instagram' },
      });
      assert.equal(res.status, 201);
      const raw = await fs.readFile(target.socialLinksFile, 'utf8');
      assert.match(raw, /CAbCdEf1234/);
      assert.match(raw, /instagram/i);
    });

    test('[T1-F4-04] Player API serves social link items in assigned playlist', async () => {
      const yt = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'Player YT', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', type: 'youtube' },
      });
      const tt = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'Player TT', url: 'https://www.tiktok.com/@adtv/video/7234567890123456780', type: 'tiktok' },
      });
      const ig = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'Player IG', url: 'https://www.instagram.com/reel/CxYz999AbCd/', type: 'instagram' },
      });
      const pl = await client.json('/api/admin/playlists', {
        method: 'POST',
        body: { name: 'Social Wall', layout: 'fullscreen' },
      });
      assert.equal(pl.status, 201);
      await client.json(`/api/admin/playlists/${pl.data.id}/items`, {
        method: 'PUT',
        body: {
          items: [
            { media_id: yt.data.id, duration_sec: 10 },
            { media_id: tt.data.id, duration_sec: 10 },
            { media_id: ig.data.id, duration_sec: 10 },
          ],
        },
      });
      const devId = 'e2e-t1-f4-tv';
      await registerScreenViaPlayer(client, devId, { name: 'Social TV', playlist_id: pl.data.id });
      const player = await client.json(`/api/player/${devId}`, { withAuth: false });
      assert.equal(player.status, 200);
      assert.equal(player.data.playlist.items.length, 3);
      for (const item of player.data.playlist.items) {
        assert.ok(['youtube', 'tiktok', 'instagram'].includes(item.type));
        assert.ok(item.url || item.embedUrl || item.embed_url);
      }
    });

    test('[T1-F4-05] Deleting a social media asset removes it from SOCIAL_LINKS_FILE', async () => {
      const res = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'YT Delete Me', url: 'https://www.youtube.com/watch?v=ScMzIvxBSi4', type: 'youtube' },
      });
      assert.equal(res.status, 201);
      const del = await client.json(`/api/admin/media/${res.data.id}`, { method: 'DELETE' });
      assert.equal(del.status, 200);
      const raw = await fs.readFile(target.socialLinksFile, 'utf8');
      const json = JSON.parse(raw);
      const entries = Array.isArray(json) ? json : json.links || [];
      assert.equal(entries.some((e) => e.id === res.data.id), false);
      const list = await client.json('/api/admin/media');
      assert.equal(list.data.some((m) => m.id === res.data.id), false);
    });
  });

  // ==================== F5: Default Playlist Demo (R3) ====================
  describe('F5 — Default Playlist Demo', () => {
    test('[T1-F5-01] Fresh server initialization seeds at least one default playlist', async () => {
      const freshTarget = await startTarget();
      try {
        const freshClient = createApiClient(freshTarget.baseUrl, freshTarget);
        await freshClient.login(freshTarget.adminUsername, freshTarget.adminPassword);
        const pls = await freshClient.json('/api/admin/playlists');
        assert.equal(pls.status, 200);
        assert.ok(Array.isArray(pls.data) && pls.data.length >= 1);
        const def = pls.data.find((p) => p.id === 'default-playlist') || pls.data[0];
        assert.ok(def.id && def.name && def.revision);
      } finally {
        await freshTarget.stop();
      }
    });

    test('[T1-F5-02] Default playlist contains at least two test image items', async () => {
      const pls = await client.json('/api/admin/playlists');
      assert.equal(pls.status, 200);
      const def = pls.data.find((p) => p.id === 'default-playlist') || pls.data[0];
      assert.ok(def.items.length >= 2);
      const imgs = def.items.filter((it) => it.type === 'image');
      assert.ok(imgs.length >= 2, 'Default playlist must contain >= 2 image items');
    });

    test('[T1-F5-03] Default playlist image items have valid playable URLs', async () => {
      const pls = await client.json('/api/admin/playlists');
      const def = pls.data.find((p) => p.id === 'default-playlist') || pls.data[0];
      for (const it of def.items) {
        assert.ok(it.url, 'Item must have URL');
        if (String(it.url).startsWith('data:image/')) {
          assert.ok(it.url.length > 20);
        } else if (String(it.url).startsWith('/')) {
          const r = await fetch(`${client.baseUrl}${it.url}`);
          assert.equal(r.status, 200);
        } else {
          assert.match(String(it.url), /^https?:\/\//);
        }
      }
    });

    test('[T1-F5-04] Newly registered screen without explicit playlist_id receives default playlist', async () => {
      const devId = 'e2e-t1-f5-tv';
      await registerScreenViaPlayer(client, devId, { name: 'Default PL TV' });
      const player = await client.json(`/api/player/${devId}`, { withAuth: false });
      assert.equal(player.status, 200);
      assert.equal(player.data.registered, true);
      assert.ok(player.data.playlist);
      assert.ok(player.data.playlist.items.length >= 2);
    });

    test('[T1-F5-05] Revision endpoint reports default playlist ID and revision', async () => {
      const devId = 'e2e-t1-f5-rev-tv';
      await registerScreenViaPlayer(client, devId, { name: 'Rev TV' });
      const rev = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
      assert.equal(rev.status, 200);
      assert.ok(rev.data.playlistId);
      assert.ok(typeof rev.data.revision === 'string' && rev.data.revision.length > 0);
    });
  });

  // ==================== F6: Bottom Media Library & DnD Playlist Editor (R3) ====================
  describe('F6 — Bottom Media Library & DnD Playlist Editor', () => {
    test('[T1-F6-01] Create custom playlist via Admin API', async () => {
      const res = await client.json('/api/admin/playlists', {
        method: 'POST',
        body: { name: 'Summer Campaign', layout: 'fullscreen', ticker_text: 'SALE' },
      });
      assert.equal(res.status, 201);
      assert.equal(res.data.name, 'Summer Campaign');
      assert.equal(res.data.layout, 'fullscreen');
      assert.ok(res.data.id && res.data.revision);
    });

    test('[T1-F6-02] Add uploaded/URL media items to playlist timeline in order', async () => {
      const m1 = await client.uploadMultipart('/api/admin/media/upload', {
        filename: 'm1.png',
        mimeType: 'image/png',
        buffer: MINIMAL_PNG_BUFFER,
        fields: { title: 'Slide 1' },
      });
      const m2 = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'Slide 2', url: 'https://example.com/s2', type: 'web' },
      });
      const m3 = await client.uploadMultipart('/api/admin/media/upload', {
        filename: 'm3.pdf',
        mimeType: 'application/pdf',
        buffer: MINIMAL_PDF_BUFFER,
        fields: { title: 'Slide 3' },
      });
      const pl = await client.json('/api/admin/playlists', { method: 'POST', body: { name: 'Ordered PL' } });
      const put = await client.json(`/api/admin/playlists/${pl.data.id}/items`, {
        method: 'PUT',
        body: {
          items: [
            { media_id: m1.data.id, duration_sec: 6 },
            { media_id: m2.data.id, duration_sec: 12 },
            { media_id: m3.data.id, duration_sec: 8 },
          ],
        },
      });
      assert.equal(put.status, 200);
      assert.deepEqual(
        put.data.items.map((i) => i.media_id),
        [m1.data.id, m2.data.id, m3.data.id]
      );
      assert.deepEqual(
        put.data.items.map((i) => i.sort_order),
        [0, 1, 2]
      );
    });

    test('[T1-F6-03] Reordering playlist items persists new order and bumps revision', async () => {
      const m1 = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'R1', url: 'https://example.com/1', type: 'web' },
      });
      const m2 = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'R2', url: 'https://example.com/2', type: 'web' },
      });
      const m3 = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'R3', url: 'https://example.com/3', type: 'web' },
      });
      const pl = await client.json('/api/admin/playlists', { method: 'POST', body: { name: 'Reorder PL' } });
      const first = await client.json(`/api/admin/playlists/${pl.data.id}/items`, {
        method: 'PUT',
        body: { items: [{ media_id: m1.data.id }, { media_id: m2.data.id }, { media_id: m3.data.id }] },
      });
      const rev0 = first.data.revision;
      const reordered = await client.json(`/api/admin/playlists/${pl.data.id}/items`, {
        method: 'PUT',
        body: { items: [{ media_id: m3.data.id }, { media_id: m1.data.id }, { media_id: m2.data.id }] },
      });
      assert.equal(reordered.status, 200);
      assert.notEqual(reordered.data.revision, rev0);
      const devId = 'e2e-t1-f6-reorder-tv';
      await registerScreenViaPlayer(client, devId, { name: 'Reorder TV', playlist_id: pl.data.id });
      const player = await client.json(`/api/player/${devId}`, { withAuth: false });
      assert.deepEqual(
        player.data.playlist.items.map((i) => i.media_id),
        [m3.data.id, m1.data.id, m2.data.id]
      );
    });

    test('[T1-F6-04] Updating playlist metadata & items broadcasts SSE config-updated', async () => {
      const pl = await client.json('/api/admin/playlists', { method: 'POST', body: { name: 'SSE PL' } });
      const devId = 'e2e-t1-f6-sse-tv';
      await registerScreenViaPlayer(client, devId, { name: 'SSE PL TV', playlist_id: pl.data.id });
      const sse = await client.openSseStream(devId);
      try {
        await sse.waitForEvent('connected');
        const upd = await client.json(`/api/admin/playlists/${pl.data.id}`, {
          method: 'PUT',
          body: { name: 'Updated SSE PL', layout: 'lbar' },
        });
        assert.equal(upd.status, 200);
        const evt = await sse.waitForEvent('config-updated', (e) => e.data?.playlistId === pl.data.id, 4000);
        assert.equal(evt.data.playlistId, pl.data.id);
      } finally {
        await sse.close();
      }
    });

    test('[T1-F6-05] Frontend deliverable exposes bottom media library and DnD playlist timeline', async () => {
      const paths = getArtifactPaths(target);
      let content = '';
      if (fileExists(paths.webDistDir)) {
        content = await readAllTextInDir(paths.webDistDir, ['.js', '.html']);
      }
      if (!content && fileExists(paths.webSrcDir)) {
        content = await readAllTextInDir(paths.webSrcDir, ['.tsx', '.ts']);
      }
      assert.ok(content.length > 0, 'WebPanel dist or src deliverable must exist');
      assert.match(content, /Media Library/i);
      assert.match(content, /onDragStart|draggable|dataTransfer/i);
      assert.match(content, /onDrop/i);
    });
  });

  // ==================== F7: Registration Code Screen Pairing (R4, R5) ====================
  describe('F7 — Registration Code Screen Pairing', () => {
    test('[T1-F7-01] Unknown deviceId creates unregistered device with 6-8 char code', async () => {
      const res = await client.json('/api/player/e2e-t1-f7-new-01', { withAuth: false });
      assert.equal(res.status, 200);
      assert.equal(res.data.registered, false);
      assert.equal(res.data.playlist, null);
      const code = res.data.registrationCode || res.data.device?.registration_code;
      assert.match(String(code), /^[A-Z0-9]{6,8}$/);
      assert.equal(isDeviceRegistered(res.data.device), false);
    });

    test('[T1-F7-02] Polling GET /api/player/:deviceId before admin claim keeps screen unregistered', async () => {
      const devId = 'e2e-t1-f7-poll-01';
      const r1 = await client.json(`/api/player/${devId}`, { withAuth: false });
      const r2 = await client.json(`/api/player/${devId}`, { withAuth: false });
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      assert.equal(r1.data.registered, false);
      assert.equal(r2.data.registered, false);
      assert.equal(r1.data.registrationCode, r2.data.registrationCode);
      assert.equal(r2.data.playlist, null);
    });

    test('[T1-F7-03] Admin claims screen using registration code and saves to account', async () => {
      const devId = 'e2e-t1-f7-claim-01';
      const p1 = await client.json(`/api/player/${devId}`, { withAuth: false });
      const code = p1.data.registrationCode;
      const claim = await client.json('/api/admin/devices/register', {
        method: 'POST',
        body: { registrationCode: code, name: 'Entrance TV', location: 'Lobby' },
      });
      assert.ok([200, 201].includes(claim.status));
      assert.equal(isDeviceRegistered(claim.data.device), true);
      assert.equal(claim.data.device.name, 'Entrance TV');
      assert.equal(claim.data.device.location, 'Lobby');
      assert.ok(Number(claim.data.device.registered_at) > 0);
      const p2 = await client.json(`/api/player/${devId}`, { withAuth: false });
      assert.equal(p2.data.registered, true);
      assert.ok(p2.data.playlist);
    });

    test('[T1-F7-04] Admin registration emits SSE notification to waiting unpaired player', async () => {
      const devId = 'e2e-t1-f7-sse';
      const p1 = await client.json(`/api/player/${devId}`, { withAuth: false });
      const sse = await client.openSseStream(devId);
      try {
        await sse.waitForEvent('connected');
        const claim = await client.json('/api/admin/devices/register', {
          method: 'POST',
          body: { registrationCode: p1.data.registrationCode, name: 'SSE Paired TV' },
        });
        assert.ok([200, 201].includes(claim.status));
        const evt = await sse.waitForEvent(
          null,
          (e) => e.event === 'registered' || e.event === 'config-updated',
          4000
        );
        assert.ok(evt);
      } finally {
        await sse.close();
      }
    });

    test('[T1-F7-05] POST /api/player/register-session or GET /api/player/:id pairs cleanly', async () => {
      const devId = 'e2e-t1-f7-sess';
      let pRes = await client.json('/api/player/register-session', {
        method: 'POST',
        withAuth: false,
        body: { deviceId: devId },
      });
      if (pRes.status === 404) {
        pRes = await client.json(`/api/player/${devId}`, { withAuth: false });
      }
      assert.equal(pRes.status, 200);
      assert.equal(pRes.data.registered, false);
      assert.match(String(pRes.data.registrationCode), /^[A-Z0-9]{6,8}$/);
      const claim = await client.json('/api/admin/devices/register', {
        method: 'POST',
        body: { registrationCode: pRes.data.registrationCode, name: 'Session Paired' },
      });
      assert.ok([200, 201].includes(claim.status));
    });
  });

  // ==================== F8: Screen Device Controls (R4) ====================
  describe('F8 — Screen Device Controls', () => {
    test('[T1-F8-01] Power off command updates state, revision, and SSE', async () => {
      const devId = 'e2e-t1-f8-pwroff';
      await registerScreenViaPlayer(client, devId, { name: 'Power Off TV' });
      const sse = await client.openSseStream(devId);
      try {
        await sse.waitForEvent('connected');
        const cmd = await client.json(`/api/admin/devices/${devId}/command`, {
          method: 'POST',
          body: { command: 'power-off' },
        });
        assert.equal(cmd.status, 200);
        await sse.waitForEvent(null, (e) => ['power-off', 'config-updated'].includes(e.event), 4000);
        const rev = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
        assert.equal(Boolean(rev.data.powerOn), false);
        const pl = await client.json(`/api/player/${devId}`, { withAuth: false });
        assert.equal(Boolean(pickField(pl.data.device, 'power_on', 'powerOn')), false);
      } finally {
        await sse.close();
      }
    });

    test('[T1-F8-02] Power on command restores active power state', async () => {
      const devId = 'e2e-t1-f8-pwron';
      await registerScreenViaPlayer(client, devId, { name: 'Power On TV' });
      await client.json(`/api/admin/devices/${devId}/command`, {
        method: 'POST',
        body: { command: 'power-off' },
      });
      const onCmd = await client.json(`/api/admin/devices/${devId}/command`, {
        method: 'POST',
        body: { command: 'power-on' },
      });
      assert.equal(onCmd.status, 200);
      const rev = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
      assert.equal(Boolean(rev.data.powerOn), true);
    });

    test('[T1-F8-03] Reload player command updates reloadAt and emits SSE reload', async () => {
      const devId = 'e2e-t1-f8-reload';
      await registerScreenViaPlayer(client, devId, { name: 'Reload TV' });
      const rev0 = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
      const sse = await client.openSseStream(devId);
      try {
        await sse.waitForEvent('connected');
        const cmd = await client.json(`/api/admin/devices/${devId}/command`, {
          method: 'POST',
          body: { command: 'reload' },
        });
        assert.equal(cmd.status, 200);
        await sse.waitForEvent('reload', null, 4000);
        const rev1 = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
        assert.ok(Number(rev1.data.reloadAt) > Number(rev0.data.reloadAt || 0));
      } finally {
        await sse.close();
      }
    });

    test('[T1-F8-04] Update screen name and location persists', async () => {
      const devId = 'e2e-t1-f8-rename';
      await registerScreenViaPlayer(client, devId, { name: 'Old Name' });
      const upd = await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: { name: 'Renamed Display', location: 'Floor 3 East' },
      });
      assert.equal(upd.status, 200);
      const { devices } = await getDevicesList(client);
      const d = devices.find((x) => x.id === devId);
      assert.equal(d.name, 'Renamed Display');
      assert.equal(d.location, 'Floor 3 East');
      const player = await client.json(`/api/player/${devId}`, { withAuth: false });
      assert.equal(player.data.device.name, 'Renamed Display');
      assert.equal(player.data.device.location, 'Floor 3 East');
    });

    test('[T1-F8-05] Update network, sound/display, and working hours settings persists & bumps settingsRevision', async () => {
      const devId = 'e2e-t1-f8-settings';
      await registerScreenViaPlayer(client, devId, { name: 'Settings TV' });
      const rev0 = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
      const net = { mode: 'static', ip: '10.0.0.50' };
      const snd = { volume: 60, muted: false, brightness: 80, orientation: 'portrait' };
      const hrs = { enabled: true, start: '09:00', end: '18:00', days: [1, 2, 3, 4, 5], timezone: 'America/New_York' };
      const upd = await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: { network_settings: net, sound_display_settings: snd, working_hours: hrs },
      });
      assert.equal(upd.status, 200);
      const rev1 = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
      assert.ok(Number(rev1.data.settingsRevision) > Number(rev0.data.settingsRevision || 0));
      const pl = await client.json(`/api/player/${devId}`, { withAuth: false });
      assert.deepEqual(pickField(pl.data.device, 'network_settings', 'networkSettings'), net);
      assert.deepEqual(pickField(pl.data.device, 'sound_display_settings', 'soundDisplaySettings'), snd);
      assert.deepEqual(pickField(pl.data.device, 'working_hours', 'workingHours'), hrs);
    });
  });

  // ==================== F9: Screen Telemetry / Details (R4) ====================
  describe('F9 — Screen Telemetry / Details', () => {
    test('[T1-F9-01] Heartbeat persists full hardware/software telemetry payload', async () => {
      const devId = 'e2e-t1-f9-tv';
      await registerScreenViaPlayer(client, devId, { name: 'Telemetry TV' });
      const hb = await client.json(`/api/devices/${devId}/heartbeat`, {
        method: 'POST',
        withAuth: false,
        body: {
          versionCode: 4,
          versionName: '2.1.0',
          isDeviceOwner: true,
          resolution: '3840x2160',
          currentSlide: 'Hero',
          ramTotalMb: 4096,
          ramFreeMb: 1536,
          storageTotalMb: 32768,
          storageFreeMb: 20480,
          uptimeSec: 86400,
          softwareVersion: 'Android 13',
          orientation: 'landscape',
          hardwareVersion: 'Sony-Bravia-X90L',
          ipAddress: '192.168.10.42',
        },
      });
      assert.equal(hb.status, 200);
      assert.equal(hb.data.ok, true);
      assert.ok(Number(hb.data.serverTime) > 0);
    });

    test('[T1-F9-02] Admin devices endpoint returns all 8+ device detail fields', async () => {
      const devId = 'e2e-t1-f9-fields';
      await registerScreenViaPlayer(client, devId, { name: 'Fields TV' });
      await client.json(`/api/devices/${devId}/heartbeat`, {
        method: 'POST',
        withAuth: false,
        body: {
          versionCode: 4,
          versionName: '2.1.0',
          resolution: '3840x2160',
          ramTotalMb: 4096,
          ramFreeMb: 1536,
          storageTotalMb: 32768,
          storageFreeMb: 20480,
          uptimeSec: 86400,
          softwareVersion: 'Android 13',
          orientation: 'landscape',
          hardwareVersion: 'Sony-Bravia-X90L',
          ipAddress: '192.168.10.42',
        },
      });
      const { devices } = await getDevicesList(client);
      const d = devices.find((x) => x.id === devId);
      assert.ok(d);
      assert.equal(d.id, devId);
      assert.equal(pickField(d, 'ramTotalMb', 'ram_total_mb'), 4096);
      assert.equal(pickField(d, 'ramFreeMb', 'ram_free_mb'), 1536);
      assert.equal(pickField(d, 'storageTotalMb', 'storage_total_mb'), 32768);
      assert.equal(pickField(d, 'storageFreeMb', 'storage_free_mb'), 20480);
      assert.equal(pickField(d, 'uptimeSec', 'uptime_sec'), 86400);
      assert.equal(pickField(d, 'softwareVersion', 'software_version', 'version_name'), 'Android 13');
      assert.equal(d.resolution, '3840x2160');
      assert.equal(d.orientation, 'landscape');
      assert.equal(pickField(d, 'hardwareVersion', 'hardware_version'), 'Sony-Bravia-X90L');
    });

    test('[T1-F9-03] Subsequent heartbeat overwrites telemetry metrics accurately', async () => {
      const devId = 'e2e-t1-f9-upd';
      await registerScreenViaPlayer(client, devId, { name: 'Telemetry Update' });
      await client.json(`/api/devices/${devId}/heartbeat`, {
        method: 'POST',
        withAuth: false,
        body: { ramFreeMb: 2000, uptimeSec: 100, orientation: 'landscape' },
      });
      await client.json(`/api/devices/${devId}/heartbeat`, {
        method: 'POST',
        withAuth: false,
        body: { ramFreeMb: 1024, uptimeSec: 90000, orientation: 'portrait' },
      });
      const { devices } = await getDevicesList(client);
      const d = devices.find((x) => x.id === devId);
      assert.equal(pickField(d, 'ramFreeMb', 'ram_free_mb'), 1024);
      assert.equal(pickField(d, 'uptimeSec', 'uptime_sec'), 90000);
      assert.equal(d.orientation, 'portrait');
    });

    test('[T1-F9-04] Client IP fallback populates ip_address when omitted from body', async () => {
      const devId = 'e2e-t1-f9-ip';
      await client.json(`/api/devices/${devId}/heartbeat`, {
        method: 'POST',
        withAuth: false,
        headers: { 'x-forwarded-for': '203.0.113.9' },
        body: { versionCode: 2 },
      });
      const { devices } = await getDevicesList(client);
      const d = devices.find((x) => x.id === devId);
      const ip = pickField(d, 'ip_address', 'ipAddress');
      assert.ok(typeof ip === 'string' && ip.length > 0);
    });

    test('[T1-F9-05] TV APK telemetry contract exposes getTelemetryJson() with all required keys', async () => {
      const paths = getArtifactPaths(target);
      const kotlin = await readAllTextInDir(paths.tvApkJavaDir, ['.kt']);
      assert.ok(kotlin.length > 0, 'TV APK Kotlin sources must exist');
      assert.match(kotlin, /@JavascriptInterface[\s\S]*?fun\s+getTelemetryJson\s*\(/);
      for (const key of [
        'screenId',
        'ramTotalMb',
        'ramFreeMb',
        'storageTotalMb',
        'storageFreeMb',
        'uptimeSec',
        'softwareVersion',
        'resolution',
        'orientation',
        'hardwareVersion',
      ]) {
        assert.ok(kotlin.includes(key), `TV APK telemetry must include ${key}`);
      }
    });
  });

  // ==================== F10: Offline Email Notifications (R4) ====================
  describe('F10 — Offline Email Notifications', () => {
    test('[T1-F10-01] Configure offline alert threshold and email on registered device', async () => {
      const devId = 'e2e-t1-f10-cfg';
      await registerScreenViaPlayer(client, devId, { name: 'Alert Cfg TV' });
      try {
        const upd = await client.json(`/api/admin/devices/${devId}`, {
          method: 'PUT',
          body: { offline_alert_minutes: 10, offline_alert_email: 'ops@example.com' },
        });
        assert.equal(upd.status, 200);
        const { devices } = await getDevicesList(client);
        const d = devices.find((x) => x.id === devId);
        assert.equal(pickField(d, 'offline_alert_minutes', 'offlineAlertMinutes'), 10);
        assert.equal(pickField(d, 'offline_alert_email', 'offlineAlertEmail'), 'ops@example.com');
      } finally {
        await client.json(`/api/admin/devices/${devId}`, { method: 'DELETE' });
      }
    });

    test('[T1-F10-02] Registered screen offline past threshold triggers 1 email', async () => {
      const devId = 'e2e-t1-f10-alert';
      await registerScreenViaPlayer(client, devId, { name: 'Alert Trigger TV' });
      try {
        await client.json(`/api/admin/devices/${devId}`, {
          method: 'PUT',
          body: { offline_alert_minutes: 5, offline_alert_email: 'ops-trigger@example.com' },
        });
        const hb = await client.json(`/api/devices/${devId}/heartbeat`, {
          method: 'POST',
          withAuth: false,
          body: { versionCode: 1 },
        });
        const t0 = hb.data.serverTime || Date.now();
        const chk = await client.json('/api/admin/alerts/check', {
          method: 'POST',
          body: { now: t0 + 5 * 60_000 + 1000 },
        });
        assert.equal(chk.status, 200);
        const sentCount = getSentAlertCount(chk);
        assert.equal(sentCount, 1);
      } finally {
        await client.json(`/api/admin/devices/${devId}`, { method: 'DELETE' });
      }
    });

    test('[T1-F10-03] Offline alert email includes recipient, screen ID/name, and offline context', async () => {
      const smtpSink = await createSmtpLoopbackSink();
      const smtpTarget = await startTarget({
        envOverrides: {
          ALERT_MAIL_TRANSPORT: 'smtp',
          SMTP_HOST: smtpSink.host,
          SMTP_PORT: String(smtpSink.port),
          SMTP_SECURE: 'false',
          SMTP_FROM: 'alerts@adtv.local',
        },
      });
      try {
        const sc = createApiClient(smtpTarget.baseUrl, smtpTarget);
        const loginRes = await sc.login(smtpTarget.adminUsername, smtpTarget.adminPassword);
        assert.equal(loginRes.status, 200);

        const devId = 'e2e-t1-f10-mailbody';
        await registerScreenViaPlayer(sc, devId, { name: 'Lobby Main Display' });
        await sc.json(`/api/admin/devices/${devId}`, {
          method: 'PUT',
          body: { offline_alert_minutes: 5, offline_alert_email: 'ops-body@example.com' },
        });
        const hb = await sc.json(`/api/devices/${devId}/heartbeat`, {
          method: 'POST',
          withAuth: false,
          body: { versionCode: 1 },
        });
        assert.equal(hb.status, 200);
        const t0 = hb.data.serverTime || Date.now();
        const chk = await sc.json('/api/admin/alerts/check', {
          method: 'POST',
          body: { now: t0 + 5 * 60_000 + 1000 },
        });
        assert.equal(chk.status, 200);
        assert.equal(getSentAlertCount(chk), 1);

        const mail = smtpSink.messages.find((m) => m.rcptTo.includes('ops-body@example.com'));
        assert.ok(mail, 'Expected captured SMTP email for ops-body@example.com');
        const combined = `${mail.subject || ''} ${mail.body || ''} ${mail.raw || ''}`;
        assert.ok(combined.includes(devId) || combined.includes('Lobby Main Display'));
        assert.match(combined, /offline/i);
      } finally {
        await smtpTarget.stop();
        await smtpSink.close();
      }
    });

    test('[T1-F10-04] Duplicate suppression prevents repeat emails during same outage', async () => {
      const devId = 'e2e-t1-f10-dedup';
      await registerScreenViaPlayer(client, devId, { name: 'Dedup TV' });
      try {
        await client.json(`/api/admin/devices/${devId}`, {
          method: 'PUT',
          body: { offline_alert_minutes: 5, offline_alert_email: 'ops-dedup@example.com' },
        });
        const hb = await client.json(`/api/devices/${devId}/heartbeat`, {
          method: 'POST',
          withAuth: false,
          body: { versionCode: 1 },
        });
        const t0 = hb.data.serverTime || Date.now();
        const c1 = await client.json('/api/admin/alerts/check', {
          method: 'POST',
          body: { now: t0 + 305_000 },
        });
        assert.equal(getSentAlertCount(c1), 1);
        const c2 = await client.json('/api/admin/alerts/check', {
          method: 'POST',
          body: { now: t0 + 360_000 },
        });
        assert.equal(getSentAlertCount(c2), 0);
      } finally {
        await client.json(`/api/admin/devices/${devId}`, { method: 'DELETE' });
      }
    });

    test('[T1-F10-05] Reconnecting via heartbeat resets alert state for future outages', async () => {
      const devId = 'e2e-t1-f10-reset';
      await registerScreenViaPlayer(client, devId, { name: 'Reset TV' });
      try {
        await client.json(`/api/admin/devices/${devId}`, {
          method: 'PUT',
          body: { offline_alert_minutes: 5, offline_alert_email: 'ops-reset@example.com' },
        });
        const hb1 = await client.json(`/api/devices/${devId}/heartbeat`, {
          method: 'POST',
          withAuth: false,
          body: { versionCode: 1 },
        });
        const t1 = hb1.data.serverTime || Date.now();
        const c1 = await client.json('/api/admin/alerts/check', {
          method: 'POST',
          body: { now: t1 + 305_000 },
        });
        assert.equal(getSentAlertCount(c1), 1);

        const hb2 = await client.json(`/api/devices/${devId}/heartbeat`, {
          method: 'POST',
          withAuth: false,
          body: { versionCode: 1 },
        });
        const t2 = hb2.data.serverTime || Date.now();
        const c2 = await client.json('/api/admin/alerts/check', {
          method: 'POST',
          body: { now: t2 + 305_000 },
        });
        assert.equal(getSentAlertCount(c2), 1);
      } finally {
        await client.json(`/api/admin/devices/${devId}`, { method: 'DELETE' });
      }
    });
  });

  // ==================== F11: Emergency Contact Local Cache & Offline UI (R4) ====================
  describe('F11 — Emergency Contact Local Cache & Offline UI', () => {
    test('[T1-F11-01] Admin sets emergency contact on screen', async () => {
      const devId = 'e2e-t1-f11-set';
      await registerScreenViaPlayer(client, devId, { name: 'Emergency TV' });
      const ec = {
        enabled: true,
        name: 'NOC Desk',
        phone: '+1-555-0199',
        email: 'noc@adtv.local',
        message: 'Call NOC if offline',
      };
      const upd = await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: { emergency_contact: ec },
      });
      assert.equal(upd.status, 200);
      const { devices } = await getDevicesList(client);
      const d = devices.find((x) => x.id === devId);
      assert.deepEqual(pickField(d, 'emergency_contact', 'emergencyContact'), ec);
    });

    test('[T1-F11-02] Player config returns emergency contact and emits SSE config-updated', async () => {
      const devId = 'e2e-t1-f11-sse';
      await registerScreenViaPlayer(client, devId, { name: 'Emergency SSE TV' });
      const ec = {
        enabled: true,
        name: 'NOC Desk',
        phone: '+1-555-0199',
        email: 'noc@adtv.local',
        message: 'Call NOC if offline',
      };
      const sse = await client.openSseStream(devId);
      try {
        await sse.waitForEvent('connected');
        await client.json(`/api/admin/devices/${devId}`, {
          method: 'PUT',
          body: { emergency_contact: ec },
        });
        await sse.waitForEvent('config-updated', null, 4000);
        const pl = await client.json(`/api/player/${devId}`, { withAuth: false });
        assert.deepEqual(pl.data.emergencyContact ?? pl.data.device?.emergency_contact, ec);
      } finally {
        await sse.close();
      }
    });

    test('[T1-F11-03] Disabling emergency contact updates player payload', async () => {
      const devId = 'e2e-t1-f11-disable';
      await registerScreenViaPlayer(client, devId, { name: 'Disable EC TV' });
      await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: {
          emergency_contact: { enabled: true, name: 'Desk', phone: '123', email: 'a@b.c', message: 'Hi' },
        },
      });
      await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: {
          emergency_contact: { enabled: false, name: '', phone: '', email: '', message: '' },
        },
      });
      const pl = await client.json(`/api/player/${devId}`, { withAuth: false });
      const ec = pl.data.emergencyContact ?? pl.data.device?.emergency_contact;
      assert.equal(ec.enabled, false);
    });

    test('[T1-F11-04] Web Player deliverable implements local caching & offline emergency display', async () => {
      const paths = getArtifactPaths(target);
      let content = '';
      if (fileExists(paths.webDistDir)) {
        content = await readAllTextInDir(paths.webDistDir, ['.js', '.html']);
      }
      if (!content && fileExists(paths.webSrcDir)) {
        content = await readAllTextInDir(paths.webSrcDir, ['.tsx', '.ts']);
      }
      assert.ok(content.length > 0);
      assert.match(content, /localStorage/);
      assert.match(content, /emergencyContact|emergency_contact/);
    });

    test('[T1-F11-05] TV APK deliverable implements saveEmergencyContact and offline emergency view', async () => {
      const paths = getArtifactPaths(target);
      const kotlin = await readAllTextInDir(paths.tvApkJavaDir, ['.kt']);
      assert.ok(kotlin.length > 0);
      assert.match(kotlin, /@JavascriptInterface[\s\S]*?fun\s+saveEmergencyContact\s*\(/);
      assert.match(kotlin, /OfflineEmergencyView/);
      assert.match(kotlin, /KioskPrefs|SharedPreferences/);
    });
  });

  // ==================== F12: TV APK Unpaired UI Graphic & Registration Code (R5) ====================
  describe('F12 — TV APK Unpaired UI Graphic & Registration Code', () => {
    test('[T1-F12-01] Unpaired player response signals unpaired UI state', async () => {
      const res = await client.json('/api/player/e2e-t1-f12-tv', { withAuth: false });
      assert.equal(res.status, 200);
      assert.equal(res.data.registered, false);
      assert.equal(res.data.playlist, null);
      assert.ok(res.data.registrationCode);
    });

    test('[T1-F12-02] Registration codes are uppercase alphanumeric 6-8 chars and unique', async () => {
      const rA = await client.json('/api/player/e2e-t1-f12-a', { withAuth: false });
      const rB = await client.json('/api/player/e2e-t1-f12-b', { withAuth: false });
      assert.match(rA.data.registrationCode, /^[A-Z0-9]{6,8}$/);
      assert.match(rB.data.registrationCode, /^[A-Z0-9]{6,8}$/);
      assert.notEqual(rA.data.registrationCode, rB.data.registrationCode);
    });

    test('[T1-F12-03] Web Player deliverable renders unpaired working-status view & registration code', async () => {
      const paths = getArtifactPaths(target);
      let content = '';
      if (fileExists(paths.webDistDir)) {
        content = await readAllTextInDir(paths.webDistDir, ['.js', '.html']);
      }
      if (!content && fileExists(paths.webSrcDir)) {
        content = await readAllTextInDir(paths.webSrcDir, ['.tsx', '.ts']);
      }
      assert.ok(content.length > 0);
      assert.match(content, /registrationCode/);
      assert.match(content, /Unpaired|Ready|Working|Register/i);
    });

    test('[T1-F12-04] TV APK deliverable implements UnpairedOverlayView & onRegistrationStateChanged', async () => {
      const paths = getArtifactPaths(target);
      const kotlin = await readAllTextInDir(paths.tvApkJavaDir, ['.kt']);
      assert.ok(kotlin.length > 0);
      assert.match(kotlin, /@JavascriptInterface[\s\S]*?fun\s+onRegistrationStateChanged\s*\(/);
      assert.match(kotlin, /UnpairedOverlayView/);
    });

    test('[T1-F12-05] Revision endpoint flips registered from false to true upon claim', async () => {
      const devId = 'e2e-t1-f12-revflip';
      const p1 = await client.json(`/api/player/${devId}`, { withAuth: false });
      const rev0 = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
      assert.equal(rev0.data.registered, false);
      await client.json('/api/admin/devices/register', {
        method: 'POST',
        body: { registrationCode: p1.data.registrationCode, name: 'Flip TV' },
      });
      const rev1 = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
      assert.equal(rev1.data.registered, true);
      assert.ok(rev1.data.playlistId);
    });
  });

  // ==================== F13: GitHub Pages Dynamic Server Config (R5) ====================
  describe('F13 — GitHub Pages Dynamic Server Config', () => {
    test('[T1-F13-01] docs/config.json exists with valid schema and default Vercel URL', async () => {
      const paths = getArtifactPaths(target);
      assert.equal(fileExists(paths.docsConfigPath), true, 'docs/config.json must exist');
      const cfg = await readJsonFile(paths.docsConfigPath);
      assert.equal(cfg.serverUrl, 'https://adtv-system-pnd.vercel.app/');
    });

    test('[T1-F13-02] docs/config.json provides fallbackServerUrl and valid ISO updatedAt', async () => {
      const paths = getArtifactPaths(target);
      const cfg = await readJsonFile(paths.docsConfigPath);
      assert.match(String(cfg.fallbackServerUrl), /^https:\/\/.+/);
      const parsedTs = Date.parse(cfg.updatedAt);
      assert.ok(Number.isFinite(parsedTs), 'updatedAt must parse as valid ISO timestamp');
    });

    test('[T1-F13-03] GitHub Pages deployment workflow exists and targets docs/', async () => {
      const paths = getArtifactPaths(target);
      assert.equal(fileExists(paths.deployWorkflowPath), true, 'deploy-pages.yml must exist');
      const yml = await fs.readFile(paths.deployWorkflowPath, 'utf8');
      assert.match(yml, /upload-pages-artifact/);
      assert.match(yml, /docs/);
      assert.match(yml, /deploy-pages/);
    });

    test('[T1-F13-04] APK build.gradle.kts sets DEFAULT_SERVER_URL & CONFIG_URL', async () => {
      const paths = getArtifactPaths(target);
      assert.equal(fileExists(paths.tvApkBuildGradlePath), true);
      const gradle = await fs.readFile(paths.tvApkBuildGradlePath, 'utf8');
      assert.match(gradle, /DEFAULT_SERVER_URL/);
      assert.ok(gradle.includes('https://adtv-system-pnd.vercel.app/'));
      assert.match(gradle, /CONFIG_URL/);
      assert.match(gradle, /config\.json/);
    });

    test('[T1-F13-05] ServerConfigLoader.kt & KioskPrefs.kt load remote config without rebuild', async () => {
      const paths = getArtifactPaths(target);
      const loaderPath = path.join(paths.tvApkJavaDir, 'ServerConfigLoader.kt');
      const prefsPath = path.join(paths.tvApkJavaDir, 'KioskPrefs.kt');
      assert.equal(fileExists(loaderPath), true, 'ServerConfigLoader.kt must exist');
      assert.equal(fileExists(prefsPath), true, 'KioskPrefs.kt must exist');
      const allKotlin = await readAllTextInDir(paths.tvApkJavaDir, ['.kt']);
      assert.match(allKotlin, /CONFIG_URL/);
      assert.match(allKotlin, /serverUrl/);
      assert.match(allKotlin, /DEFAULT_SERVER_URL/);
      assert.match(allKotlin, /trimEnd\(['"]\/['"]\)|server_url|serverUrl/);
      assert.equal(normalizeServerUrl('https://adtv-system-pnd.vercel.app/'), 'https://adtv-system-pnd.vercel.app');
    });
  });
});
