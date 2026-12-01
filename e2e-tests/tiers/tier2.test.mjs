import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  MINIMAL_PNG_BUFFER,
  createApiClient,
  createEphemeralHttpServer,
  createSmtpLoopbackSink,
  createTempWorkspace,
  extractKotlinFunctionBody,
  fileExists,
  getArtifactPaths,
  getDashboardStats,
  getDevicesList,
  getSentAlertCount,
  isDeviceOnline,
  isDeviceRegistered,
  pickField,
  readJsonFile,
  readKotlinFile,
  registerScreenViaPlayer,
  runGradleUnitTestsOnce,
  startTarget,
} from '../lib/harness.mjs';

async function assertServerHealthy(client) {
  const h = await client.json('/api/health', { withAuth: false });
  assert.equal(h.status, 200, 'Server must remain healthy (HTTP 200)');
  assert.equal(h.data?.ok, true);
}

describe('Tier 2 — Boundary, Corner & Negative Cases (F1–F13, 65 tests)', () => {
  let target;
  let client;

  before(async () => {
    target = await startTarget();
    client = createApiClient(target.baseUrl, target);
    const loginRes = await client.login(target.adminUsername, target.adminPassword);
    assert.equal(loginRes.status, 200);
  });

  after(async () => {
    await target?.stop();
  });

  // ==================== F1 Boundaries ====================
  describe('F1 — Dashboard Boundaries', () => {
    test('[T2-F1-01] Unauthenticated GET /api/admin/dashboard and /api/admin/devices return 401 JSON', async () => {
      const d1 = await client.json('/api/admin/dashboard', { withAuth: false });
      const d2 = await client.json('/api/admin/devices', { withAuth: false });
      assert.ok([401, 404].includes(d1.status));
      if (d1.status !== 404) assert.equal(d1.status, 401);
      assert.equal(d2.status, 401);
      assert.ok(d2.data?.error);
      await assertServerHealthy(client);
    });

    test('[T2-F1-02] Online window boundary: < 65000ms is online; last_seen=0 or >= 65000ms is offline', async () => {
      const devId = 'e2e-t2-f1-window';
      await client.json('/api/admin/devices', { method: 'POST', body: { id: devId, name: 'Window TV' } });
      const { devices: beforeList } = await getDevicesList(client);
      const beforeDev = beforeList.find((d) => d.id === devId);
      assert.ok(beforeDev, 'Created device must appear in /api/admin/devices');
      assert.equal(isDeviceOnline(beforeDev), false);

      const hb = await client.json(`/api/devices/${devId}/heartbeat`, {
        method: 'POST',
        withAuth: false,
        body: { versionCode: 1 },
      });
      assert.equal(hb.status, 200);
      const t0 = hb.data.serverTime || Date.now();
      const { devices: onlineList } = await getDevicesList(client);
      const onlineDev = onlineList.find((d) => d.id === devId);
      assert.ok(onlineDev, 'Heartbeating device must appear in /api/admin/devices');
      assert.equal(isDeviceOnline(onlineDev), true);

      const justInside = await client.json(`/api/admin/devices?now=${t0 + 64999}`);
      assert.equal(justInside.status, 200);
      const insideList = Array.isArray(justInside.data) ? justInside.data : justInside.data?.devices || [];
      const dIn = insideList.find((d) => d.id === devId);
      assert.ok(dIn, 'Device must appear in /api/admin/devices?now=t0+64999');

      const atBoundary = await client.json(`/api/admin/devices?now=${t0 + 65000}`);
      assert.equal(atBoundary.status, 200);
      const boundaryList = Array.isArray(atBoundary.data) ? atBoundary.data : atBoundary.data?.devices || [];
      const dOut = boundaryList.find((d) => d.id === devId);
      assert.ok(dOut, 'Device must appear in /api/admin/devices?now=t0+65000');

      assert.equal(isDeviceOnline(dIn), true, 'Device at t0+64999 (<65000ms) must be online');
      assert.equal(isDeviceOnline(dOut), false, 'Device at t0+65000 (>=65000ms) must be offline');

      const wellPast = await client.json(`/api/admin/devices?now=${t0 + 200_000}`);
      assert.equal(wellPast.status, 200);
      const wellPastList = Array.isArray(wellPast.data) ? wellPast.data : wellPast.data?.devices || [];
      const dPast = wellPastList.find((d) => d.id === devId);
      assert.ok(dPast, 'Device must appear in /api/admin/devices?now=t0+200000');
      assert.equal(isDeviceOnline(dPast), false, 'Device at t0+200000 must be offline');

      const { stats: dashOut } = await getDashboardStats(client, `?now=${t0 + 65000}`);
      assert.ok(dashOut && dashOut.offline >= 1, 'Dashboard ?now=t0+65000 must reflect offline boundary');
    });

    test('[T2-F1-03] Zero-heartbeat registered screen counts in offline and registered, never online', async () => {
      const devId = 'e2e-t2-f1-zero-hb';
      const { stats: s0 } = await getDashboardStats(client);
      await client.json('/api/admin/devices', { method: 'POST', body: { id: devId, name: 'Zero HB TV' } });
      const { stats: s1 } = await getDashboardStats(client);
      assert.equal(s1.total, s0.total + 1);
      assert.equal(s1.registered, s0.registered + 1);
      assert.equal(s1.offline, s0.offline + 1);
      assert.equal(s1.online, s0.online);
    });

    test('[T2-F1-04] Burst of 5 repeated heartbeats from same deviceId does not inflate counts', async () => {
      const devId = 'e2e-t2-f1-burst';
      const { stats: s0 } = await getDashboardStats(client);
      for (let i = 0; i < 5; i += 1) {
        const r = await client.json(`/api/devices/${devId}/heartbeat`, {
          method: 'POST',
          withAuth: false,
          body: { versionCode: 1, currentSlide: `Slide ${i}` },
        });
        assert.equal(r.status, 200);
      }
      const { stats: s1 } = await getDashboardStats(client);
      assert.equal(s1.total, s0.total + 1);
      assert.equal(s1.online, s0.online + 1);
      assert.equal(s1.unregistered, s0.unregistered + 1);
    });

    test('[T2-F1-05] Deleting non-existent device ID does not corrupt dashboard counts or throw 500', async () => {
      const { stats: s0 } = await getDashboardStats(client);
      const del = await client.json('/api/admin/devices/nonexistent-tv-999', { method: 'DELETE' });
      assert.notEqual(del.status, 500);
      const { stats: s1 } = await getDashboardStats(client);
      assert.deepEqual(s1, s0);
      await assertServerHealthy(client);
    });
  });

  // ==================== F2 Boundaries ====================
  describe('F2 — Media Boundaries', () => {
    test('[T2-F2-01] POST /api/admin/media/upload with no file field returns 400 JSON', async () => {
      const res = await client.uploadMultipart('/api/admin/media/upload', {
        buffer: null,
        fields: { title: 'No File' },
      });
      assert.equal(res.status, 400);
      assert.ok(res.data?.error);
      await assertServerHealthy(client);
    });

    test('[T2-F2-02] POST /api/admin/media/url with empty/whitespace title or url returns 400 JSON', async () => {
      const r1 = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: '   ', url: 'https://example.com', type: 'web' },
      });
      const r2 = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'Valid', url: '   ', type: 'web' },
      });
      assert.equal(r1.status, 400);
      assert.equal(r2.status, 400);
      await assertServerHealthy(client);
    });

    test('[T2-F2-03] POST /api/admin/media/url with unsupported type returns 400 JSON', async () => {
      for (const badType of ['exe', '', null]) {
        const res = await client.json('/api/admin/media/url', {
          method: 'POST',
          body: { title: 'Bad Type', url: 'https://example.com', type: badType },
        });
        assert.equal(res.status, 400, `Expected 400 for type=${String(badType)}`);
      }
      await assertServerHealthy(client);
    });

    test('[T2-F2-04] POST /api/admin/media/url with unsafe/malformed URL returns 400 JSON', async () => {
      for (const badUrl of ['javascript:alert(1)', 'not-a-url', 'ftp://files.example.com/a']) {
        const res = await client.json('/api/admin/media/url', {
          method: 'POST',
          body: { title: 'Unsafe URL', url: badUrl, type: 'web' },
        });
        assert.equal(res.status, 400, `Expected 400 for url=${badUrl}`);
      }
      await assertServerHealthy(client);
    });

    test('[T2-F2-05] Unauthenticated media requests return 401 and deleting missing media returns 404', async () => {
      const u1 = await client.json('/api/admin/media', { withAuth: false });
      const u2 = await client.json('/api/admin/media/url', {
        method: 'POST',
        withAuth: false,
        body: { title: 'X', url: 'https://example.com', type: 'web' },
      });
      assert.equal(u1.status, 401);
      assert.equal(u2.status, 401);
      const del = await client.json('/api/admin/media/nonexistent-media-id', { method: 'DELETE' });
      assert.equal(del.status, 404);
      await assertServerHealthy(client);
    });
  });

  // ==================== F3 Boundaries ====================
  describe('F3 — Google Drive Boundaries', () => {
    test('[T2-F3-01] Upload when both per-screen and standard Drive configs are absent falls back cleanly to local', async () => {
      const fresh = await startTarget();
      try {
        const fc = createApiClient(fresh.baseUrl, fresh);
        await fc.login(fresh.adminUsername, fresh.adminPassword);
        const up = await fc.uploadMultipart('/api/admin/media/upload', {
          filename: 'local.png',
          mimeType: 'image/png',
          buffer: MINIMAL_PNG_BUFFER,
          fields: { title: 'Local Fallback', storageMode: 'auto' },
        });
        assert.equal(up.status, 201);
        assert.ok(
          up.data.storage_account === 'local' || up.data.storageProvider === 'local' || String(up.data.url).startsWith('/uploads/')
        );
      } finally {
        await fresh.stop();
      }
    });

    test('[T2-F3-02] Upload with storageMode=screen when screenId omitted or unconfigured returns graceful 4xx', async () => {
      const up = await client.uploadMultipart('/api/admin/media/upload', {
        filename: 'no-screen.png',
        mimeType: 'image/png',
        buffer: MINIMAL_PNG_BUFFER,
        fields: { title: 'No Screen Drive', storageMode: 'screen' },
      });
      assert.ok([400, 422].includes(up.status), `Expected 400/422, got ${up.status}`);
      assert.ok(up.data?.error);
      await assertServerHealthy(client);
    });

    test('[T2-F3-03] Upload with invalid storageMode returns 400 JSON', async () => {
      const up = await client.uploadMultipart('/api/admin/media/upload', {
        filename: 'badmode.png',
        mimeType: 'image/png',
        buffer: MINIMAL_PNG_BUFFER,
        fields: { title: 'Invalid Mode', storageMode: 'invalid-mode' },
      });
      assert.equal(up.status, 400);
      assert.ok(up.data?.error);
      await assertServerHealthy(client);
    });

    test('[T2-F3-04] GET /api/admin/storage/drive and /api/admin/devices mask raw Drive secrets', async () => {
      const devId = 'e2e-t2-f3-mask';
      await registerScreenViaPlayer(client, devId, { name: 'Secret Mask TV' });
      const stdPut = await client.json('/api/admin/storage/drive', {
        method: 'PUT',
        body: {
          enabled: true,
          mode: 'mock',
          folderId: 'f1',
          clientId: 'cid1',
          clientSecret: 'RAW_STD_SECRET_999',
          refreshToken: 'RAW_STD_REFRESH_999',
        },
      });
      assert.equal(stdPut.status, 200);
      assert.equal(stdPut.text.includes('RAW_STD_SECRET_999'), false);
      assert.equal(stdPut.text.includes('RAW_STD_REFRESH_999'), false);

      const devPut = await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: {
          drive_config: {
            enabled: true,
            mode: 'mock',
            folderId: 'f2',
            clientId: 'cid2',
            clientSecret: 'RAW_SCR_SECRET_888',
            refreshToken: 'RAW_SCR_REFRESH_888',
          },
        },
      });
      assert.equal(devPut.status, 200);
      assert.equal(devPut.text.includes('RAW_SCR_SECRET_888'), false);
      assert.equal(devPut.text.includes('RAW_SCR_REFRESH_888'), false);

      const stdGet = await client.json('/api/admin/storage/drive');
      const devGet = await client.json('/api/admin/devices');
      assert.equal(stdGet.status, 200);
      assert.equal(devGet.status, 200);
      assert.equal(stdGet.data?.enabled, true);
      assert.equal(stdGet.data?.folderId, 'f1');
      assert.equal(stdGet.data?.clientId, 'cid1');
      assert.ok(Boolean(stdGet.data?.clientSecret) && stdGet.data.clientSecret !== 'RAW_STD_SECRET_999');
      assert.ok(Boolean(stdGet.data?.refreshToken) && stdGet.data.refreshToken !== 'RAW_STD_REFRESH_999');

      const devices = Array.isArray(devGet.data) ? devGet.data : devGet.data?.devices || [];
      const dev = devices.find((d) => d.id === devId);
      assert.ok(dev?.drive_config, 'Per-screen drive_config must be persisted and returned');
      assert.equal(dev.drive_config.enabled, true);
      assert.equal(dev.drive_config.folderId, 'f2');
      assert.equal(dev.drive_config.clientId, 'cid2');
      assert.ok(Boolean(dev.drive_config.clientSecret) && dev.drive_config.clientSecret !== 'RAW_SCR_SECRET_888');
      assert.ok(Boolean(dev.drive_config.refreshToken) && dev.drive_config.refreshToken !== 'RAW_SCR_REFRESH_888');

      assert.equal(stdGet.text.includes('RAW_STD_SECRET_999'), false);
      assert.equal(stdGet.text.includes('RAW_STD_REFRESH_999'), false);
      assert.equal(devGet.text.includes('RAW_SCR_SECRET_888'), false);
      assert.equal(devGet.text.includes('RAW_SCR_REFRESH_888'), false);
    });

    test('[T2-F3-05] Simulated Drive adapter transport error returns controlled error and leaves no orphan media', async () => {
      const errSrv = await createEphemeralHttpServer((_req, res) => {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Upstream OAuth 500' }));
      });
      const errTarget = await startTarget();
      try {
        const ec = createApiClient(errTarget.baseUrl, errTarget);
        await ec.login(errTarget.adminUsername, errTarget.adminPassword);
        const putDrive = await ec.json('/api/admin/storage/drive', {
          method: 'PUT',
          body: {
            enabled: true,
            mode: 'oauth',
            folderId: 'err-folder',
            clientId: 'invalid-cid',
            clientSecret: 'invalid-csec',
            refreshToken: 'invalid-ref',
            tokenUrl: `${errSrv.baseUrl}/token`,
            uploadUrl: `${errSrv.baseUrl}/upload`,
          },
        });
        assert.equal(putDrive.status, 200);
        const beforeMedia = await ec.json('/api/admin/media');
        assert.equal(beforeMedia.status, 200);
        const up = await ec.uploadMultipart('/api/admin/media/upload', {
          filename: 'fail.png',
          mimeType: 'image/png',
          buffer: MINIMAL_PNG_BUFFER,
          fields: { title: 'Should Fail Drive', storageMode: 'standard' },
        });
        assert.ok([400, 422, 502].includes(up.status), `Expected 4xx/502 error, got ${up.status}`);
        assert.ok(up.data?.error);
        const afterMedia = await ec.json('/api/admin/media');
        assert.equal(afterMedia.data.length, beforeMedia.data.length);
        await assertServerHealthy(ec);
      } finally {
        await errTarget.stop();
        await errSrv.close();
      }
    });
  });

  // ==================== F4 Boundaries ====================
  describe('F4 — Social Links JSON Boundaries', () => {
    test('[T2-F4-01] type=youtube with non-YouTube URL returns 400 and does not write SOCIAL_LINKS_FILE', async () => {
      const existedBefore = fileExists(target.socialLinksFile);
      const before = existedBefore ? await fs.readFile(target.socialLinksFile, 'utf8') : null;
      const res = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'Evil YT', url: 'https://evil.example.com/v/123', type: 'youtube' },
      });
      assert.equal(res.status, 400);
      assert.ok(res.data?.error);
      if (!existedBefore) {
        assert.equal(fileExists(target.socialLinksFile), false, 'Invalid URL must not create SOCIAL_LINKS_FILE');
      } else {
        const afterText = await fs.readFile(target.socialLinksFile, 'utf8');
        assert.equal(afterText, before);
      }
      await assertServerHealthy(client);
    });

    test('[T2-F4-02] type=tiktok with malformed/non-TikTok URL returns 400 JSON', async () => {
      const res = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'Bad TikTok', url: 'https://tiktok.com/', type: 'tiktok' },
      });
      assert.equal(res.status, 400);
      assert.ok(res.data?.error);
      await assertServerHealthy(client);
    });

    test('[T2-F4-03] type=instagram with malformed/non-Instagram URL returns 400 JSON', async () => {
      const res = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'Bad IG', url: 'https://instagram.com/explore/', type: 'instagram' },
      });
      assert.equal(res.status, 400);
      assert.ok(res.data?.error);
      await assertServerHealthy(client);
    });

    test('[T2-F4-04] Valid YouTube short and Shorts URLs normalize cleanly in SOCIAL_LINKS_FILE', async () => {
      const r1 = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'YT ShortLink', url: 'https://youtu.be/dQw4w9WgXcQ', type: 'youtube' },
      });
      const r2 = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'YT Shorts', url: 'https://youtube.com/shorts/abcdefghijk', type: 'youtube' },
      });
      assert.equal(r1.status, 201);
      assert.equal(r2.status, 201);
      const raw = await fs.readFile(target.socialLinksFile, 'utf8');
      assert.match(raw, /dQw4w9WgXcQ/);
      assert.match(raw, /abcdefghijk/);
    });

    test('[T2-F4-05] Booting with missing or {} empty SOCIAL_LINKS_FILE auto-initializes cleanly', async () => {
      const ws = await createTempWorkspace('adtv-e2e-social-');
      await fs.writeFile(ws.socialLinksFile, '{}');
      const sub = await startTarget({ dataDir: ws.dataDir, socialLinksFile: ws.socialLinksFile });
      try {
        const sc = createApiClient(sub.baseUrl, sub);
        await sc.login(sub.adminUsername, sub.adminPassword);
        const list = await sc.json('/api/admin/media');
        assert.equal(list.status, 200);
        const add = await sc.json('/api/admin/media/url', {
          method: 'POST',
          body: { title: 'Init YT', url: 'https://youtu.be/dQw4w9WgXcQ', type: 'youtube' },
        });
        assert.equal(add.status, 201);
        const raw = await fs.readFile(ws.socialLinksFile, 'utf8');
        assert.match(raw, /dQw4w9WgXcQ/);
      } finally {
        await sub.stop();
      }
    });
  });

  // ==================== F5 Boundaries ====================
  describe('F5 — Default Playlist Boundaries', () => {
    test('[T2-F5-01] Deleting custom playlists leaves default playlist intact and playable', async () => {
      const pl = await client.json('/api/admin/playlists', {
        method: 'POST',
        body: { name: 'Temp Custom PL' },
      });
      assert.equal(pl.status, 201);
      const del = await client.json(`/api/admin/playlists/${pl.data.id}`, { method: 'DELETE' });
      assert.equal(del.status, 200);
      const list = await client.json('/api/admin/playlists');
      assert.ok(list.data.some((p) => p.id === 'default-playlist'));
    });

    test('[T2-F5-02] Attempting to delete default or last remaining playlist is handled safely without crashing player', async () => {
      const sub = await startTarget();
      try {
        const subClient = createApiClient(sub.baseUrl, sub);
        const loginRes = await subClient.login(sub.adminUsername, sub.adminPassword);
        assert.equal(loginRes.status, 200);
        const del = await subClient.json('/api/admin/playlists/default-playlist', { method: 'DELETE' });
        assert.ok([400, 409].includes(del.status), `Expected 400 or 409 deleting default-playlist, got ${del.status}`);
        const plsAfter = await subClient.json('/api/admin/playlists');
        assert.equal(plsAfter.status, 200);
        assert.ok(plsAfter.data.some((p) => p.id === 'default-playlist'), 'default-playlist must remain present');
        const devId = 'e2e-t2-f5-lastpl';
        await registerScreenViaPlayer(subClient, devId, { name: 'Last PL TV' });
        const player = await subClient.json(`/api/player/${devId}`, { withAuth: false });
        assert.equal(player.status, 200);
        await assertServerHealthy(subClient);
      } finally {
        await sub.stop();
      }
    });

    test('[T2-F5-03] Registered device pointing to deleted playlist falls back cleanly without 500', async () => {
      const pl = await client.json('/api/admin/playlists', { method: 'POST', body: { name: 'Soon Deleted' } });
      const devId = 'e2e-t2-f5-dangling';
      await registerScreenViaPlayer(client, devId, { name: 'Dangling TV', playlist_id: pl.data.id });
      await client.json(`/api/admin/playlists/${pl.data.id}`, { method: 'DELETE' });
      const player = await client.json(`/api/player/${devId}`, { withAuth: false });
      assert.equal(player.status, 200);
      assert.equal(player.data.registered, true);
      await assertServerHealthy(client);
    });

    test('[T2-F5-04] Player default playlist images are self-contained without external internet', async () => {
      const devId = 'e2e-t2-f5-offline-img';
      await registerScreenViaPlayer(client, devId, { name: 'Offline Default TV' });
      const player = await client.json(`/api/player/${devId}`, { withAuth: false });
      assert.equal(player.status, 200);
      const items = player.data.playlist?.items || [];
      assert.ok(items.length >= 2);
      for (const it of items) {
        const u = String(it.url || '');
        assert.ok(u.startsWith('data:image/') || u.startsWith('/uploads/'), `Expected local/data URI, got ${u}`);
      }
    });

    test('[T2-F5-05] Default playlist items satisfy duration_sec >= 2 and valid transition enum', async () => {
      const pls = await client.json('/api/admin/playlists');
      const def = pls.data.find((p) => p.id === 'default-playlist') || pls.data[0];
      for (const it of def.items) {
        assert.ok(Number(it.duration_sec) >= 2);
        assert.ok(['fade', 'slide', 'zoom', 'none'].includes(it.transition));
      }
    });
  });

  // ==================== F6 Boundaries ====================
  describe('F6 — Playlist Editor Boundaries', () => {
    test('[T2-F6-01] Saving empty items array on custom playlist returns 200 and player receives items=[]', async () => {
      const pl = await client.json('/api/admin/playlists', { method: 'POST', body: { name: 'Empty PL' } });
      const put = await client.json(`/api/admin/playlists/${pl.data.id}/items`, {
        method: 'PUT',
        body: { items: [] },
      });
      assert.equal(put.status, 200);
      const devId = 'e2e-t2-f6-empty-tv';
      await registerScreenViaPlayer(client, devId, { name: 'Empty PL TV', playlist_id: pl.data.id });
      const player = await client.json(`/api/player/${devId}`, { withAuth: false });
      assert.equal(player.status, 200);
      assert.deepEqual(player.data.playlist.items, []);
    });

    test('[T2-F6-02] Referencing nonexistent media_id returns 400/404 JSON, never 500', async () => {
      const pl = await client.json('/api/admin/playlists', { method: 'POST', body: { name: 'Bad FK PL' } });
      const put = await client.json(`/api/admin/playlists/${pl.data.id}/items`, {
        method: 'PUT',
        body: { items: [{ media_id: 'does-not-exist-media', duration_sec: 5 }] },
      });
      assert.ok([400, 404].includes(put.status), `Expected 400/404, got ${put.status}`);
      assert.ok(put.data?.error);
      await assertServerHealthy(client);
    });

    test('[T2-F6-03] Out-of-bounds slide duration_sec is clamped to >= 2 or rejected with 400, never 500', async () => {
      const m = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'Dur Test', url: 'https://example.com/dur', type: 'web' },
      });
      const pl = await client.json('/api/admin/playlists', { method: 'POST', body: { name: 'Dur PL' } });
      for (const badDur of [0, -5, 1]) {
        const put = await client.json(`/api/admin/playlists/${pl.data.id}/items`, {
          method: 'PUT',
          body: { items: [{ media_id: m.data.id, duration_sec: badDur }] },
        });
        assert.ok([200, 400].includes(put.status), `Unexpected status ${put.status}`);
        if (put.status === 200) {
          assert.ok(put.data.items[0].duration_sec >= 2);
        }
      }
      await assertServerHealthy(client);
    });

    test('[T2-F6-04] Oversized playlist (50 items) saves, reorders in reverse, and preserves exact order', async () => {
      const m = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'Bulk Item', url: 'https://example.com/bulk', type: 'web' },
      });
      const m2 = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'Bulk Item 2', url: 'https://example.com/bulk2', type: 'web' },
      });
      const pl = await client.json('/api/admin/playlists', { method: 'POST', body: { name: '50 Item PL' } });
      const forward = Array.from({ length: 50 }, (_, idx) => ({
        media_id: idx % 2 === 0 ? m.data.id : m2.data.id,
        duration_sec: 2 + (idx % 10),
      }));
      const p1 = await client.json(`/api/admin/playlists/${pl.data.id}/items`, {
        method: 'PUT',
        body: { items: forward },
      });
      assert.equal(p1.status, 200);
      assert.equal(p1.data.items.length, 50);

      const reversed = [...forward].reverse();
      const p2 = await client.json(`/api/admin/playlists/${pl.data.id}/items`, {
        method: 'PUT',
        body: { items: reversed },
      });
      assert.equal(p2.status, 200);
      assert.equal(p2.data.items.length, 50);
      assert.deepEqual(
        p2.data.items.map((x) => x.media_id),
        reversed.map((x) => x.media_id)
      );
      assert.deepEqual(
        p2.data.items.map((x) => x.duration_sec),
        reversed.map((x) => x.duration_sec)
      );
    });

    test('[T2-F6-05] Updating metadata or items of nonexistent playlist returns 404 JSON', async () => {
      const r1 = await client.json('/api/admin/playlists/nonexistent-pl', {
        method: 'PUT',
        body: { name: 'Nope' },
      });
      const r2 = await client.json('/api/admin/playlists/nonexistent-pl/items', {
        method: 'PUT',
        body: { items: [] },
      });
      assert.equal(r1.status, 404);
      assert.equal(r2.status, 404);
      await assertServerHealthy(client);
    });
  });

  // ==================== F7 Boundaries ====================
  describe('F7 — Registration Pairing Boundaries', () => {
    test('[T2-F7-01] Registering normalizes lowercase, whitespace, and hyphens in registrationCode', async () => {
      const devId = 'e2e-t2-f7-norm';
      const p = await client.json(`/api/player/${devId}`, { withAuth: false });
      const code = p.data.registrationCode;
      const messy = `  ${code.slice(0, 3).toLowerCase()}-${code.slice(3).toLowerCase()}  `;
      const reg = await client.json('/api/admin/devices/register', {
        method: 'POST',
        body: { registrationCode: messy, name: 'Normalized TV' },
      });
      assert.ok([200, 201].includes(reg.status));
      assert.equal(isDeviceRegistered(reg.data.device), true);
    });

    test('[T2-F7-02] Unknown/never-issued registrationCode returns 404 JSON', async () => {
      const reg = await client.json('/api/admin/devices/register', {
        method: 'POST',
        body: { registrationCode: 'ZZZZ99' },
      });
      assert.equal(reg.status, 404);
      assert.ok(reg.data?.error);
      await assertServerHealthy(client);
    });

    test('[T2-F7-03] Claiming an already-registered screen code returns 409 JSON', async () => {
      const devId = 'e2e-t2-f7-dup';
      const { registrationCode, regRes } = await registerScreenViaPlayer(client, devId, { name: 'First Claim' });
      assert.ok([200, 201].includes(regRes.status));
      const second = await client.json('/api/admin/devices/register', {
        method: 'POST',
        body: { registrationCode, name: 'Second Claim' },
      });
      assert.equal(second.status, 409);
      assert.ok(second.data?.error);
      await assertServerHealthy(client);
    });

    test('[T2-F7-04] Empty, whitespace-only, or missing registrationCode returns 400 JSON', async () => {
      for (const body of [{}, { registrationCode: '' }, { registrationCode: '   ' }]) {
        const res = await client.json('/api/admin/devices/register', { method: 'POST', body });
        assert.equal(res.status, 400);
      }
      await assertServerHealthy(client);
    });

    test('[T2-F7-05] Sending heartbeat from unregistered deviceId NEVER promotes registered to true', async () => {
      const devId = 'e2e-t2-f7-hb-noauto';
      await client.json(`/api/player/${devId}`, { withAuth: false });
      await client.json(`/api/devices/${devId}/heartbeat`, {
        method: 'POST',
        withAuth: false,
        body: { versionCode: 3, ramTotalMb: 2048 },
      });
      const after = await client.json(`/api/player/${devId}`, { withAuth: false });
      assert.equal(after.data.registered, false);
      assert.equal(after.data.playlist, null);
    });
  });

  // ==================== F8 Boundaries ====================
  describe('F8 — Device Controls Boundaries', () => {
    test('[T2-F8-01] Unknown device command returns 400 JSON', async () => {
      const devId = 'e2e-t2-f8-badcmd';
      await registerScreenViaPlayer(client, devId);
      const res = await client.json(`/api/admin/devices/${devId}/command`, {
        method: 'POST',
        body: { command: 'reboot-bios' },
      });
      assert.equal(res.status, 400);
      assert.ok(res.data?.error);
      await assertServerHealthy(client);
    });

    test('[T2-F8-02] Updating or commanding nonexistent device returns 404 (not 500)', async () => {
      const u = await client.json('/api/admin/devices/nonexistent-tv-404', {
        method: 'PUT',
        body: { name: 'Ghost' },
      });
      assert.equal(u.status, 404);
      const c = await client.json('/api/admin/devices/nonexistent-tv-404/command', {
        method: 'POST',
        body: { command: 'reload' },
      });
      assert.notEqual(c.status, 500);
      await assertServerHealthy(client);
    });

    test('[T2-F8-03] Out-of-bounds sound_display_settings clamped or rejected with 400, never 500', async () => {
      const devId = 'e2e-t2-f8-bounds';
      await registerScreenViaPlayer(client, devId);
      const r1 = await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: { sound_display_settings: { volume: -5, brightness: 999 } },
      });
      assert.ok([200, 400].includes(r1.status));
      if (r1.status === 200) {
        const sd = pickField(r1.data, 'sound_display_settings', 'soundDisplaySettings');
        assert.ok(sd.volume >= 0 && sd.volume <= 100);
        assert.ok(sd.brightness >= 0 && sd.brightness <= 100);
      }
      const r2 = await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: { sound_display_settings: { orientation: 'upside-down-99' } },
      });
      assert.ok([200, 400].includes(r2.status));
      await assertServerHealthy(client);
    });

    test('[T2-F8-04] Malformed working_hours returns 400 JSON or safe sanitization, never 500', async () => {
      const devId = 'e2e-t2-f8-hours';
      await registerScreenViaPlayer(client, devId);
      const res = await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: { working_hours: { enabled: true, start: '99:99', end: 'invalid', days: [99] } },
      });
      assert.ok([200, 400].includes(res.status));
      await assertServerHealthy(client);
    });

    test('[T2-F8-05] Unauthenticated device PUT and command return 401 JSON', async () => {
      const r1 = await client.json('/api/admin/devices/some-id', {
        method: 'PUT',
        withAuth: false,
        body: { name: 'Hack' },
      });
      const r2 = await client.json('/api/admin/devices/some-id/command', {
        method: 'POST',
        withAuth: false,
        body: { command: 'reload' },
      });
      assert.equal(r1.status, 401);
      assert.equal(r2.status, 401);
      await assertServerHealthy(client);
    });
  });

  // ==================== F9 Boundaries ====================
  describe('F9 — Telemetry Boundaries', () => {
    test('[T2-F9-01] Minimal legacy heartbeat { versionCode: 1 } returns 200 with safe defaults', async () => {
      const devId = 'e2e-t2-f9-legacy';
      const hb = await client.json(`/api/devices/${devId}/heartbeat`, {
        method: 'POST',
        withAuth: false,
        body: { versionCode: 1 },
      });
      assert.equal(hb.status, 200);
      const { devices } = await getDevicesList(client);
      const d = devices.find((x) => x.id === devId);
      assert.ok(d);
      assert.ok(Number(pickField(d, 'ramTotalMb', 'ram_total_mb') ?? 0) >= 0);
    });

    test('[T2-F9-02] Negative/non-numeric telemetry sanitized to >= 0 or rejected with 400, never 500', async () => {
      const devId = 'e2e-t2-f9-neg';
      const hb = await client.json(`/api/devices/${devId}/heartbeat`, {
        method: 'POST',
        withAuth: false,
        body: { ramTotalMb: -100, uptimeSec: 'abc' },
      });
      assert.ok([200, 400].includes(hb.status));
      if (hb.status === 200) {
        const { devices } = await getDevicesList(client);
        const d = devices.find((x) => x.id === devId);
        assert.ok(d, 'Device must appear in /api/admin/devices');
        assert.ok(Number(pickField(d, 'ramTotalMb', 'ram_total_mb')) >= 0);
        assert.ok(Number(pickField(d, 'uptimeSec', 'uptime_sec')) >= 0);
      }
      await assertServerHealthy(client);
    });

    test('[T2-F9-03] Empty JSON body {} on heartbeat handled cleanly without 500', async () => {
      const res = await client.json('/api/devices/e2e-t2-f9-empty/heartbeat', {
        method: 'POST',
        withAuth: false,
        body: {},
      });
      assert.ok([200, 400].includes(res.status));
      await assertServerHealthy(client);
    });

    test('[T2-F9-04] Oversized long string telemetry handled cleanly without 500', async () => {
      const longStr = 'HW-'.repeat(175);
      const res = await client.json('/api/devices/e2e-t2-f9-long/heartbeat', {
        method: 'POST',
        withAuth: false,
        body: { hardwareVersion: longStr, currentSlide: longStr },
      });
      assert.ok([200, 400].includes(res.status));
      await assertServerHealthy(client);
    });

    test('[T2-F9-05] Telemetry heartbeat from unpaired device updates telemetry while keeping registered=0', async () => {
      const devId = 'e2e-t2-f9-unpaired-hb';
      await client.json(`/api/player/${devId}`, { withAuth: false });
      await client.json(`/api/devices/${devId}/heartbeat`, {
        method: 'POST',
        withAuth: false,
        body: { ramTotalMb: 2048, hardwareVersion: 'UnpairedBox-1' },
      });
      const { devices } = await getDevicesList(client);
      const d = devices.find((x) => x.id === devId);
      assert.ok(d, 'Unpaired device must appear in /api/admin/devices');
      assert.equal(isDeviceRegistered(d), false);
      assert.equal(pickField(d, 'ramTotalMb', 'ram_total_mb'), 2048);
      assert.equal(pickField(d, 'hardwareVersion', 'hardware_version'), 'UnpairedBox-1');
    });
  });

  // ==================== F10 Boundaries ====================
  describe('F10 — Offline Alert Boundaries', () => {
    test('[T2-F10-01] Exact boundary: elapsed === threshold - 1ms sends 0 emails; elapsed === threshold sends 1 email', async () => {
      const devId = 'e2e-t2-f10-exact';
      await registerScreenViaPlayer(client, devId, { name: 'Boundary Alert TV' });
      try {
        await client.json(`/api/admin/devices/${devId}`, {
          method: 'PUT',
          body: { offline_alert_minutes: 5, offline_alert_email: 'exact@example.com' },
        });
        const hb = await client.json(`/api/devices/${devId}/heartbeat`, {
          method: 'POST',
          withAuth: false,
          body: { versionCode: 1 },
        });
        const t0 = hb.data.serverTime || Date.now();
        const beforeBoundary = await client.json('/api/admin/alerts/check', {
          method: 'POST',
          body: { now: t0 + 300_000 - 1 },
        });
        assert.equal(beforeBoundary.status, 200);
        assert.equal(getSentAlertCount(beforeBoundary), 0);

        const atBoundary = await client.json('/api/admin/alerts/check', {
          method: 'POST',
          body: { now: t0 + 300_000 },
        });
        assert.equal(atBoundary.status, 200);
        assert.equal(getSentAlertCount(atBoundary), 1);
      } finally {
        await client.json(`/api/admin/devices/${devId}`, { method: 'DELETE' });
      }
    });

    test('[T2-F10-02] Unregistered screen past offline_alert_minutes sends 0 emails', async () => {
      const devId = 'e2e-t2-f10-unreg';
      await client.json(`/api/player/${devId}`, { withAuth: false });
      try {
        await client.json(`/api/admin/devices/${devId}`, {
          method: 'PUT',
          body: { offline_alert_minutes: 1, offline_alert_email: 'unreg@example.com' },
        });
        const hb = await client.json(`/api/devices/${devId}/heartbeat`, {
          method: 'POST',
          withAuth: false,
          body: { versionCode: 1 },
        });
        const t0 = hb.data.serverTime || Date.now();
        const chk = await client.json('/api/admin/alerts/check', {
          method: 'POST',
          body: { now: t0 + 120_000 },
        });
        assert.equal(chk.status, 200);
        const matching = (chk.data?.sent || []).filter((m) => (m.to || m.email) === 'unreg@example.com');
        assert.equal(matching.length, 0);
      } finally {
        await client.json(`/api/admin/devices/${devId}`, { method: 'DELETE' });
      }
    });

    test('[T2-F10-03] Registered screen with offline_alert_minutes=0 or empty email sends 0 emails', async () => {
      const devId = 'e2e-t2-f10-zero';
      await registerScreenViaPlayer(client, devId, { name: 'Disabled Alert TV' });
      try {
        await client.json(`/api/admin/devices/${devId}`, {
          method: 'PUT',
          body: { offline_alert_minutes: 0, offline_alert_email: '' },
        });
        const hb = await client.json(`/api/devices/${devId}/heartbeat`, {
          method: 'POST',
          withAuth: false,
          body: { versionCode: 1 },
        });
        const t0 = hb.data.serverTime || Date.now();
        const chk = await client.json('/api/admin/alerts/check', {
          method: 'POST',
          body: { now: t0 + 600_000 },
        });
        assert.equal(chk.status, 200);
        assert.equal(getSentAlertCount(chk), 0);
      } finally {
        await client.json(`/api/admin/devices/${devId}`, { method: 'DELETE' });
      }
    });

    test('[T2-F10-04] Registered screen with last_seen=0 (never sent heartbeat) sends 0 spurious offline emails', async () => {
      const devId = 'e2e-t2-f10-never';
      await client.json('/api/admin/devices', { method: 'POST', body: { id: devId, name: 'Never Seen TV' } });
      try {
        await client.json(`/api/admin/devices/${devId}`, {
          method: 'PUT',
          body: { offline_alert_minutes: 1, offline_alert_email: 'never@example.com' },
        });
        const chk = await client.json('/api/admin/alerts/check', {
          method: 'POST',
          body: { now: Date.now() + 600_000 },
        });
        assert.equal(chk.status, 200);
        const matching = (chk.data?.sent || []).filter((m) => (m.to || m.email) === 'never@example.com');
        assert.equal(matching.length, 0);
      } finally {
        await client.json(`/api/admin/devices/${devId}`, { method: 'DELETE' });
      }
    });

    test('[T2-F10-05] Simulated email transport failure does not crash server and does not mark alert sent', async () => {
      const smtpSink = await createSmtpLoopbackSink({
        failure: { stage: 'rcpt', code: 550, message: '5.1.1 Simulated rejection' },
      });
      const failTarget = await startTarget({
        envOverrides: {
          ALERT_MAIL_TRANSPORT: 'smtp',
          SMTP_HOST: smtpSink.host,
          SMTP_PORT: String(smtpSink.port),
          SMTP_SECURE: 'false',
          SMTP_FROM: 'alerts@adtv.local',
        },
      });
      try {
        const fc = createApiClient(failTarget.baseUrl, failTarget);
        const loginRes = await fc.login(failTarget.adminUsername, failTarget.adminPassword);
        assert.equal(loginRes.status, 200);

        const devId = 'e2e-t2-f10-mailfail';
        await registerScreenViaPlayer(fc, devId, { name: 'Fail Mail TV' });
        await fc.json(`/api/admin/devices/${devId}`, {
          method: 'PUT',
          body: { offline_alert_minutes: 1, offline_alert_email: 'fail@example.com' },
        });
        const hb = await fc.json(`/api/devices/${devId}/heartbeat`, {
          method: 'POST',
          withAuth: false,
          body: { versionCode: 1 },
        });
        assert.equal(hb.status, 200);
        const t0 = hb.data.serverTime || Date.now();

        const chkFail = await fc.json('/api/admin/alerts/check', {
          method: 'POST',
          body: { now: t0 + 120_000 },
        });
        assert.equal(chkFail.status, 200);
        assert.equal(getSentAlertCount(chkFail), 0);
        assert.ok(Array.isArray(chkFail.data?.errors) && chkFail.data.errors.length >= 1, 'Expected SMTP failure in errors[]');
        assert.equal(smtpSink.messages.length, 0);

        // Recover SMTP sink and verify offline_alert_sent_at was NOT prematurely marked
        smtpSink.setFailure(null);
        const chkRecover = await fc.json('/api/admin/alerts/check', {
          method: 'POST',
          body: { now: t0 + 125_000 },
        });
        assert.equal(chkRecover.status, 200);
        assert.equal(getSentAlertCount(chkRecover), 1);
        assert.equal(smtpSink.messages.length, 1);
        await assertServerHealthy(fc);
      } finally {
        await failTarget.stop();
        await smtpSink.close();
      }
    });
  });

  // ==================== F11 Boundaries ====================
  describe('F11 — Emergency Contact Boundaries', () => {
    test('[T2-F11-01] Omitting emergency_contact yields safe default disabled object', async () => {
      const devId = 'e2e-t2-f11-default';
      await registerScreenViaPlayer(client, devId);
      const pl = await client.json(`/api/player/${devId}`, { withAuth: false });
      const ec = pl.data.emergencyContact ?? pl.data.device?.emergency_contact;
      assert.equal(ec.enabled, false);
      assert.equal(typeof ec.message, 'string');
    });

    test('[T2-F11-02] HTML/script-like characters in emergency_contact.message round-trip safely in JSON', async () => {
      const devId = 'e2e-t2-f11-xss';
      await registerScreenViaPlayer(client, devId);
      const msg = '<script>alert(1)</script> & Call 911';
      await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: { emergency_contact: { enabled: true, name: 'Sec', phone: '911', email: 's@e.c', message: msg } },
      });
      const pl = await client.json(`/api/player/${devId}`, { withAuth: false });
      const ec = pl.data.emergencyContact ?? pl.data.device?.emergency_contact;
      assert.equal(ec.message, msg);
    });

    test('[T2-F11-03] Long multi-line emergency_contact.message (1000+ chars) persists intact', async () => {
      const devId = 'e2e-t2-f11-long';
      await registerScreenViaPlayer(client, devId);
      const longMsg = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}: Contact IT Helpdesk x4000`).join('\n');
      assert.ok(longMsg.length > 1000);
      await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: { emergency_contact: { enabled: true, name: 'IT', phone: '4000', email: 'it@c.org', message: longMsg } },
      });
      const pl = await client.json(`/api/player/${devId}`, { withAuth: false });
      const ec = pl.data.emergencyContact ?? pl.data.device?.emergency_contact;
      assert.equal(ec.message, longMsg);
    });

    test('[T2-F11-04] Malformed emergency_contact type returns 400 JSON or safely sanitizes to disabled object, never 500', async () => {
      const devId = 'e2e-t2-f11-bad';
      await registerScreenViaPlayer(client, devId);
      const res = await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: { emergency_contact: 'not-an-object' },
      });
      assert.ok([200, 400].includes(res.status), `Expected 200 or 400, got ${res.status}`);
      if (res.status === 200) {
        const pl = await client.json(`/api/player/${devId}`, { withAuth: false });
        assert.equal(pl.status, 200);
        const ec = pl.data.emergencyContact ?? pl.data.device?.emergency_contact;
        assert.ok(ec && typeof ec === 'object' && !Array.isArray(ec), 'Sanitized emergency_contact must be an object');
        assert.equal(ec.enabled, false);
      } else {
        assert.ok(res.data?.error);
      }
      await assertServerHealthy(client);
    });

    test('[T2-F11-05] Unpaired screen returns emergencyContact.enabled === false cleanly', async () => {
      const res = await client.json('/api/player/e2e-t2-f11-unpaired', { withAuth: false });
      assert.equal(res.status, 200);
      const ec = res.data.emergencyContact ?? res.data.device?.emergency_contact;
      assert.equal(ec.enabled, false);
    });
  });

  // ==================== F12 Boundaries ====================
  describe('F12 — Unpaired TV UI & Registration Code Boundaries', () => {
    test('[T2-F12-01] 10 concurrent GET /api/player/:id requests produce 10 distinct registrationCodes', async () => {
      const calls = Array.from({ length: 10 }, (_, i) =>
        client.json(`/api/player/e2e-t2-f12-conc-${i}`, { withAuth: false })
      );
      const results = await Promise.all(calls);
      const codes = results.map((r) => {
        assert.equal(r.status, 200);
        return r.data.registrationCode;
      });
      assert.equal(new Set(codes).size, 10, 'All 10 concurrent registration codes must be unique');
    });

    test('[T2-F12-02] Special/URL-encoded characters in deviceId do not cause 500', async () => {
      const res = await client.json('/api/player/tv%20lobby%231', { withAuth: false });
      assert.ok([200, 400].includes(res.status));
      await assertServerHealthy(client);
    });

    test('[T2-F12-03] Unpaired screen calling /revision receives registered=false and playlistId=null', async () => {
      const devId = 'e2e-t2-f12-rev-unpaired';
      await client.json(`/api/player/${devId}`, { withAuth: false });
      const rev = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
      assert.equal(rev.status, 200);
      assert.equal(rev.data.registered, false);
      assert.equal(rev.data.playlistId, null);
    });

    test('[T2-F12-04] APK onRegistrationStateChanged(false, "") edge case handled safely in Kotlin contract', async () => {
      const mainActivity = await readKotlinFile(target, 'MainActivity.kt');
      const onRegBody = extractKotlinFunctionBody(mainActivity, 'onRegistrationStateChanged');
      assert.ok(onRegBody, 'MainActivity.kt must define fun onRegistrationStateChanged');
      assert.match(onRegBody, /if\s*\(\s*registrationCode\.isNotBlank\(\)\s*\)/);
      assert.match(onRegBody, /KioskPrefs\.setRegistrationCode/);
      assert.match(onRegBody, /PairingStateMachine\.onRegistrationBridgeUpdate/);

      const sm = await readKotlinFile(target, 'logic/PairingStateMachine.kt');
      const bridgeBody = extractKotlinFunctionBody(sm, 'onRegistrationBridgeUpdate');
      assert.ok(bridgeBody, 'PairingStateMachine.kt must define fun onRegistrationBridgeUpdate');
      assert.match(bridgeBody, /\.ifEmpty\s*\{\s*state\.registrationCode\s*\}/);

      const fmtBody = extractKotlinFunctionBody(sm, 'formatCodeForDisplay');
      assert.ok(fmtBody, 'PairingStateMachine.kt must define fun formatCodeForDisplay');
      assert.match(fmtBody, /if\s*\(\s*clean\.isEmpty\(\)\s*\)\s*return\s+"------"/);

      const overlay = await readKotlinFile(target, 'UnpairedOverlayView.kt');
      const renderBody = extractKotlinFunctionBody(overlay, 'render');
      assert.ok(renderBody, 'UnpairedOverlayView.kt must define fun render');
      assert.match(renderBody, /state\.registrationCode\.isBlank\(\)/);
      assert.match(renderBody, /PairingStateMachine\.formatCodeForDisplay\s*\(\s*state\.registrationCode\s*\)/);

      const smTest = await readKotlinFile(target, 'PairingStateMachineTest.kt', { test: true });
      assert.match(smTest, /formatCodeForDisplay\s*\(\s*"\s+"\s*\)/);
      assert.match(smTest, /"------"/);
    });

    test('[T2-F12-05] Unpaired screen losing connectivity before claim never auto-registers on server', async () => {
      const devId = 'e2e-t2-f12-offline-stay';
      const p1 = await client.json(`/api/player/${devId}`, { withAuth: false });
      assert.equal(p1.data.registered, false);
      const { devices } = await getDevicesList(client);
      const d = devices.find((x) => x.id === devId);
      assert.ok(d, 'Expected unpaired device in /api/admin/devices');
      assert.equal(isDeviceRegistered(d), false);
    });
  });

  // ==================== F13 Boundaries ====================
  describe('F13 — GitHub Pages Config Boundaries', () => {
    test('[T2-F13-01] UrlNormalizer.kt, BuildConfig, and docs/config.json strip trailing slashes and block unsafe schemes/query', async () => {
      const paths = getArtifactPaths(target);
      const repoCfg = await readJsonFile(paths.docsConfigPath);
      assert.match(String(repoCfg.serverUrl), /^https:\/\/.+/);
      assert.match(String(repoCfg.fallbackServerUrl), /^https:\/\/.+/);

      const gradle = await fs.readFile(paths.tvApkBuildGradlePath, 'utf8');
      assert.ok(gradle.includes(repoCfg.serverUrl), 'build.gradle.kts DEFAULT_SERVER_URL must match docs/config.json serverUrl');
      if (fileExists(paths.tvApkBuildConfigPath)) {
        const buildCfg = await fs.readFile(paths.tvApkBuildConfigPath, 'utf8');
        assert.ok(buildCfg.includes(`DEFAULT_SERVER_URL = "${repoCfg.serverUrl}"`));
      }

      const normalizer = await readKotlinFile(target, 'logic/UrlNormalizer.kt');
      const normBody = extractKotlinFunctionBody(normalizer, 'normalizeBaseUrl');
      assert.ok(normBody, 'UrlNormalizer.kt must define normalizeBaseUrl');
      assert.match(normBody, /scheme\s*!=\s*"http"\s*&&\s*scheme\s*!=\s*"https"/);
      assert.match(normBody, /host\.isBlank\(\)/);
      assert.match(normBody, /trimEnd\s*\(\s*'\/'\s*\)/);
      assert.match(normBody, /0x20/);
      assert.match(normBody, /\$scheme:\/\/\$authority\$cleanPath/);

      const apiBody = extractKotlinFunctionBody(normalizer, 'buildApiUrl');
      const playerBody = extractKotlinFunctionBody(normalizer, 'buildPlayerUrl');
      assert.ok(apiBody && playerBody, 'UrlNormalizer.kt must define buildApiUrl and buildPlayerUrl');
      assert.match(apiBody, /normalizeBaseUrl/);
      assert.match(playerBody, /normalizeBaseUrl/);

      const normTest = await readKotlinFile(target, 'UrlNormalizerTest.kt', { test: true });
      assert.ok(normTest.includes('https://adtv-system-pnd.vercel.app///'));
      assert.ok(normTest.includes('javascript:alert(1)'));
      assert.ok(normTest.includes('ftp://files.example.com'));
      assert.match(normTest, /buildApiUrl/);
      assert.match(normTest, /buildPlayerUrl/);

      const gradleRes = await runGradleUnitTestsOnce(target);
      if (gradleRes.executed) {
        assert.equal(gradleRes.passed, true, `Gradle unit tests failed:\n${gradleRes.output}`);
      }
    });

    test('[T2-F13-02] ServerConfigLoader.kt, KioskPrefs.kt, and UrlNormalizer.kt enforce 6-level fallback to DEFAULT_SERVER_URL', async () => {
      const loader = await readKotlinFile(target, 'ServerConfigLoader.kt');
      const fetchBody = extractKotlinFunctionBody(loader, 'fetchRemoteConfig');
      const loadBody = extractKotlinFunctionBody(loader, 'loadBlocking');
      assert.ok(fetchBody && loadBody, 'ServerConfigLoader.kt must define fetchRemoteConfig and loadBlocking');
      assert.match(fetchBody, /responseCode\s*!in\s*200\.\.299/);
      assert.match(fetchBody, /return\s+null/);
      assert.match(fetchBody, /catch\s*\(/);
      assert.match(loadBody, /BuildConfig\.CONFIG_URL/);
      assert.match(loadBody, /KioskPrefs\.resolveServerUrl\s*\(/);

      const prefs = await readKotlinFile(target, 'KioskPrefs.kt');
      const prefsResolveBody = extractKotlinFunctionBody(prefs, 'resolveServerUrl');
      assert.ok(prefsResolveBody, 'KioskPrefs.kt must define resolveServerUrl');
      assert.match(prefsResolveBody, /UrlNormalizer\.resolveServerUrl\s*\(/);
      assert.match(prefsResolveBody, /BuildConfig\.DEFAULT_SERVER_URL/);

      const normalizer = await readKotlinFile(target, 'logic/UrlNormalizer.kt');
      const normResolveBody = extractKotlinFunctionBody(normalizer, 'resolveServerUrl');
      assert.ok(normResolveBody, 'UrlNormalizer.kt must define resolveServerUrl');
      for (const src of [
        'MANUAL_OVERRIDE',
        'REMOTE_CONFIG',
        'REMOTE_FALLBACK',
        'CACHED_CONFIG',
        'CACHED_FALLBACK',
        'BUILT_IN_DEFAULT',
      ]) {
        assert.ok(normResolveBody.includes(`ServerUrlSource.${src}`), `resolveServerUrl must handle ${src}`);
      }

      const normTest = await readKotlinFile(target, 'UrlNormalizerTest.kt', { test: true });
      for (const src of [
        'MANUAL_OVERRIDE',
        'REMOTE_CONFIG',
        'REMOTE_FALLBACK',
        'CACHED_CONFIG',
        'CACHED_FALLBACK',
        'BUILT_IN_DEFAULT',
      ]) {
        assert.ok(normTest.includes(`ServerUrlSource.${src}`), `UrlNormalizerTest.kt must assert ${src}`);
      }
    });

    test('[T2-F13-03] ConfigParser.kt and docs/index.html handle malformed/empty JSON without crashing', async () => {
      const paths = getArtifactPaths(target);
      const parser = await readKotlinFile(target, 'logic/ConfigParser.kt');
      const parseBody = extractKotlinFunctionBody(parser, 'parseRemoteConfig');
      assert.ok(parseBody, 'ConfigParser.kt must define parseRemoteConfig');
      assert.match(parseBody, /isNullOrBlank\(\)/);
      assert.match(parseBody, /JSONObject\s*\(/);
      assert.match(parseBody, /catch\s*\(/);
      assert.match(parseBody, /return\s+null|\bnull\b/);

      const parserTest = await readKotlinFile(target, 'ConfigParserTest.kt', { test: true });
      assert.match(parserTest, /parseRemoteConfig\s*\(\s*null\s*\)/);
      assert.match(parserTest, /parseRemoteConfig\s*\(\s*""\s*\)/);
      assert.ok(parserTest.includes('{not-json'));

      assert.equal(fileExists(paths.docsHtmlPath), true, 'docs/index.html must exist');
      const html = await fs.readFile(paths.docsHtmlPath, 'utf8');
      assert.match(html, /fetch\s*\(\s*['"]\.\/config\.json['"]/);
      assert.match(html, /no-store/);
      assert.match(html, /!res\.ok/);
      assert.match(html, /\.catch\s*\(/);
      assert.ok(html.includes('config-preview'));
    });

    test('[T2-F13-04] ConfigParser.kt retains valid fallbackServerUrl when serverUrl invalid and deploy-pages.yml publishes docs/', async () => {
      const paths = getArtifactPaths(target);
      const parser = await readKotlinFile(target, 'logic/ConfigParser.kt');
      const parseBody = extractKotlinFunctionBody(parser, 'parseRemoteConfig');
      assert.ok(parseBody, 'ConfigParser.kt must define parseRemoteConfig');
      assert.match(parseBody, /UrlNormalizer\.normalizeBaseUrl/);
      assert.match(parseBody, /if\s*\(\s*primary\s*==\s*null\s*&&\s*fallback\s*==\s*null\s*\)\s*\{?\s*return\s+null/);

      const parserTest = await readKotlinFile(target, 'ConfigParserTest.kt', { test: true });
      assert.ok(parserTest.includes('javascript:void(0)'));
      assert.ok(parserTest.includes('https://adtv-system-pnd.vercel.app'));
      assert.ok(parserTest.includes('ftp://bad'));

      const yml = await fs.readFile(paths.deployWorkflowPath, 'utf8');
      assert.match(yml, /upload-pages-artifact/);
      assert.match(yml, /path:\s*['"]?docs['"]?/);
      assert.match(yml, /deploy-pages/);

      const cfg = await readJsonFile(paths.docsConfigPath);
      assert.match(String(cfg.serverUrl), /^https:\/\/.+/);
      assert.match(String(cfg.fallbackServerUrl), /^https:\/\/.+/);
    });

    test('[T2-F13-05] ADTV_SERVER_URL env override in build.gradle.kts preserves default URL when unset', async () => {
      const paths = getArtifactPaths(target);
      assert.equal(fileExists(paths.tvApkBuildGradlePath), true);
      const gradle = await fs.readFile(paths.tvApkBuildGradlePath, 'utf8');
      assert.match(gradle, /ADTV_SERVER_URL/);
      assert.ok(gradle.includes('https://adtv-system-pnd.vercel.app/'));
    });
  });
});
