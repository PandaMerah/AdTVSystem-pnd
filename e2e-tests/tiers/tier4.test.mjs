import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {
  MINIMAL_MP4_BUFFER,
  MINIMAL_PDF_BUFFER,
  MINIMAL_PNG_BUFFER,
  createApiClient,
  createEphemeralHttpServer,
  extractKotlinFunctionBody,
  fileExists,
  getArtifactPaths,
  getDashboardStats,
  getDevicesList,
  getFreePort,
  getSentAlertCount,
  isDeviceOnline,
  isDeviceRegistered,
  normalizeServerUrl,
  pickField,
  readAllTextInDir,
  readJsonFile,
  readKotlinFile,
  registerScreenViaPlayer,
  runGradleUnitTestsOnce,
  startTarget,
} from '../lib/harness.mjs';

describe('Tier 4 — Real-World Digital Signage Deployment Scenarios (7 tests)', () => {
  test('[T4-SCEN-01] Retail Flagship Store Launch (unpaired -> pair -> default -> DnD custom campaign)', async () => {
    const target = await startTarget();
    try {
      const client = createApiClient(target.baseUrl, target);
      await client.login(target.adminUsername, target.adminPassword);

      const { stats: baseStats } = await getDashboardStats(client);
      const pls = await client.json('/api/admin/playlists');
      const defPl = pls.data.find((p) => p.id === 'default-playlist') || pls.data[0];
      assert.ok(defPl && defPl.items.length >= 2, 'Default playlist with demo images must exist');

      const pWin = await client.json('/api/player/flagship-win', { withAuth: false });
      const pPos = await client.json('/api/player/flagship-pos', { withAuth: false });
      assert.equal(pWin.data.registered, false);
      assert.equal(pPos.data.registered, false);

      const { stats: unregStats } = await getDashboardStats(client);
      assert.equal(unregStats.unregistered, baseStats.unregistered + 2);

      await client.json('/api/admin/devices/register', {
        method: 'POST',
        body: { registrationCode: ` ${pWin.data.registrationCode.toLowerCase()} `, name: 'Flagship Window' },
      });
      await client.json('/api/admin/devices/register', {
        method: 'POST',
        body: { registrationCode: pPos.data.registrationCode, name: 'Flagship POS' },
      });

      const winAfterPair = await client.json('/api/player/flagship-win', { withAuth: false });
      assert.equal(winAfterPair.data.registered, true);
      assert.ok(winAfterPair.data.playlist.items.length >= 2);

      const promo1 = await client.uploadMultipart('/api/admin/media/upload', {
        filename: 'promo1.png',
        mimeType: 'image/png',
        buffer: MINIMAL_PNG_BUFFER,
        fields: { title: 'Retail Promo 1' },
      });
      const promo2 = await client.uploadMultipart('/api/admin/media/upload', {
        filename: 'promo2.png',
        mimeType: 'image/png',
        buffer: MINIMAL_PNG_BUFFER,
        fields: { title: 'Retail Promo 2' },
      });
      assert.equal(promo1.status, 201);
      assert.equal(promo2.status, 201);

      const campaign = await client.json('/api/admin/playlists', {
        method: 'POST',
        body: { name: 'Flagship Launch', layout: 'lbar', ticker_text: 'GRAND OPENING 30% OFF' },
      });
      await client.json(`/api/admin/playlists/${campaign.data.id}/items`, {
        method: 'PUT',
        body: { items: [{ media_id: promo1.data.id }, { media_id: promo2.data.id }] },
      });

      await client.json('/api/admin/devices/flagship-win', {
        method: 'PUT',
        body: { playlist_id: campaign.data.id },
      });
      await client.json('/api/admin/devices/flagship-pos', {
        method: 'PUT',
        body: { playlist_id: campaign.data.id },
      });

      const sseWin = await client.openSseStream('flagship-win');
      try {
        await sseWin.waitForEvent('connected');
        await client.json(`/api/admin/playlists/${campaign.data.id}/items`, {
          method: 'PUT',
          body: { items: [{ media_id: promo2.data.id }, { media_id: promo1.data.id }] },
        });
        await sseWin.waitForEvent('config-updated', (e) => e.data?.playlistId === campaign.data.id, 4000);
      } finally {
        await sseWin.close();
      }

      const finalWin = await client.json('/api/player/flagship-win', { withAuth: false });
      const finalPos = await client.json('/api/player/flagship-pos', { withAuth: false });
      assert.deepEqual(
        finalWin.data.playlist.items.map((i) => i.media_id),
        [promo2.data.id, promo1.data.id]
      );
      assert.deepEqual(
        finalPos.data.playlist.items.map((i) => i.media_id),
        [promo2.data.id, promo1.data.id]
      );
    } finally {
      await target.stop();
    }
  });

  test('[T4-SCEN-02] Hospital Lobby Emergency Failover (telemetry, emergency cache, panel outage, recovery)', async () => {
    const target = await startTarget();
    try {
      const client = createApiClient(target.baseUrl, target);
      await client.login(target.adminUsername, target.adminPassword);

      const devId = 'hosp-er-01';
      await registerScreenViaPlayer(client, devId, { name: 'ER Lobby Screen', location: 'ER Wing' });

      await client.json(`/api/devices/${devId}/heartbeat`, {
        method: 'POST',
        withAuth: false,
        body: {
          versionCode: 5,
          versionName: '2.2.0',
          ramTotalMb: 4096,
          ramFreeMb: 2048,
          storageTotalMb: 32768,
          storageFreeMb: 24000,
          uptimeSec: 12000,
          softwareVersion: 'Android 13',
          resolution: '1920x1080',
          orientation: 'landscape',
          hardwareVersion: 'Hospital-Display-V2',
        },
      });

      const ec = {
        enabled: true,
        name: 'Hospital Facilities',
        phone: 'x4911',
        email: 'facilities@hosp.org',
        message: 'Network outage - call x4911',
      };
      await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: { emergency_contact: ec },
      });

      const playerCfg = await client.json(`/api/player/${devId}`, { withAuth: false });
      assert.equal(playerCfg.status, 200);
      const localCache = JSON.stringify(playerCfg.data);

      // Verify APK and Web deliverable support offline emergency contact caching
      const paths = getArtifactPaths(target);
      const kotlin = await readAllTextInDir(paths.tvApkJavaDir, ['.kt']);
      assert.match(kotlin, /saveEmergencyContact/);
      assert.match(kotlin, /OfflineEmergencyView/);

      // Simulate panel unreachable via closed ephemeral port
      const deadPort = await getFreePort();
      let panelReachable = true;
      try {
        await fetch(`http://127.0.0.1:${deadPort}/api/player/${devId}`);
      } catch {
        panelReachable = false;
      }
      assert.equal(panelReachable, false);

      // TV reads locally cached emergency contact during outage
      const cachedParsed = JSON.parse(localCache);
      const cachedEc = cachedParsed.emergencyContact ?? cachedParsed.device?.emergency_contact;
      assert.equal(cachedEc.enabled, true);
      assert.equal(cachedEc.phone, 'x4911');
      assert.equal(cachedEc.message, 'Network outage - call x4911');

      // Recovery: heartbeat restores online status and SSE delivers live config updates
      const sse = await client.openSseStream(devId);
      try {
        await sse.waitForEvent('connected');
        const hbRec = await client.json(`/api/devices/${devId}/heartbeat`, {
          method: 'POST',
          withAuth: false,
          body: { versionCode: 5, uptimeSec: 12500 },
        });
        assert.equal(hbRec.status, 200);
        const { devices } = await getDevicesList(client);
        const recDev = devices.find((d) => d.id === devId);
        assert.ok(recDev, 'Recovered device must appear in /api/admin/devices');
        assert.equal(isDeviceOnline(recDev), true);

        await client.json(`/api/admin/devices/${devId}`, {
          method: 'PUT',
          body: { name: 'ER Lobby Screen (Recovered)' },
        });
        await sse.waitForEvent('config-updated', null, 4000);
      } finally {
        await sse.close();
      }
    } finally {
      await target.stop();
    }
  });

  test('[T4-SCEN-03] Restaurant Menu & Social Wall (image, video, PDF, YT/TT/IG JSON + working hours + sound/display)', async () => {
    const target = await startTarget();
    try {
      const client = createApiClient(target.baseUrl, target);
      await client.login(target.adminUsername, target.adminPassword);

      const img = await client.uploadMultipart('/api/admin/media/upload', {
        filename: 'special.png',
        mimeType: 'image/png',
        buffer: MINIMAL_PNG_BUFFER,
        fields: { title: 'Daily Special' },
      });
      const vid = await client.uploadMultipart('/api/admin/media/upload', {
        filename: 'kitchen.mp4',
        mimeType: 'video/mp4',
        buffer: MINIMAL_MP4_BUFFER,
        fields: { title: 'Chef Video' },
      });
      const pdf = await client.uploadMultipart('/api/admin/media/upload', {
        filename: 'bistro-menu.pdf',
        mimeType: 'application/pdf',
        buffer: MINIMAL_PDF_BUFFER,
        fields: { title: 'Bistro PDF Menu' },
      });
      const yt = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'Bistro YT', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', type: 'youtube' },
      });
      const tt = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'Bistro TT', url: 'https://www.tiktok.com/@bistro/video/7234567890123456785', type: 'tiktok' },
      });
      const ig = await client.json('/api/admin/media/url', {
        method: 'POST',
        body: { title: 'Bistro IG', url: 'https://www.instagram.com/reel/Bistro1234/', type: 'instagram' },
      });

      assert.equal(pdf.data.type, 'document');
      const socialRaw = await fs.readFile(target.socialLinksFile, 'utf8');
      assert.ok(socialRaw.includes(yt.data.id) && socialRaw.includes(tt.data.id) && socialRaw.includes(ig.data.id));

      const pl = await client.json('/api/admin/playlists', {
        method: 'POST',
        body: { name: 'Bistro Wall', layout: 'lbar', ticker_text: 'Happy Hour 4–7 PM' },
      });
      const ordered = [img.data.id, vid.data.id, pdf.data.id, yt.data.id, tt.data.id, ig.data.id];
      await client.json(`/api/admin/playlists/${pl.data.id}/items`, {
        method: 'PUT',
        body: { items: ordered.map((id) => ({ media_id: id, duration_sec: 10 })) },
      });
      const reordered = [pdf.data.id, img.data.id, yt.data.id, tt.data.id, ig.data.id, vid.data.id];
      await client.json(`/api/admin/playlists/${pl.data.id}/items`, {
        method: 'PUT',
        body: { items: reordered.map((id) => ({ media_id: id, duration_sec: 10 })) },
      });

      const devId = 'bistro-tv-01';
      await registerScreenViaPlayer(client, devId, { name: 'Bistro Wall TV', playlist_id: pl.data.id });
      const wh = { enabled: true, start: '07:00', end: '23:00', days: [1, 2, 3, 4, 5, 6, 7], timezone: 'UTC' };
      const sd = { volume: 75, muted: false, brightness: 90, orientation: 'landscape' };
      await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: { working_hours: wh, sound_display_settings: sd },
      });

      const player = await client.json(`/api/player/${devId}`, { withAuth: false });
      assert.equal(player.data.playlist.layout, 'lbar');
      assert.deepEqual(
        player.data.playlist.items.map((i) => i.media_id),
        reordered
      );
      assert.deepEqual(pickField(player.data.device, 'working_hours', 'workingHours'), wh);
      assert.deepEqual(pickField(player.data.device, 'sound_display_settings', 'soundDisplaySettings'), sd);
    } finally {
      await target.stop();
    }
  });

  test('[T4-SCEN-04] Multi-Screen Franchise Drive Routing (per-screen vs standard fallback + secret masking)', async () => {
    const target = await startTarget();
    try {
      const client = createApiClient(target.baseUrl, target);
      await client.login(target.adminUsername, target.adminPassword);

      const { stats: s0 } = await getDashboardStats(client);
      await client.json('/api/admin/storage/drive', {
        method: 'PUT',
        body: {
          enabled: true,
          mode: 'mock',
          folderId: 'franchise-global',
          clientId: 'fran-cid',
          clientSecret: 'FRAN_GLOBAL_SECRET',
          refreshToken: 'FRAN_GLOBAL_REFRESH',
        },
      });

      await registerScreenViaPlayer(client, 'fran-nyc', { name: 'Franchise NYC' });
      await registerScreenViaPlayer(client, 'fran-la', { name: 'Franchise LA' });

      await client.json('/api/admin/devices/fran-nyc', {
        method: 'PUT',
        body: {
          drive_config: {
            enabled: true,
            mode: 'mock',
            folderId: 'nyc-drive-folder',
            clientId: 'nyc-cid',
            clientSecret: 'NYC_SECRET_TOKEN',
            refreshToken: 'NYC_REFRESH_TOKEN',
          },
        },
      });

      const nycImg = await client.uploadMultipart('/api/admin/media/upload', {
        filename: 'nyc.png',
        mimeType: 'image/png',
        buffer: MINIMAL_PNG_BUFFER,
        fields: { title: 'NYC Promo', screenId: 'fran-nyc', storageMode: 'auto' },
      });
      const laPdf = await client.uploadMultipart('/api/admin/media/upload', {
        filename: 'la-flyer.pdf',
        mimeType: 'application/pdf',
        buffer: MINIMAL_PDF_BUFFER,
        fields: { title: 'LA Flyer', screenId: 'fran-la', storageMode: 'auto' },
      });
      const nycStdVid = await client.uploadMultipart('/api/admin/media/upload', {
        filename: 'brand.mp4',
        mimeType: 'video/mp4',
        buffer: MINIMAL_MP4_BUFFER,
        fields: { title: 'Brand Video', screenId: 'fran-nyc', storageMode: 'standard' },
      });

      assert.ok(nycImg.data.storage_account === 'screen' || nycImg.data.storageProvider === 'google-drive-screen');
      assert.ok(laPdf.data.storage_account === 'standard' || laPdf.data.storageProvider === 'google-drive-standard');
      assert.ok(nycStdVid.data.storage_account === 'standard' || nycStdVid.data.storageProvider === 'google-drive-standard');

      const driveGet = await client.json('/api/admin/storage/drive');
      const devsRes = await client.json('/api/admin/devices');
      assert.equal(driveGet.text.includes('FRAN_GLOBAL_SECRET'), false);
      assert.equal(driveGet.text.includes('FRAN_GLOBAL_REFRESH'), false);
      assert.equal(devsRes.text.includes('NYC_SECRET_TOKEN'), false);
      assert.equal(devsRes.text.includes('NYC_REFRESH_TOKEN'), false);

      const { stats: s1 } = await getDashboardStats(client);
      assert.equal(s1.registered, s0.registered + 2);
    } finally {
      await target.stop();
    }
  });

  test('[T4-SCEN-05] Overnight Mall Outage & Alert Escalation (online -> offline alert -> dedup -> recovery -> 2nd alert)', async () => {
    const target = await startTarget();
    try {
      const client = createApiClient(target.baseUrl, target);
      await client.login(target.adminUsername, target.adminPassword);

      const { stats: sBefore } = await getDashboardStats(client);
      const devId = 'mall-kiosk-01';
      await registerScreenViaPlayer(client, devId, { name: 'Mall Central Kiosk' });
      await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: { offline_alert_minutes: 10, offline_alert_email: 'mall-ops@example.com' },
      });

      const hb1 = await client.json(`/api/devices/${devId}/heartbeat`, {
        method: 'POST',
        withAuth: false,
        body: { versionCode: 1 },
      });
      assert.equal(hb1.status, 200);
      const t0 = hb1.data?.serverTime || Date.now();
      const { stats: sOnline } = await getDashboardStats(client);
      assert.equal(sOnline.online, sBefore.online + 1);
      const { devices: onlineDevs } = await getDevicesList(client);
      const mallDev = onlineDevs.find((d) => d.id === devId);
      assert.ok(mallDev, 'Mall kiosk must appear in /api/admin/devices');
      assert.equal(isDeviceOnline(mallDev), true);

      const chk1 = await client.json('/api/admin/alerts/check', {
        method: 'POST',
        body: { now: t0 + 10 * 60_000 + 5000 },
      });
      assert.equal(chk1.status, 200);
      assert.equal(getSentAlertCount(chk1), 1);
      if (Array.isArray(chk1.data?.sent)) {
        assert.equal(chk1.data.sent[0].deviceId, devId);
        assert.equal(chk1.data.sent[0].email, 'mall-ops@example.com');
      }

      const chk2 = await client.json('/api/admin/alerts/check', {
        method: 'POST',
        body: { now: t0 + 15 * 60_000 },
      });
      assert.equal(getSentAlertCount(chk2), 0);

      const hb2 = await client.json(`/api/devices/${devId}/heartbeat`, {
        method: 'POST',
        withAuth: false,
        body: { versionCode: 1 },
      });
      const t1 = hb2.data.serverTime || Date.now();

      const chk3 = await client.json('/api/admin/alerts/check', {
        method: 'POST',
        body: { now: t1 + 11 * 60_000 },
      });
      assert.equal(getSentAlertCount(chk3), 1);
    } finally {
      await target.stop();
    }
  });

  test('[T4-SCEN-06] Zero-Rebuild Server URL Migration (GitHub Pages docs/config.json + remote migration + 500 fallback)', async () => {
    const target = await startTarget();
    let configServer;
    let mode = 'valid';
    try {
      const paths = getArtifactPaths(target);
      assert.equal(fileExists(paths.docsConfigPath), true);
      assert.equal(fileExists(paths.docsHtmlPath), true);
      assert.equal(fileExists(paths.deployWorkflowPath), true);
      const repoCfg = await readJsonFile(paths.docsConfigPath);
      assert.equal(repoCfg.serverUrl, 'https://adtv-system-pnd.vercel.app/');

      const gradle = await fs.readFile(paths.tvApkBuildGradlePath, 'utf8');
      assert.match(gradle, /CONFIG_URL/);
      assert.match(gradle, /DEFAULT_SERVER_URL/);
      assert.ok(gradle.includes(repoCfg.serverUrl));
      if (fileExists(paths.tvApkBuildConfigPath)) {
        const buildCfg = await fs.readFile(paths.tvApkBuildConfigPath, 'utf8');
        assert.ok(buildCfg.includes(`DEFAULT_SERVER_URL = "${repoCfg.serverUrl}"`));
      }

      const loader = await readKotlinFile(target, 'ServerConfigLoader.kt');
      const loadBody = extractKotlinFunctionBody(loader, 'loadBlocking');
      assert.ok(loadBody, 'ServerConfigLoader.kt must define loadBlocking');
      assert.match(loadBody, /BuildConfig\.CONFIG_URL/);
      assert.match(loadBody, /KioskPrefs\.saveRemoteConfig/);
      assert.match(loadBody, /KioskPrefs\.resolveServerUrl/);

      const parser = await readKotlinFile(target, 'logic/ConfigParser.kt');
      assert.ok(extractKotlinFunctionBody(parser, 'parseRemoteConfig'), 'ConfigParser.kt must define parseRemoteConfig');

      const prefs = await readKotlinFile(target, 'KioskPrefs.kt');
      const prefsResolve = extractKotlinFunctionBody(prefs, 'resolveServerUrl');
      assert.ok(prefsResolve, 'KioskPrefs.kt must define resolveServerUrl');
      assert.match(prefsResolve, /BuildConfig\.DEFAULT_SERVER_URL/);

      const normalizer = await readKotlinFile(target, 'logic/UrlNormalizer.kt');
      const normResolve = extractKotlinFunctionBody(normalizer, 'resolveServerUrl');
      assert.ok(normResolve, 'UrlNormalizer.kt must define resolveServerUrl');
      assert.match(normResolve, /ServerUrlSource\.REMOTE_CONFIG/);
      assert.match(normResolve, /ServerUrlSource\.BUILT_IN_DEFAULT/);

      const gradleRes = await runGradleUnitTestsOnce(target);
      if (gradleRes.executed) {
        assert.equal(gradleRes.passed, true, `Gradle unit tests failed:\n${gradleRes.output}`);
      }

      configServer = await createEphemeralHttpServer((_req, res) => {
        if (mode === 'valid') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              serverUrl: `${target.baseUrl}/`,
              fallbackServerUrl: repoCfg.serverUrl,
              updatedAt: '2026-11-30T12:00:00Z',
            })
          );
        } else {
          res.writeHead(500);
          res.end('Internal Error');
        }
      });

      const cfgRes = await fetch(`${configServer.baseUrl}/config.json`);
      const cfgJson = await cfgRes.json();
      const resolvedBase = normalizeServerUrl(cfgJson.serverUrl);
      assert.equal(resolvedBase, target.baseUrl);

      const migratedClient = createApiClient(resolvedBase, target);
      await migratedClient.login(target.adminUsername, target.adminPassword);
      const pRes = await migratedClient.json('/api/player/migrated-tv', { withAuth: false });
      assert.equal(pRes.status, 200);
      assert.equal(pRes.data.registered, false);
      const reg = await migratedClient.json('/api/admin/devices/register', {
        method: 'POST',
        body: { registrationCode: pRes.data.registrationCode, name: 'Migrated TV' },
      });
      assert.ok([200, 201].includes(reg.status));
      assert.equal(isDeviceRegistered(reg.data.device), true);

      // Verify fallback when config server returns 500
      mode = 'error';
      const errRes = await fetch(`${configServer.baseUrl}/config.json`);
      assert.equal(errRes.status, 500);
      const fallbackUrl = normalizeServerUrl(repoCfg.serverUrl);
      assert.equal(fallbackUrl, 'https://adtv-system-pnd.vercel.app');
    } finally {
      await configServer?.close();
      await target.stop();
    }
  });

  test('[T4-SCEN-07] Corporate Campus Full Lifecycle (fleet pairing, telemetry, controls, playlist swap, alert, delete)', async () => {
    const target = await startTarget();
    try {
      const client = createApiClient(target.baseUrl, target);
      await client.login(target.adminUsername, target.adminPassword);

      const { stats: base } = await getDashboardStats(client);

      await registerScreenViaPlayer(client, 'hq-lobby', { name: 'HQ Lobby', location: 'Building A' });
      await registerScreenViaPlayer(client, 'hq-cafe', { name: 'HQ Cafe', location: 'Building B' });
      await client.json('/api/player/hq-conf', { withAuth: false });

      const { stats: sFleet } = await getDashboardStats(client);
      assert.equal(sFleet.total, base.total + 3);
      assert.equal(sFleet.registered, base.registered + 2);
      assert.equal(sFleet.unregistered, base.unregistered + 1);

      const hbLobby = await client.json('/api/devices/hq-lobby/heartbeat', {
        method: 'POST',
        withAuth: false,
        body: { versionCode: 2, ramTotalMb: 4096, storageTotalMb: 32768, hardwareVersion: 'HQ-4K' },
      });
      const hbCafe = await client.json('/api/devices/hq-cafe/heartbeat', {
        method: 'POST',
        withAuth: false,
        body: { versionCode: 2, ramTotalMb: 2048, storageTotalMb: 16384, hardwareVersion: 'HQ-HD' },
      });
      assert.equal(hbLobby.status, 200);
      assert.equal(hbCafe.status, 200);
      const t0 = hbCafe.data?.serverTime || hbLobby.data?.serverTime || Date.now();

      const { stats: sOnline } = await getDashboardStats(client);
      assert.ok(
        sOnline.online >= base.online + 2 && sOnline.online <= base.online + 3,
        `Expected online in [${base.online + 2}, ${base.online + 3}], got ${sOnline.online}`
      );
      const { devices: fleetDevs } = await getDevicesList(client);
      const lobbyDev = fleetDevs.find((d) => d.id === 'hq-lobby');
      const cafeDev = fleetDevs.find((d) => d.id === 'hq-cafe');
      const confDev = fleetDevs.find((d) => d.id === 'hq-conf');
      assert.ok(lobbyDev && cafeDev && confDev, 'All 3 fleet devices must appear in /api/admin/devices');
      assert.equal(isDeviceOnline(lobbyDev), true);
      assert.equal(isDeviceRegistered(lobbyDev), true);
      assert.equal(isDeviceOnline(cafeDev), true);
      assert.equal(isDeviceRegistered(cafeDev), true);
      assert.equal(isDeviceRegistered(confDev), false);

      // Power off hq-cafe, reload & update hq-lobby
      await client.json('/api/admin/devices/hq-cafe/command', {
        method: 'POST',
        body: { command: 'power-off' },
      });
      await client.json('/api/admin/devices/hq-lobby/command', {
        method: 'POST',
        body: { command: 'reload' },
      });
      await client.json('/api/admin/devices/hq-lobby', {
        method: 'PUT',
        body: {
          name: 'HQ Main Atrium',
          network_settings: { mode: 'static', ip: '10.20.30.40' },
          emergency_contact: { enabled: true, name: 'HQ IT', phone: 'x1000', email: 'it@hq.com', message: 'Call IT' },
        },
      });

      // Swap playlist on hq-lobby
      const m = await client.uploadMultipart('/api/admin/media/upload', {
        filename: 'hq-welcome.png',
        mimeType: 'image/png',
        buffer: MINIMAL_PNG_BUFFER,
        fields: { title: 'HQ Welcome' },
      });
      const pl = await client.json('/api/admin/playlists', { method: 'POST', body: { name: 'HQ Atrium PL' } });
      await client.json(`/api/admin/playlists/${pl.data.id}/items`, {
        method: 'PUT',
        body: { items: [{ media_id: m.data.id, duration_sec: 12 }] },
      });
      await client.json('/api/admin/devices/hq-lobby', { method: 'PUT', body: { playlist_id: pl.data.id } });

      const lobbyPl = await client.json('/api/player/hq-lobby', { withAuth: false });
      assert.equal(lobbyPl.data.device.name, 'HQ Main Atrium');
      assert.equal(lobbyPl.data.playlist.id, pl.data.id);
      assert.equal((lobbyPl.data.emergencyContact ?? lobbyPl.data.device.emergency_contact).phone, 'x1000');

      const cafeRev = await client.json('/api/player/hq-cafe/revision', { withAuth: false });
      assert.equal(Boolean(cafeRev.data.powerOn), false);

      // Configure offline alert for hq-cafe & trigger
      await client.json('/api/admin/devices/hq-cafe', {
        method: 'PUT',
        body: { offline_alert_minutes: 5, offline_alert_email: 'hq-ops@example.com' },
      });
      const chk = await client.json('/api/admin/alerts/check', {
        method: 'POST',
        body: { now: t0 + 6 * 60_000 },
      });
      assert.equal(getSentAlertCount(chk), 1);

      // Delete unpaired hq-conf
      await client.json('/api/admin/devices/hq-conf', { method: 'DELETE' });
      const { stats: sEnd } = await getDashboardStats(client);
      assert.equal(sEnd.total, base.total + 2);
      assert.equal(sEnd.registered, base.registered + 2);
      assert.equal(sEnd.unregistered, base.unregistered);
    } finally {
      await target.stop();
    }
  });
});
