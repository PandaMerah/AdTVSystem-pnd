import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import {
  MINIMAL_PNG_BUFFER,
  createApiClient,
  extractKotlinFunctionBody,
  getArtifactPaths,
  getSentAlertCount,
  pickField,
  readKotlinFile,
  registerScreenViaPlayer,
  runGradleUnitTestsOnce,
  startTarget,
} from '../lib/harness.mjs';

async function createControllableSmtpServer({ dataDelayMs = 0, onDataBeforeAck = null } = {}) {
  const messages = [];
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.setEncoding('utf8');
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});

    let buf = '';
    let inData = false;
    let currentTo = '';
    socket.write('220 127.0.0.1 ESMTP AdTV-T5\r\n');

    const processBuf = async () => {
      while (buf.length > 0) {
        if (inData) {
          const endIdx = buf.indexOf('\r\n.\r\n');
          if (endIdx === -1) return;
          const raw = buf.slice(0, endIdx);
          buf = buf.slice(endIdx + 5);
          inData = false;

          if (dataDelayMs > 0) {
            await new Promise((r) => setTimeout(r, dataDelayMs));
          }
          if (typeof onDataBeforeAck === 'function') {
            await onDataBeforeAck({ to: currentTo, raw });
          }
          messages.push({ to: currentTo, raw });
          socket.write('250 2.0.0 Queued\r\n');
        } else {
          const nl = buf.indexOf('\n');
          if (nl === -1) return;
          const line = buf.slice(0, nl).replace(/\r$/, '');
          buf = buf.slice(nl + 1);
          const upper = line.toUpperCase();
          if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
            socket.write('250-127.0.0.1\r\n250 OK\r\n');
          } else if (upper.startsWith('MAIL FROM:')) {
            socket.write('250 2.1.0 OK\r\n');
          } else if (upper.startsWith('RCPT TO:')) {
            const m = line.match(/<([^>]*)>/);
            currentTo = m ? m[1].trim() : line.slice('RCPT TO:'.length).trim();
            socket.write('250 2.1.5 OK\r\n');
          } else if (upper === 'DATA') {
            inData = true;
            socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
          } else if (upper === 'QUIT') {
            socket.write('221 2.0.0 Bye\r\n');
            socket.end();
            return;
          } else {
            socket.write('250 OK\r\n');
          }
        }
      }
    };

    socket.on('data', (chunk) => {
      buf += chunk;
      processBuf();
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  return {
    host: '127.0.0.1',
    port: addr.port,
    messages,
    async close() {
      for (const s of sockets) {
        try {
          s.destroy();
        } catch {
          // ignore
        }
      }
      sockets.clear();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

describe('Tier 5 — Adversarial Concurrency, Security & Validation Hardening', () => {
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

  test('[T5-RACE-01] Concurrent device PUT updates & command serialize cleanly with zero lost updates', async () => {
    const devId = 'e2e-t5-race-put';
    await registerScreenViaPlayer(client, devId, { name: 'Race Put TV' });
    const rev0 = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
    const baseRev = Number(rev0.data.settingsRevision || 1);

    const wh = { enabled: true, start: '22:00', end: '06:00', days: [1], timezone: 'UTC' };
    const ec = { enabled: true, name: 'Night Ops', phone: '555-8899', email: 'night@adtv.io', message: 'Call Night Ops' };
    const sd = { volume: 33, muted: true, brightness: 45, orientation: 'portrait' };

    const [r1, r2, r3, r4] = await Promise.all([
      client.json(`/api/admin/devices/${devId}`, { method: 'PUT', body: { working_hours: wh } }),
      client.json(`/api/admin/devices/${devId}`, { method: 'PUT', body: { emergency_contact: ec } }),
      client.json(`/api/admin/devices/${devId}`, { method: 'PUT', body: { sound_display_settings: sd } }),
      client.json(`/api/admin/devices/${devId}/command`, { method: 'POST', body: { command: 'power-off' } }),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 200);
    assert.equal(r4.status, 200);

    const rev1 = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
    assert.equal(Number(rev1.data.settingsRevision), baseRev + 4);
    assert.equal(Boolean(rev1.data.powerOn), false);

    const player = await client.json(`/api/player/${devId}`, { withAuth: false });
    assert.deepEqual(pickField(player.data.device, 'working_hours', 'workingHours'), wh);
    assert.deepEqual(player.data.emergencyContact ?? player.data.device?.emergency_contact, ec);
    assert.deepEqual(pickField(player.data.device, 'sound_display_settings', 'soundDisplaySettings'), sd);
  });

  test('[T5-RACE-02] Concurrent POST /api/admin/alerts/check requests send at most 1 email', async () => {
    const smtp = await createControllableSmtpServer({ dataDelayMs: 60 });
    const sub = await startTarget({
      envOverrides: {
        ALERT_MAIL_TRANSPORT: 'smtp',
        SMTP_HOST: smtp.host,
        SMTP_PORT: String(smtp.port),
        SMTP_SECURE: 'false',
        SMTP_FROM: 'alerts@adtv.local',
      },
    });
    try {
      const sc = createApiClient(sub.baseUrl, sub);
      await sc.login(sub.adminUsername, sub.adminPassword);
      const devId = 'e2e-t5-alert-dedup';
      await registerScreenViaPlayer(sc, devId, { name: 'Alert Dedup TV' });
      await sc.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: { offline_alert_minutes: 2, offline_alert_email: 'dedup@example.com' },
      });
      const hb = await sc.json(`/api/devices/${devId}/heartbeat`, {
        method: 'POST',
        withAuth: false,
        body: { versionCode: 1 },
      });
      const t0 = hb.data.serverTime || Date.now();

      const [c1, c2, c3] = await Promise.all([
        sc.json('/api/admin/alerts/check', { method: 'POST', body: { now: t0 + 180_000 } }),
        sc.json('/api/admin/alerts/check', { method: 'POST', body: { now: t0 + 180_000 } }),
        sc.json('/api/admin/alerts/check', { method: 'POST', body: { now: t0 + 180_000 } }),
      ]);
      assert.equal(c1.status, 200);
      assert.equal(c2.status, 200);
      assert.equal(c3.status, 200);
      assert.equal(getSentAlertCount(c1) + getSentAlertCount(c2) + getSentAlertCount(c3), 1);
      assert.equal(smtp.messages.length, 1);
    } finally {
      await sub.stop();
      await smtp.close();
    }
  });

  test('[T5-RACE-03] Heartbeat arriving mid-SMTP-send does not suppress next offline alert', async () => {
    let midSendClient = null;
    const devId = 'e2e-t5-alert-midhb';
    let sentRecovery = false;

    const smtp = await createControllableSmtpServer({
      onDataBeforeAck: async () => {
        if (!sentRecovery && midSendClient) {
          sentRecovery = true;
          const hbRec = await midSendClient.json(`/api/devices/${devId}/heartbeat`, {
            method: 'POST',
            withAuth: false,
            body: { versionCode: 1, currentSlide: 'Recovered Mid-Send' },
          });
          assert.equal(hbRec.status, 200);
        }
      },
    });
    const sub = await startTarget({
      envOverrides: {
        ALERT_MAIL_TRANSPORT: 'smtp',
        SMTP_HOST: smtp.host,
        SMTP_PORT: String(smtp.port),
        SMTP_SECURE: 'false',
        SMTP_FROM: 'alerts@adtv.local',
      },
    });
    try {
      const sc = createApiClient(sub.baseUrl, sub);
      midSendClient = sc;
      await sc.login(sub.adminUsername, sub.adminPassword);

      await registerScreenViaPlayer(sc, devId, { name: 'Mid-Send Recovery TV' });
      await sc.json(`/api/admin/devices/${devId}`, {
        method: 'PUT',
        body: { offline_alert_minutes: 2, offline_alert_email: 'midhb@example.com' },
      });
      const hb0 = await sc.json(`/api/devices/${devId}/heartbeat`, {
        method: 'POST',
        withAuth: false,
        body: { versionCode: 1 },
      });
      const t0 = hb0.data.serverTime || Date.now();

      const chk1 = await sc.json('/api/admin/alerts/check', {
        method: 'POST',
        body: { now: t0 + 180_000 },
      });
      assert.equal(chk1.status, 200);
      assert.equal(sentRecovery, true);

      // Device recovered mid-send; offline_alert_sent_at must remain null so a later outage alerts again
      const chk2 = await sc.json('/api/admin/alerts/check', {
        method: 'POST',
        body: { now: Date.now() + 240_000 },
      });
      assert.equal(chk2.status, 200);
      assert.equal(getSentAlertCount(chk2), 1);
      assert.equal(smtp.messages.length, 2);
    } finally {
      await sub.stop();
      await smtp.close();
    }
  });

  test('[T5-SEC-01] APK endpoints reject unsafe schemes (javascript:/ftp:) and non-integer/boolean versionCode', async () => {
    for (const badUrl of ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'ftp://files.example.com/app.apk']) {
      const r = await client.json('/api/admin/apk/url', {
        method: 'POST',
        body: { versionCode: 50, versionName: '5.0.0', downloadUrl: badUrl },
      });
      assert.equal(r.status, 400, `Expected 400 for downloadUrl=${badUrl}, got ${r.status}`);
    }

    for (const badCode of [true, false, 0, -1, 1.5, 'true', 'abc', null]) {
      const r = await client.json('/api/admin/apk/url', {
        method: 'POST',
        body: { versionCode: badCode, versionName: '5.0.0', downloadUrl: 'https://cdn.example.com/v5.apk' },
      });
      assert.equal(r.status, 400, `Expected 400 for versionCode=${JSON.stringify(badCode)}, got ${r.status}`);
    }

    const badUpload = await client.uploadMultipart('/api/admin/apk/upload', {
      filename: 'bad-ver.apk',
      mimeType: 'application/vnd.android.package-archive',
      buffer: Buffer.from('APK_BYTES'),
      fields: { versionCode: 'true', versionName: '1.0.1' },
    });
    assert.equal(badUpload.status, 400);
  });

  test('[T5-SEC-02] GET /api/apk/latest parses first trimmed x-forwarded-proto and x-forwarded-host', async () => {
    const up = await client.uploadMultipart('/api/admin/apk/upload', {
      filename: 'kiosk-t5.apk',
      mimeType: 'application/vnd.android.package-archive',
      buffer: Buffer.from('APK_T5_PAYLOAD'),
      fields: { versionCode: '77', versionName: '7.7.0' },
    });
    assert.equal(up.status, 201);

    const latest = await client.json('/api/apk/latest', {
      withAuth: false,
      headers: {
        'x-forwarded-proto': 'https, http',
        'x-forwarded-host': 'edge.adtv.example, proxy.internal',
      },
    });
    assert.equal(latest.status, 200);
    assert.ok(
      latest.data.downloadUrl.startsWith('https://edge.adtv.example/api/apk/download/'),
      `Expected clean proxy URL, got ${latest.data.downloadUrl}`
    );
  });

  test('[T5-SEC-03] Uploaded SVG serves hardened CSP sandbox, nosniff, and attachment disposition', async () => {
    const svgUp = await client.uploadMultipart('/api/admin/media/upload', {
      filename: 'banner.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      fields: { title: 'T5 SVG Security', storageMode: 'auto' },
    });
    assert.equal(svgUp.status, 201);
    if (String(svgUp.data.url).startsWith('/uploads/')) {
      const res = await fetch(`${client.baseUrl}${svgUp.data.url}`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.match(res.headers.get('content-security-policy') || '', /sandbox/i);
      assert.match(res.headers.get('content-disposition') || '', /attachment/i);
    }
  });

  test('[T5-SEC-04] Disguised active-web uploads (.xhtml/.xml/.shtml) return 400 and non-inline uploads enforce CSP sandbox + attachment', async () => {
    for (const [filename, mimeType, body] of [
      ['xss.xhtml', 'image/png', '<html xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></html>'],
      ['xss.xml', 'image/png', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
      ['xss.shtml', 'image/png', '<!--#exec cmd="id"--><script>alert(1)</script>'],
      ['xss.html', 'image/png', '<script>alert(1)</script>'],
    ]) {
      const res = await client.uploadMultipart('/api/admin/media/upload', {
        filename,
        mimeType,
        buffer: Buffer.from(body),
        fields: { title: `Disguised ${filename}`, storageMode: 'auto' },
      });
      assert.equal(res.status, 400, `Expected 400 for disguised ${filename} (${mimeType}), got ${res.status}`);
    }

    const icoUp = await client.uploadMultipart('/api/admin/media/upload', {
      filename: 't5-icon.ico',
      mimeType: 'image/x-icon',
      buffer: Buffer.from([0, 0, 1, 0]),
      fields: { title: 'T5 ICO', storageMode: 'auto' },
    });
    assert.equal(icoUp.status, 201);
    if (String(icoUp.data.url).startsWith('/uploads/')) {
      const icoRes = await fetch(`${client.baseUrl}${icoUp.data.url}`);
      assert.equal(icoRes.status, 200);
      assert.equal(icoRes.headers.get('x-content-type-options'), 'nosniff');
      assert.match(icoRes.headers.get('content-security-policy') || '', /sandbox/i);
      assert.match(icoRes.headers.get('content-disposition') || '', /attachment/i);
    }

    const pngUp = await client.uploadMultipart('/api/admin/media/upload', {
      filename: 't5-safe.png',
      mimeType: 'image/png',
      buffer: MINIMAL_PNG_BUFFER,
      fields: { title: 'T5 Safe PNG', storageMode: 'auto' },
    });
    assert.equal(pngUp.status, 201);
    if (String(pngUp.data.url).startsWith('/uploads/')) {
      const pngRes = await fetch(`${client.baseUrl}${pngUp.data.url}`);
      assert.equal(pngRes.status, 200);
      assert.equal(pngRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(pngRes.headers.get('content-disposition'), null);
    }
  });

  test('[T5-VAL-01] Command rejects array body [] and power_on coerces "0"/"false" cleanly', async () => {
    const devId = 'e2e-t5-val-power';
    await registerScreenViaPlayer(client, devId, { name: 'Val Power TV' });

    const arrCmd = await client.json(`/api/admin/devices/${devId}/command`, {
      method: 'POST',
      body: [],
    });
    assert.equal(arrCmd.status, 400);

    const pwrOffStr = await client.json(`/api/admin/devices/${devId}`, {
      method: 'PUT',
      body: { power_on: '0' },
    });
    assert.equal(pwrOffStr.status, 200);
    assert.equal(pwrOffStr.data.power_on, 0);

    const revOff = await client.json(`/api/player/${devId}/revision`, { withAuth: false });
    assert.equal(Boolean(revOff.data.powerOn), false);

    const pwrOnStr = await client.json(`/api/admin/devices/${devId}`, {
      method: 'PUT',
      body: { power_on: 'true' },
    });
    assert.equal(pwrOnStr.status, 200);
    assert.equal(pwrOnStr.data.power_on, 1);

    const pwrFalseStr = await client.json(`/api/admin/devices/${devId}`, {
      method: 'PUT',
      body: { power_on: 'false' },
    });
    assert.equal(pwrFalseStr.status, 200);
    assert.equal(pwrFalseStr.data.power_on, 0);

    const pwrBad = await client.json(`/api/admin/devices/${devId}`, {
      method: 'PUT',
      body: { power_on: 'not-a-bool' },
    });
    assert.equal(pwrBad.status, 400);
  });

  test('[T5-VAL-02] default-playlist cannot be deleted and remains playable', async () => {
    const del = await client.json('/api/admin/playlists/default-playlist', { method: 'DELETE' });
    assert.ok([400, 409].includes(del.status), `Expected 400/409, got ${del.status}`);
    const pls = await client.json('/api/admin/playlists');
    assert.equal(pls.status, 200);
    assert.ok(pls.data.some((p) => p.id === 'default-playlist'));
  });

  test('[T5-VAL-03] Playlist show_clock and show_branding coerce "0"/"false"/"1"/"true" and reject invalid values', async () => {
    const postRes = await client.json('/api/admin/playlists', {
      method: 'POST',
      body: {
        name: 'T5 Bool Coercion',
        layout: 'fullscreen',
        show_clock: '0',
        show_branding: 'false',
      },
    });
    assert.equal(postRes.status, 201);
    assert.equal(postRes.data.show_clock, 0);
    assert.equal(postRes.data.show_branding, 0);

    const putOn = await client.json(`/api/admin/playlists/${postRes.data.id}`, {
      method: 'PUT',
      body: { show_clock: 'true', show_branding: '1' },
    });
    assert.equal(putOn.status, 200);
    assert.equal(putOn.data.show_clock, 1);
    assert.equal(putOn.data.show_branding, 1);

    const putOff = await client.json(`/api/admin/playlists/${postRes.data.id}`, {
      method: 'PUT',
      body: { show_clock: 'false', show_branding: '0' },
    });
    assert.equal(putOff.status, 200);
    assert.equal(putOff.data.show_clock, 0);
    assert.equal(putOff.data.show_branding, 0);

    for (const badVal of ['not-a-bool', null, 2]) {
      const badPost = await client.json('/api/admin/playlists', {
        method: 'POST',
        body: { name: 'T5 Bad Bool', show_clock: badVal },
      });
      assert.equal(badPost.status, 400);

      const badPut = await client.json(`/api/admin/playlists/${postRes.data.id}`, {
        method: 'PUT',
        body: { show_branding: badVal },
      });
      assert.equal(badPut.status, 400);
    }
  });

  test('[T5-PARITY-01] WebPanel & TV APK Tier 5 source contracts and Gradle unit tests pass', async () => {
    const paths = getArtifactPaths(target);
    const playerSrc = await fs.readFile(path.join(paths.webSrcDir, 'pages', 'PlayerPage.tsx'), 'utf8');
    assert.match(playerSrc, /workingHours\.days\.length\s*===\s*0.*return\s+false/s);

    const syncClientKt = await readKotlinFile(target, 'DeviceSyncClient.kt');
    const trigBody = extractKotlinFunctionBody(syncClientKt, 'triggerImmediateSync');
    assert.ok(trigBody);
    assert.match(trigBody, /running\.get\(\)/);
    assert.match(trigBody, /RejectedExecutionException/);

    const settingsParserKt = await readKotlinFile(target, 'logic/DeviceSettingsParser.kt');
    const netBody = extractKotlinFunctionBody(settingsParserKt, 'parseNetwork');
    assert.ok(netBody);
    assert.match(netBody, /wifiSsid/);
    assert.match(netBody, /proxyUrl/);

    const updaterKt = await readKotlinFile(target, 'ApkUpdater.kt');
    const dlBody = extractKotlinFunctionBody(updaterKt, 'downloadAndHash');
    const instBody = extractKotlinFunctionBody(updaterKt, 'installSilently');
    assert.ok(dlBody && instBody);
    assert.match(dlBody, /200\.\.299/);
    assert.match(dlBody, /disconnect\(\)/);
    assert.match(instBody, /abandon\(\)/);
    assert.match(instBody, /session\.close\(\)/);

    const mainKt = await readKotlinFile(target, 'MainActivity.kt');
    assert.match(mainKt, /isDestroyed\s*\|\|\s*isFinishing/);

    const gradleRes = await runGradleUnitTestsOnce(target);
    if (gradleRes.executed) {
      assert.equal(gradleRes.passed, true, `Gradle unit tests failed:\n${gradleRes.output}`);
    }
  });
});
