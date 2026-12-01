import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {
  MINIMAL_MP4_BUFFER,
  MINIMAL_PDF_BUFFER,
  MINIMAL_PNG_BUFFER,
  createApiClient,
  getArtifactPaths,
  getDashboardStats,
  getDevicesList,
  getSentAlertCount,
  isDeviceOnline,
  isDeviceRegistered,
  normalizeServerUrl,
  pickField,
  readJsonFile,
  registerScreenViaPlayer,
  startTarget,
} from '../lib/harness.mjs';

describe('Tier 3 — Cross-Feature Pairwise Combinations (15 tests)', () => {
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

  test('[T3-PAIR-01] (F7 x F1) Unpaired request increments unregistered, admin claim flips to registered with total unchanged', async () => {
    const devId = 'e2e-t3-pair-01';
    const { stats: s0 } = await getDashboardStats(client);
    const p = await client.json(`/api/player/${devId}`, { withAuth: false });
    assert.equal(p.status, 200);
    const { stats: s1 } = await getDashboardStats(client);
    assert.equal(s1.total, s0.total + 1);
    assert.equal(s1.unregistered, s0.unregistered + 1);

    const messyCode = `  ${p.data.registrationCode.toLowerCase()} `;
    const reg = await client.json('/api/admin/devices/register', {
      method: 'POST',
      body: { registrationCode: messyCode, name: 'Pair 01 TV' },
    });
    assert.ok([200, 201].includes(reg.status));
    const { stats: s2 } = await getDashboardStats(client);
    assert.equal(s2.total, s1.total);
    assert.equal(s2.registered, s1.registered + 1);
    assert.equal(s2.unregistered, s1.unregistered - 1);
  });

  test('[T3-PAIR-02] (F7 x F5 x F12) Unpaired TV sees null playlist, then immediately receives default-playlist upon registration', async () => {
    const devId = 'e2e-t3-pair-02';
    const p0 = await client.json(`/api/player/${devId}`, { withAuth: false });
    assert.equal(p0.data.registered, false);
    assert.equal(p0.data.playlist, null);
    await client.json('/api/admin/devices/register', {
      method: 'POST',
      body: { registrationCode: p0.data.registrationCode, name: 'Pair 02 TV' },
    });
    const p1 = await client.json(`/api/player/${devId}`, { withAuth: false });
    assert.equal(p1.data.registered, true);
    assert.ok(p1.data.playlist);
    assert.ok(p1.data.playlist.items.length >= 2);
  });

  test('[T3-PAIR-03] (F2 x F3) Per-screen Drive vs global standard Drive vs explicit standard override across media types', async () => {
    const scrA = 'e2e-t3-pair-03-a';
    const scrB = 'e2e-t3-pair-03-b';
    await registerScreenViaPlayer(client, scrA, { name: 'Screen A' });
    await registerScreenViaPlayer(client, scrB, { name: 'Screen B' });

    await client.json('/api/admin/storage/drive', {
      method: 'PUT',
      body: { enabled: true, mode: 'mock', folderId: 'global-std', clientId: 'cid', refreshToken: 'ref' },
    });
    await client.json(`/api/admin/devices/${scrA}`, {
      method: 'PUT',
      body: {
        drive_config: { enabled: true, mode: 'mock', folderId: 'scrA-folder', clientId: 'cidA', refreshToken: 'refA' },
      },
    });

    const imgA = await client.uploadMultipart('/api/admin/media/upload', {
      filename: 'a.png',
      mimeType: 'image/png',
      buffer: MINIMAL_PNG_BUFFER,
      fields: { title: 'Img A', screenId: scrA, storageMode: 'auto' },
    });
    const pdfB = await client.uploadMultipart('/api/admin/media/upload', {
      filename: 'b.pdf',
      mimeType: 'application/pdf',
      buffer: MINIMAL_PDF_BUFFER,
      fields: { title: 'PDF B', screenId: scrB, storageMode: 'auto' },
    });
    const vidAStd = await client.uploadMultipart('/api/admin/media/upload', {
      filename: 'a.mp4',
      mimeType: 'video/mp4',
      buffer: MINIMAL_MP4_BUFFER,
      fields: { title: 'Vid A Std', screenId: scrA, storageMode: 'standard' },
    });

    assert.equal(imgA.status, 201);
    assert.ok(imgA.data.storage_account === 'screen' || imgA.data.storageProvider === 'google-drive-screen');
    assert.equal(pdfB.status, 201);
    assert.equal(pdfB.data.type, 'document');
    assert.ok(pdfB.data.storage_account === 'standard' || pdfB.data.storageProvider === 'google-drive-standard');
    assert.equal(vidAStd.status, 201);
    assert.equal(vidAStd.data.type, 'video');
    assert.ok(vidAStd.data.storage_account === 'standard' || vidAStd.data.storageProvider === 'google-drive-standard');
  });

  test('[T3-PAIR-04] (F2 x F4 x F6) Combine PNG, PDF, YouTube, TikTok, Instagram into ordered playlist & verify player + JSON', async () => {
    const png = await client.uploadMultipart('/api/admin/media/upload', {
      filename: 'combo.png',
      mimeType: 'image/png',
      buffer: MINIMAL_PNG_BUFFER,
      fields: { title: 'Combo PNG' },
    });
    const pdf = await client.uploadMultipart('/api/admin/media/upload', {
      filename: 'combo.pdf',
      mimeType: 'application/pdf',
      buffer: MINIMAL_PDF_BUFFER,
      fields: { title: 'Combo PDF' },
    });
    const yt = await client.json('/api/admin/media/url', {
      method: 'POST',
      body: { title: 'Combo YT', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', type: 'youtube' },
    });
    const tt = await client.json('/api/admin/media/url', {
      method: 'POST',
      body: { title: 'Combo TT', url: 'https://www.tiktok.com/@adtv/video/7234567890123456781', type: 'tiktok' },
    });
    const ig = await client.json('/api/admin/media/url', {
      method: 'POST',
      body: { title: 'Combo IG', url: 'https://www.instagram.com/p/CAbCdEf5678/', type: 'instagram' },
    });

    const rawSocial = await fs.readFile(target.socialLinksFile, 'utf8');
    assert.ok(rawSocial.includes(yt.data.id) && rawSocial.includes(tt.data.id) && rawSocial.includes(ig.data.id));

    const pl = await client.json('/api/admin/playlists', { method: 'POST', body: { name: '5-Type Combo' } });
    const orderedIds = [png.data.id, pdf.data.id, yt.data.id, tt.data.id, ig.data.id];
    await client.json(`/api/admin/playlists/${pl.data.id}/items`, {
      method: 'PUT',
      body: { items: orderedIds.map((id) => ({ media_id: id, duration_sec: 8 })) },
    });

    const devId = 'e2e-t3-pair-04';
    await registerScreenViaPlayer(client, devId, { name: 'Combo TV', playlist_id: pl.data.id });
    const player = await client.json(`/api/player/${devId}`, { withAuth: false });
    assert.deepEqual(
      player.data.playlist.items.map((i) => i.media_id),
      orderedIds
    );
  });

  test('[T3-PAIR-05] (F6 x F8) Reordering playlist & updating sound_display_settings bumps both revisions', async () => {
    const m1 = await client.json('/api/admin/media/url', {
      method: 'POST',
      body: { title: 'P5-1', url: 'https://example.com/p51', type: 'web' },
    });
    const m2 = await client.json('/api/admin/media/url', {
      method: 'POST',
      body: { title: 'P5-2', url: 'https://example.com/p52', type: 'web' },
    });
    const pl = await client.json('/api/admin/playlists', { method: 'POST', body: { name: 'Pair 05 PL' } });
    await client.json(`/api/admin/playlists/${pl.data.id}/items`, {
      method: 'PUT',
      body: { items: [{ media_id: m1.data.id }, { media_id: m2.data.id }] },
    });
    const devId = 'e2e-t3-pair-05';
    await registerScreenViaPlayer(client, devId, { name: 'Pair 05 TV', playlist_id: pl.data.id });
    const rev0 = await client.json(`/api/player/${devId}/revision`, { withAuth: false });

    await client.json(`/api/admin/playlists/${pl.data.id}/items`, {
      method: 'PUT',
      body: { items: [{ media_id: m2.data.id }, { media_id: m1.data.id }] },
    });
    await client.json(`/api/admin/devices/${devId}`, {
      method: 'PUT',
      body: { sound_display_settings: { volume: 40, muted: true, brightness: 75, orientation: 'landscape' } },
    });

    const rev1 = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
    assert.notEqual(rev1.data.revision, rev0.data.revision);
    assert.ok(Number(rev1.data.settingsRevision) > Number(rev0.data.settingsRevision || 0));
    const player = await client.json(`/api/player/${devId}`, { withAuth: false });
    assert.deepEqual(
      player.data.playlist.items.map((i) => i.media_id),
      [m2.data.id, m1.data.id]
    );
    const sd = pickField(player.data.device, 'sound_display_settings', 'soundDisplaySettings');
    assert.equal(sd.muted, true);
    assert.equal(sd.volume, 40);
  });

  test('[T3-PAIR-06] (F8 x F9) Power-off, telemetry heartbeat, power-on, and reload keep telemetry fresh & transitions clean', async () => {
    const devId = 'e2e-t3-pair-06';
    await registerScreenViaPlayer(client, devId, { name: 'Pair 06 TV' });
    await client.json(`/api/admin/devices/${devId}/command`, {
      method: 'POST',
      body: { command: 'power-off' },
    });
    await client.json(`/api/devices/${devId}/heartbeat`, {
      method: 'POST',
      withAuth: false,
      body: { ramFreeMb: 1234, currentSlide: 'Standby Slide', versionCode: 2 },
    });
    const revOff = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
    assert.equal(Boolean(revOff.data.powerOn), false);

    await client.json(`/api/admin/devices/${devId}/command`, {
      method: 'POST',
      body: { command: 'power-on' },
    });
    await client.json(`/api/admin/devices/${devId}/command`, {
      method: 'POST',
      body: { command: 'reload' },
    });
    const revOn = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
    assert.equal(Boolean(revOn.data.powerOn), true);
    assert.ok(Number(revOn.data.reloadAt) > 0);
    const { devices } = await getDevicesList(client);
    const d = devices.find((x) => x.id === devId);
    assert.equal(pickField(d, 'ramFreeMb', 'ram_free_mb'), 1234);
    assert.equal(pickField(d, 'currentSlide', 'current_slide'), 'Standby Slide');
  });

  test('[T3-PAIR-07] (F9 x F10 x F1) Online telemetry -> disconnect past threshold -> offline alert -> heartbeat recovery', async () => {
    const devId = 'e2e-t3-pair-07';
    await registerScreenViaPlayer(client, devId, { name: 'Pair 07 TV' });
    try {
      await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: { offline_alert_minutes: 3, offline_alert_email: 'pair07@example.com' },
      });
      const hb1 = await client.json(`/api/devices/${devId}/heartbeat`, {
        method: 'POST',
        withAuth: false,
        body: { versionCode: 1, ramTotalMb: 2048 },
      });
      const t0 = hb1.data.serverTime || Date.now();
      const { devices: d1 } = await getDevicesList(client);
      const dFound = d1.find((x) => x.id === devId);
      assert.ok(dFound, 'Heartbeating device must appear in /api/admin/devices');
      assert.equal(isDeviceOnline(dFound), true);

      const { stats: sOnline } = await getDashboardStats(client);
      const { stats: offStats } = await getDashboardStats(client, `?now=${t0 + 200_000}`);
      assert.ok(offStats && offStats.offline > sOnline.offline, 'Dashboard ?now=t0+200000 must report device offline');

      const chk = await client.json('/api/admin/alerts/check', {
        method: 'POST',
        body: { now: t0 + 200_000 },
      });
      assert.equal(chk.status, 200);
      assert.ok(getSentAlertCount(chk) >= 1);

      const hb2 = await client.json(`/api/devices/${devId}/heartbeat`, {
        method: 'POST',
        withAuth: false,
        body: { versionCode: 1 },
      });
      const t1 = hb2.data.serverTime || Date.now();
      const chkAfterRecovery = await client.json('/api/admin/alerts/check', {
        method: 'POST',
        body: { now: t1 + 10_000 },
      });
      const recSent = (chkAfterRecovery.data?.sent || []).filter(
        (e) => (e.to || e.email) === 'pair07@example.com'
      );
      assert.equal(recSent.length, 0);
    } finally {
      await client.json(`/api/admin/devices/${devId}`, { method: 'DELETE' });
    }
  });

  test('[T3-PAIR-08] (F7 x F10) Unregistered TV never alerts; once registered, outage triggers alert', async () => {
    const devId = 'e2e-t3-pair-08';
    const p = await client.json(`/api/player/${devId}`, { withAuth: false });
    try {
      await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: { offline_alert_minutes: 2, offline_alert_email: 'pair08@example.com' },
      });
      const hb = await client.json(`/api/devices/${devId}/heartbeat`, {
        method: 'POST',
        withAuth: false,
        body: { versionCode: 1 },
      });
      const t0 = hb.data.serverTime || Date.now();
      const cUnreg = await client.json('/api/admin/alerts/check', {
        method: 'POST',
        body: { now: t0 + 180_000 },
      });
      assert.equal(
        (cUnreg.data?.sent || []).filter((e) => (e.to || e.email) === 'pair08@example.com').length,
        0
      );

      await client.json('/api/admin/devices/register', {
        method: 'POST',
        body: { registrationCode: p.data.registrationCode, name: 'Pair 08 TV' },
      });
      const cReg = await client.json('/api/admin/alerts/check', {
        method: 'POST',
        body: { now: t0 + 180_000 },
      });
      assert.equal(getSentAlertCount(cReg), 1);
    } finally {
      await client.json(`/api/admin/devices/${devId}`, { method: 'DELETE' });
    }
  });

  test('[T3-PAIR-09] (F7 x F11 x F12) Claiming code + setting emergency_contact emits SSE and delivers contact to player', async () => {
    const devId = 'e2e-t3-pair-09';
    const p0 = await client.json(`/api/player/${devId}`, { withAuth: false });
    assert.equal((p0.data.emergencyContact ?? p0.data.device?.emergency_contact).enabled, false);

    const sse = await client.openSseStream(devId);
    try {
      await sse.waitForEvent('connected');
      const regRes = await client.json('/api/admin/devices/register', {
        method: 'POST',
        body: { registrationCode: p0.data.registrationCode, name: 'Pair 09 TV' },
      });
      assert.ok([200, 201].includes(regRes.status));
      const regRev = Number(regRes.data?.device?.settings_revision || 1);

      const ec = { enabled: true, name: 'Support', phone: '555-0100', email: 'sup@adtv.io', message: 'Call Support' };
      const putRes = await client.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: { emergency_contact: ec },
      });
      assert.equal(putRes.status, 200);
      const putRev = Number(putRes.data?.settings_revision || regRev + 1);
      assert.ok(putRev > regRev, 'PUT emergency_contact must bump settings_revision');

      const evt = await sse.waitForEvent(
        'config-updated',
        (e) => Number(e.data?.settingsRevision || 0) >= putRev,
        4000
      );
      assert.ok(Number(evt.data?.settingsRevision) >= putRev);
      const p1 = await client.json(`/api/player/${devId}`, { withAuth: false });
      assert.equal(p1.data.registered, true);
      assert.deepEqual(p1.data.emergencyContact ?? p1.data.device?.emergency_contact, ec);
    } finally {
      await sse.close();
    }
  });

  test('[T3-PAIR-10] (F8 x F11) Sequential updates to working_hours and emergency_contact preserve both settings', async () => {
    const devId = 'e2e-t3-pair-10';
    await registerScreenViaPlayer(client, devId, { name: 'Pair 10 TV' });
    const rev0 = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
    const wh = { enabled: true, start: '06:30', end: '21:30', days: [1, 2, 3, 4, 5], timezone: 'UTC' };
    const ec = { enabled: true, name: 'Duty', phone: '555-0200', email: 'duty@adtv.io', message: 'Duty desk' };

    await client.json(`/api/admin/devices/${devId}`, { method: 'PUT', body: { working_hours: wh } });
    const rev1 = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
    await client.json(`/api/admin/devices/${devId}`, { method: 'PUT', body: { emergency_contact: ec } });
    const rev2 = await client.json(`/api/player/${devId}/revision`, { withAuth: false });

    assert.ok(Number(rev1.data.settingsRevision) > Number(rev0.data.settingsRevision));
    assert.ok(Number(rev2.data.settingsRevision) > Number(rev1.data.settingsRevision));
    const player = await client.json(`/api/player/${devId}`, { withAuth: false });
    assert.deepEqual(pickField(player.data.device, 'working_hours', 'workingHours'), wh);
    assert.deepEqual(player.data.emergencyContact ?? player.data.device?.emergency_contact, ec);
  });

  test('[T3-PAIR-11] (F4 x F6) Deleting TikTok media removes it from SOCIAL_LINKS_FILE and playlist while keeping YouTube', async () => {
    const yt = await client.json('/api/admin/media/url', {
      method: 'POST',
      body: { title: 'Keep YT', url: 'https://www.youtube.com/watch?v=9bZkp7q19f0', type: 'youtube' },
    });
    const tt = await client.json('/api/admin/media/url', {
      method: 'POST',
      body: { title: 'Drop TT', url: 'https://www.tiktok.com/@adtv/video/7234567890123456799', type: 'tiktok' },
    });
    const pl = await client.json('/api/admin/playlists', { method: 'POST', body: { name: 'Pair 11 PL' } });
    const put = await client.json(`/api/admin/playlists/${pl.data.id}/items`, {
      method: 'PUT',
      body: { items: [{ media_id: yt.data.id }, { media_id: tt.data.id }] },
    });
    const revBefore = put.data.revision;

    const del = await client.json(`/api/admin/media/${tt.data.id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);

    const rawSocial = await fs.readFile(target.socialLinksFile, 'utf8');
    assert.equal(rawSocial.includes(tt.data.id), false);
    assert.equal(rawSocial.includes(yt.data.id), true);

    const pls = await client.json('/api/admin/playlists');
    const updatedPl = pls.data.find((p) => p.id === pl.data.id);
    assert.deepEqual(
      updatedPl.items.map((i) => i.media_id),
      [yt.data.id]
    );
    assert.notEqual(updatedPl.revision, revBefore);
  });

  test('[T3-PAIR-12] (F3 x F6) Per-screen Drive upload added to playlist serves Drive-routed URL to player', async () => {
    const devId = 'e2e-t3-pair-12';
    await registerScreenViaPlayer(client, devId, { name: 'Pair 12 TV' });
    await client.json(`/api/admin/devices/${devId}`, {
      method: 'PUT',
      body: {
        drive_config: { enabled: true, mode: 'mock', folderId: 'p12-folder', clientId: 'p12-cid', refreshToken: 'p12-ref' },
      },
    });
    const up = await client.uploadMultipart('/api/admin/media/upload', {
      filename: 'p12.png',
      mimeType: 'image/png',
      buffer: MINIMAL_PNG_BUFFER,
      fields: { title: 'P12 Drive Img', screenId: devId, storageMode: 'auto' },
    });
    assert.equal(up.status, 201);
    assert.ok(up.data.storage_account === 'screen' || up.data.storageProvider === 'google-drive-screen');

    const pl = await client.json('/api/admin/playlists', { method: 'POST', body: { name: 'Pair 12 PL' } });
    await client.json(`/api/admin/playlists/${pl.data.id}/items`, {
      method: 'PUT',
      body: { items: [{ media_id: up.data.id, duration_sec: 10 }] },
    });
    await client.json(`/api/admin/devices/${devId}`, { method: 'PUT', body: { playlist_id: pl.data.id } });
    const player = await client.json(`/api/player/${devId}`, { withAuth: false });
    assert.equal(player.data.playlist.items[0].url, up.data.url);
  });

  test('[T3-PAIR-13] (F13 x F7 x F12) Normalize docs/config.json serverUrl and execute unpaired -> register flow', async () => {
    const paths = getArtifactPaths(target);
    const cfg = await readJsonFile(paths.docsConfigPath);
    const normalizedProd = normalizeServerUrl(cfg.serverUrl);
    assert.equal(normalizedProd, 'https://adtv-system-pnd.vercel.app');

    // Execute full client flow using normalized local target URL (simulating resolved config URL)
    const resolvedClient = createApiClient(`${client.baseUrl}/`, target);
    resolvedClient.setToken(client.getToken());
    const devId = 'e2e-t3-pair-13';
    const p = await resolvedClient.json(`/api/player/${devId}`, { withAuth: false });
    assert.equal(p.status, 200);
    assert.equal(p.data.registered, false);
    const reg = await resolvedClient.json('/api/admin/devices/register', {
      method: 'POST',
      body: { registrationCode: p.data.registrationCode, name: 'Resolved URL TV' },
    });
    assert.ok([200, 201].includes(reg.status));
    assert.equal(isDeviceRegistered(reg.data.device), true);
  });

  test('[T3-PAIR-14] (F6 x F5 x F1) Reassigning screen from default-playlist to custom playlist updates revision & preserves default', async () => {
    const devId = 'e2e-t3-pair-14';
    await registerScreenViaPlayer(client, devId, { name: 'Pair 14 TV' });
    const { stats: sBefore } = await getDashboardStats(client);
    const rev0 = await client.json(`/api/player/${devId}/revision`, { withAuth: false });

    const pl = await client.json('/api/admin/playlists', { method: 'POST', body: { name: 'Custom P14' } });
    await client.json(`/api/admin/devices/${devId}`, { method: 'PUT', body: { playlist_id: pl.data.id } });
    const rev1 = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
    assert.equal(rev1.data.playlistId, pl.data.id);
    assert.notEqual(rev1.data.revision, rev0.data.revision);

    const pls = await client.json('/api/admin/playlists');
    assert.ok(pls.data.some((p) => p.id === 'default-playlist'));
    const { stats: sAfter } = await getDashboardStats(client);
    assert.equal(sAfter.total, sBefore.total);
  });

  test('[T3-PAIR-15] (F8 x F12) Issuing reload and power-off while SSE open delivers events & updates revision', async () => {
    const devId = 'e2e-t3-pair-15';
    await registerScreenViaPlayer(client, devId, { name: 'Pair 15 TV' });
    const sse = await client.openSseStream(devId);
    try {
      await sse.waitForEvent('connected');
      await client.json(`/api/admin/devices/${devId}/command`, {
        method: 'POST',
        body: { command: 'reload' },
      });
      await sse.waitForEvent('reload', null, 4000);

      await client.json(`/api/admin/devices/${devId}/command`, {
        method: 'POST',
        body: { command: 'power-off' },
      });
      await sse.waitForEvent(null, (e) => ['power-off', 'config-updated'].includes(e.event), 4000);

      const rev = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
      assert.ok(Number(rev.data.reloadAt) > 0);
      assert.equal(Boolean(rev.data.powerOn), false);
    } finally {
      await sse.close();
    }
  });
});
