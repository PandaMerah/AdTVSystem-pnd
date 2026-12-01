import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

function jsonRes(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseMultipart(buffer, contentType) {
  const match = String(contentType || '').match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!match) return { fields: {}, file: null };
  const boundary = match[1] || match[2];
  const boundaryBuf = Buffer.from(`--${boundary}`);
  const fields = {};
  let file = null;

  let pos = buffer.indexOf(boundaryBuf);
  while (pos !== -1) {
    const afterBoundary = pos + boundaryBuf.length;
    if (buffer.subarray(afterBoundary, afterBoundary + 2).toString() === '--') break;
    let partStart = afterBoundary;
    if (buffer[partStart] === 0x0d && buffer[partStart + 1] === 0x0a) partStart += 2;
    else if (buffer[partStart] === 0x0a) partStart += 1;

    const nextBoundary = buffer.indexOf(boundaryBuf, partStart);
    if (nextBoundary === -1) break;

    let partEnd = nextBoundary;
    if (buffer[partEnd - 2] === 0x0d && buffer[partEnd - 1] === 0x0a) partEnd -= 2;
    else if (buffer[partEnd - 1] === 0x0a) partEnd -= 1;

    const partBuf = buffer.subarray(partStart, partEnd);
    let headerEnd = partBuf.indexOf(Buffer.from('\r\n\r\n'));
    let sepLen = 4;
    if (headerEnd === -1) {
      headerEnd = partBuf.indexOf(Buffer.from('\n\n'));
      sepLen = 2;
    }
    if (headerEnd !== -1) {
      const headerStr = partBuf.subarray(0, headerEnd).toString('utf8');
      const bodyBuf = partBuf.subarray(headerEnd + sepLen);
      const nameMatch = headerStr.match(/name="([^"]+)"/i);
      const filenameMatch = headerStr.match(/filename="([^"]*)"/i);
      const mimeMatch = headerStr.match(/Content-Type:\s*([^\r\n;]+)/i);
      if (nameMatch) {
        const fieldName = nameMatch[1];
        if (filenameMatch) {
          file = {
            fieldName,
            originalname: filenameMatch[1] || 'upload.bin',
            mimetype: (mimeMatch ? mimeMatch[1] : 'application/octet-stream').trim(),
            buffer: bodyBuf,
            size: bodyBuf.length,
          };
        } else {
          fields[fieldName] = bodyBuf.toString('utf8');
        }
      }
    }
    pos = nextBoundary;
  }
  return { fields, file };
}

function maskDriveConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return null;
  return {
    enabled: Boolean(cfg.enabled),
    mode: cfg.mode || 'mock',
    folderId: cfg.folderId || '',
    clientId: cfg.clientId || '',
    hasClientSecret: Boolean(cfg.clientSecret),
    hasRefreshToken: Boolean(cfg.refreshToken),
    clientSecret: cfg.clientSecret ? '********' : '',
    refreshToken: cfg.refreshToken ? '********' : '',
  };
}

function parseSocialUrl(urlStr, type) {
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return null;
  const host = parsed.hostname.toLowerCase();

  if (type === 'youtube') {
    let videoId = null;
    if (host === 'youtu.be') {
      videoId = parsed.pathname.replace(/^\/+/, '').split('/')[0];
    } else if (host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com') {
      if (parsed.pathname === '/watch') {
        videoId = parsed.searchParams.get('v');
      } else if (parsed.pathname.startsWith('/shorts/') || parsed.pathname.startsWith('/embed/')) {
        videoId = parsed.pathname.split('/')[2];
      }
    }
    if (!videoId || !/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) return null;
    return {
      platform: 'youtube',
      externalId: videoId,
      embedUrl: `https://www.youtube.com/embed/${videoId}`,
      originalUrl: urlStr,
    };
  }

  if (type === 'tiktok') {
    if (!host.endsWith('tiktok.com')) return null;
    const m = parsed.pathname.match(/\/video\/(\d{6,30})/);
    if (!m) return null;
    return {
      platform: 'tiktok',
      externalId: m[1],
      embedUrl: `https://www.tiktok.com/embed/v2/${m[1]}`,
      originalUrl: urlStr,
    };
  }

  if (type === 'instagram') {
    if (!host.endsWith('instagram.com')) return null;
    const m = parsed.pathname.match(/^\/(p|reel|tv)\/([A-Za-z0-9_-]{4,30})/);
    if (!m) return null;
    return {
      platform: 'instagram',
      externalId: m[2],
      embedUrl: `https://www.instagram.com/${m[1]}/${m[2]}/embed`,
      originalUrl: urlStr,
    };
  }

  return null;
}

function defaultSoundDisplay() {
  return { volume: 100, muted: false, brightness: 100, orientation: 'landscape' };
}

function defaultWorkingHours() {
  return { enabled: false, start: '08:00', end: '22:00', days: [1, 2, 3, 4, 5, 6, 7], timezone: 'UTC' };
}

function defaultEmergencyContact() {
  return { enabled: false, name: '', phone: '', email: '', message: '' };
}

async function sendStubSmtpMail({ host, port, from, to, subject, text, html }) {
  const socket = net.connect({ host, port: Number(port) });
  socket.setEncoding('utf8');
  let buffer = '';

  const readResp = () =>
    new Promise((resolve, reject) => {
      const lines = [];
      const tryParse = () => {
        while (true) {
          const idx = buffer.indexOf('\n');
          if (idx === -1) return false;
          const line = buffer.slice(0, idx).replace(/\r$/, '');
          buffer = buffer.slice(idx + 1);
          lines.push(line);
          const m = line.match(/^(\d{3})([ -])(.*)$/);
          if (!m) {
            cleanup();
            reject(new Error(`Invalid SMTP response: ${line}`));
            return true;
          }
          if (m[2] === ' ') {
            cleanup();
            resolve({ code: Number(m[1]), message: lines.join('\n') });
            return true;
          }
        }
      };
      const onData = (chunk) => {
        buffer += chunk;
        tryParse();
      };
      const onErr = (err) => {
        cleanup();
        reject(err);
      };
      const onClose = () => {
        cleanup();
        reject(new Error('SMTP connection closed prematurely'));
      };
      const cleanup = () => {
        socket.removeListener('data', onData);
        socket.removeListener('error', onErr);
        socket.removeListener('close', onClose);
      };
      socket.on('data', onData);
      socket.on('error', onErr);
      socket.on('close', onClose);
      tryParse();
    });

  const sendCmd = async (cmd, expected) => {
    if (cmd !== null) {
      await new Promise((resolve, reject) => {
        socket.write(`${cmd}\r\n`, 'utf8', (err) => (err ? reject(err) : resolve()));
      });
    }
    const resp = await readResp();
    if (!expected.includes(resp.code)) {
      throw new Error(`SMTP error (${resp.code}): ${resp.message}`);
    }
    return resp;
  };

  try {
    await new Promise((resolve, reject) => {
      socket.setTimeout(5000);
      socket.once('connect', resolve);
      socket.once('error', reject);
      socket.once('timeout', () => reject(new Error('SMTP timeout')));
    });

    await sendCmd(null, [220]);
    await sendCmd('EHLO adtv-stub.local', [250]);
    await sendCmd(`MAIL FROM:<${from}>`, [250]);
    await sendCmd(`RCPT TO:<${to}>`, [250, 251]);
    await sendCmd('DATA', [354]);
    const payload = [
      `From: ${from}`,
      `To: ${to}`,
      `Subject: ${subject}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      String(text || html || '').replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..'),
    ].join('\r\n');
    await sendCmd(`${payload}\r\n.`, [250]);
    try {
      await sendCmd('QUIT', [221]);
    } catch {
      // ignore
    }
  } finally {
    if (!socket.destroyed) socket.destroy();
  }
}

async function writeStubArtifacts(artifactsRoot) {
  await fs.mkdir(path.join(artifactsRoot, 'docs'), { recursive: true });
  await fs.mkdir(path.join(artifactsRoot, '.github', 'workflows'), { recursive: true });
  await fs.mkdir(path.join(artifactsRoot, 'WebPanel', 'dist', 'assets'), { recursive: true });
  await fs.mkdir(path.join(artifactsRoot, 'WebPanel', 'src', 'components'), { recursive: true });
  await fs.mkdir(path.join(artifactsRoot, 'WebPanel', 'src', 'pages'), { recursive: true });
  await fs.mkdir(
    path.join(artifactsRoot, 'TV APK', 'app', 'build', 'generated', 'source', 'buildConfig', 'debug', 'com', 'adtv', 'kiosk'),
    { recursive: true }
  );
  await fs.mkdir(path.join(artifactsRoot, 'TV APK', 'app', 'src', 'main', 'java', 'com', 'adtv', 'kiosk', 'logic'), {
    recursive: true,
  });
  await fs.mkdir(path.join(artifactsRoot, 'TV APK', 'app', 'src', 'test', 'java', 'com', 'adtv', 'kiosk'), {
    recursive: true,
  });

  await fs.writeFile(
    path.join(artifactsRoot, 'docs', 'config.json'),
    JSON.stringify(
      {
        serverUrl: 'https://adtv-system-pnd.vercel.app/',
        fallbackServerUrl: 'https://adtv-system-pnd.vercel.app/',
        updatedAt: '2026-11-30T00:00:00Z',
      },
      null,
      2
    )
  );

  await fs.writeFile(
    path.join(artifactsRoot, 'docs', 'index.html'),
    `<!DOCTYPE html>
<html><body>
<pre id="config-preview">{}</pre>
<p id="status-note"></p>
<script>
fetch('./config.json', { cache: 'no-store' })
  .then((res) => { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
  .then((data) => { document.getElementById('config-preview').textContent = JSON.stringify(data, null, 2); })
  .catch(() => {});
</script>
</body></html>`
  );

  await fs.writeFile(
    path.join(artifactsRoot, '.github', 'workflows', 'deploy-pages.yml'),
    `name: Deploy Pages\non:\n  push:\n    paths:\n      - 'docs/**'\njobs:\n  deploy:\n    steps:\n      - uses: actions/upload-pages-artifact@v3\n        with:\n          path: 'docs'\n      - uses: actions/deploy-pages@v4\n`
  );

  await fs.writeFile(
    path.join(artifactsRoot, 'WebPanel', 'dist', 'index.html'),
    '<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/index.js"></script></body></html>'
  );
  await fs.writeFile(
    path.join(artifactsRoot, 'WebPanel', 'dist', 'assets', 'index.js'),
    `/* Media Library bottom drag onDragStart onDrop dataTransfer localStorage adtv_cached_config_ emergencyContact registrationCode Screen Ready */`
  );
  await fs.writeFile(
    path.join(artifactsRoot, 'WebPanel', 'src', 'components', 'PlaylistEditor.tsx'),
    `// Media Library bottom panel\nexport function PlaylistEditor() { return '<div draggable onDragStart={() => {}} onDrop={() => {}}>Media Library</div>'; }\n`
  );
  await fs.writeFile(
    path.join(artifactsRoot, 'WebPanel', 'src', 'pages', 'PlayerPage.tsx'),
    `// localStorage emergencyContact registrationCode Unpaired Screen Ready\nexport function isWithinWorkingHours(workingHours, nowDate = new Date()) {\n  if (!workingHours || !workingHours.enabled) return true;\n  if (Array.isArray(workingHours.days) && workingHours.days.length === 0) return false;\n  return true;\n}\nexport function PlayerPage() { return null; }\n`
  );

  await fs.writeFile(
    path.join(artifactsRoot, 'TV APK', 'app', 'build.gradle.kts'),
    `val serverUrl = System.getenv("ADTV_SERVER_URL") ?: "https://adtv-system-pnd.vercel.app/"\nbuildConfigField("String", "DEFAULT_SERVER_URL", "\\"$serverUrl\\"")\nbuildConfigField("String", "CONFIG_URL", "\\"https://pandamerah.github.io/AdTVSystem-pnd/config.json\\"")\n`
  );
  await fs.writeFile(
    path.join(
      artifactsRoot,
      'TV APK',
      'app',
      'build',
      'generated',
      'source',
      'buildConfig',
      'debug',
      'com',
      'adtv',
      'kiosk',
      'BuildConfig.java'
    ),
    `package com.adtv.kiosk;\npublic final class BuildConfig {\n  public static final String CONFIG_URL = "https://pandamerah.github.io/AdTVSystem-pnd/config.json";\n  public static final String DEFAULT_SERVER_URL = "https://adtv-system-pnd.vercel.app/";\n}\n`
  );

  await fs.writeFile(
    path.join(artifactsRoot, 'TV APK', 'app', 'src', 'main', 'java', 'com', 'adtv', 'kiosk', 'logic', 'UrlNormalizer.kt'),
    `package com.adtv.kiosk.logic
enum class ServerUrlSource { MANUAL_OVERRIDE, REMOTE_CONFIG, REMOTE_FALLBACK, CACHED_CONFIG, CACHED_FALLBACK, BUILT_IN_DEFAULT }
data class ResolvedServerUrl(val url: String, val source: ServerUrlSource)
object UrlNormalizer {
  private const val FALLBACK_BUILT_IN = "https://adtv-system-pnd.vercel.app"
  fun normalizeBaseUrl(raw: String?): String? {
    if (raw.isNullOrBlank()) return null
    val trimmed = raw.trim()
    if (trimmed.any { it.code < 0x20 || it.code == 0x7F } || trimmed.contains('\\\\')) return null
    val uri = java.net.URI(trimmed)
    val scheme = uri.scheme?.lowercase() ?: return null
    if (scheme != "http" && scheme != "https") return null
    val host = uri.host ?: return null
    if (host.isBlank()) return null
    val authority = uri.rawAuthority ?: return null
    val cleanPath = (uri.rawPath ?: "").trimEnd('/')
    return "$scheme://$authority$cleanPath"
  }
  fun buildPlayerUrl(baseUrl: String, deviceId: String): String {
    val base = normalizeBaseUrl(baseUrl) ?: baseUrl.trim().trimEnd('/')
    return "$base/player/$deviceId"
  }
  fun buildApiUrl(baseUrl: String, path: String): String {
    val base = normalizeBaseUrl(baseUrl) ?: baseUrl.trim().trimEnd('/')
    val cleanPath = if (path.startsWith("/")) path else "/$path"
    return "$base$cleanPath"
  }
  fun resolveServerUrl(manualUrl: String?, useManualOverride: Boolean, fetchedPrimary: String?, fetchedFallback: String?, cachedPrimary: String?, cachedFallback: String?, defaultUrl: String): ResolvedServerUrl {
    if (useManualOverride) { normalizeBaseUrl(manualUrl)?.let { return ResolvedServerUrl(it, ServerUrlSource.MANUAL_OVERRIDE) } }
    normalizeBaseUrl(fetchedPrimary)?.let { return ResolvedServerUrl(it, ServerUrlSource.REMOTE_CONFIG) }
    normalizeBaseUrl(fetchedFallback)?.let { return ResolvedServerUrl(it, ServerUrlSource.REMOTE_FALLBACK) }
    normalizeBaseUrl(cachedPrimary)?.let { return ResolvedServerUrl(it, ServerUrlSource.CACHED_CONFIG) }
    normalizeBaseUrl(cachedFallback)?.let { return ResolvedServerUrl(it, ServerUrlSource.CACHED_FALLBACK) }
    val safeDefault = normalizeBaseUrl(defaultUrl) ?: FALLBACK_BUILT_IN
    return ResolvedServerUrl(safeDefault, ServerUrlSource.BUILT_IN_DEFAULT)
  }
}
`
  );

  await fs.writeFile(
    path.join(artifactsRoot, 'TV APK', 'app', 'src', 'main', 'java', 'com', 'adtv', 'kiosk', 'logic', 'ConfigParser.kt'),
    `package com.adtv.kiosk.logic
object ConfigParser {
  fun parseRemoteConfig(jsonString: String?): RemoteServerConfig? {
    if (jsonString.isNullOrBlank()) return null
    return try {
      val obj = JSONObject(jsonString.trim())
      val primary = UrlNormalizer.normalizeBaseUrl(obj.optString("serverUrl"))
      val fallback = UrlNormalizer.normalizeBaseUrl(obj.optString("fallbackServerUrl"))
      if (primary == null && fallback == null) { return null }
      RemoteServerConfig(serverUrl = primary, fallbackServerUrl = fallback, updatedAt = null)
    } catch (_: Exception) { null }
  }
}
`
  );

  await fs.writeFile(
    path.join(artifactsRoot, 'TV APK', 'app', 'src', 'main', 'java', 'com', 'adtv', 'kiosk', 'logic', 'PairingStateMachine.kt'),
    `package com.adtv.kiosk.logic
object PairingStateMachine {
  fun onRegistrationBridgeUpdate(state: KioskUiState, registered: Boolean, registrationCode: String): KioskUiState {
    val cleanCode = registrationCode.trim().uppercase().ifEmpty { state.registrationCode }
    return state.copy(registered = registered, registrationCode = cleanCode)
  }
  fun formatCodeForDisplay(code: String): String {
    val clean = code.trim().uppercase().replace(Regex("[^A-Z0-9]"), "")
    if (clean.isEmpty()) return "------"
    return if (clean.length >= 6) clean.chunked(3).joinToString(" ") else clean
  }
}
`
  );

  await fs.writeFile(
    path.join(artifactsRoot, 'TV APK', 'app', 'src', 'main', 'java', 'com', 'adtv', 'kiosk', 'MainActivity.kt'),
    `class MainActivity {
  private fun isUiDestroyed(): Boolean = isDestroyed || isFinishing
  @JavascriptInterface fun getTelemetryJson(): String = "{}"
  @JavascriptInterface fun saveEmergencyContact(json: String) {}
  @JavascriptInterface fun applyDeviceSettings(json: String) {}
  @JavascriptInterface fun onRegistrationStateChanged(registered: Boolean, registrationCode: String) {
    KioskPrefs.setRegistered(this@MainActivity, registered)
    if (registrationCode.isNotBlank()) { KioskPrefs.setRegistrationCode(this@MainActivity, registrationCode) }
    uiState = PairingStateMachine.onRegistrationBridgeUpdate(uiState, registered, registrationCode)
  }
}
`
  );
  await fs.writeFile(
    path.join(artifactsRoot, 'TV APK', 'app', 'src', 'main', 'java', 'com', 'adtv', 'kiosk', 'DeviceSyncClient.kt'),
    `class DeviceSyncClient {\n  fun triggerImmediateSync() {\n    if (!running.get()) return\n    try { scheduler?.execute { syncPlayerConfigOnce() } } catch (_: RejectedExecutionException) {}\n  }\n}\n`
  );
  await fs.writeFile(
    path.join(artifactsRoot, 'TV APK', 'app', 'src', 'main', 'java', 'com', 'adtv', 'kiosk', 'ApkUpdater.kt'),
    `object ApkUpdater {\n  private fun downloadAndHash(downloadUrl: String, outFile: File): String {\n    if (code !in 200..299) throw IOException("HTTP $code")\n    try { return "" } finally { conn.disconnect() }\n  }\n  private fun installSilently(context: Context, apkFile: File) {\n    try { session.commit(pi) } catch (e: Exception) { session.abandon(); throw e } finally { session.close() }\n  }\n}\n`
  );
  await fs.writeFile(
    path.join(artifactsRoot, 'TV APK', 'app', 'src', 'main', 'java', 'com', 'adtv', 'kiosk', 'logic', 'DeviceSettingsParser.kt'),
    `object DeviceSettingsParser {\n  private fun parseNetwork(obj: JSONObject?) {\n    val ssid = optSafeString(obj, "ssid").ifEmpty { optSafeString(obj, "wifiSsid") }\n    val proxy = optSafeString(obj, "proxy").ifEmpty { optSafeString(obj, "proxyUrl") }\n  }\n}\n`
  );
  await fs.writeFile(
    path.join(artifactsRoot, 'TV APK', 'app', 'src', 'main', 'java', 'com', 'adtv', 'kiosk', 'DeviceTelemetry.kt'),
    `// screenId ramTotalMb ramFreeMb storageTotalMb storageFreeMb uptimeSec softwareVersion resolution orientation hardwareVersion\n`
  );
  await fs.writeFile(
    path.join(artifactsRoot, 'TV APK', 'app', 'src', 'main', 'java', 'com', 'adtv', 'kiosk', 'KioskPrefs.kt'),
    `// SharedPreferences emergencyContact serverUrl trimEnd('/')\nobject KioskPrefs {\n  fun resolveServerUrl(context: Context, fetchedConfig: RemoteServerConfig? = null): ResolvedServerUrl {\n    return UrlNormalizer.resolveServerUrl(null, false, fetchedConfig?.serverUrl, fetchedConfig?.fallbackServerUrl, null, null, BuildConfig.DEFAULT_SERVER_URL)\n  }\n  fun saveRemoteConfig(context: Context, config: RemoteServerConfig) {}\n}\n`
  );
  await fs.writeFile(
    path.join(artifactsRoot, 'TV APK', 'app', 'src', 'main', 'java', 'com', 'adtv', 'kiosk', 'OfflineEmergencyView.kt'),
    `class OfflineEmergencyView {}\n`
  );
  await fs.writeFile(
    path.join(artifactsRoot, 'TV APK', 'app', 'src', 'main', 'java', 'com', 'adtv', 'kiosk', 'UnpairedOverlayView.kt'),
    `class UnpairedOverlayView {\n  fun render(state: KioskUiState, deviceId: String, resolvedServer: ResolvedServerUrl) {\n    val codeText = if (state.mode == ScreenMode.CONNECTING && state.registrationCode.isBlank()) { "......" } else { PairingStateMachine.formatCodeForDisplay(state.registrationCode) }\n  }\n}\n`
  );
  await fs.writeFile(
    path.join(artifactsRoot, 'TV APK', 'app', 'src', 'main', 'java', 'com', 'adtv', 'kiosk', 'ServerConfigLoader.kt'),
    `class ServerConfigLoader {\n  fun loadBlocking(context: Context): ResolvedServerUrl {\n    val fetched = fetchRemoteConfig(BuildConfig.CONFIG_URL)\n    if (fetched != null) { KioskPrefs.saveRemoteConfig(appCtx, fetched) }\n    return KioskPrefs.resolveServerUrl(appCtx, fetched)\n  }\n  private fun fetchRemoteConfig(configUrl: String): RemoteServerConfig? {\n    return try {\n      if (conn.responseCode !in 200..299) { return null }\n      ConfigParser.parseRemoteConfig(body)\n    } catch (e: Exception) { null }\n  }\n}\n`
  );
  await fs.writeFile(
    path.join(artifactsRoot, 'TV APK', 'app', 'src', 'test', 'java', 'com', 'adtv', 'kiosk', 'UrlNormalizerTest.kt'),
    `class UrlNormalizerTest {\n  fun t1() { UrlNormalizer.normalizeBaseUrl("  https://adtv-system-pnd.vercel.app///  "); "https://adtv-system-pnd.vercel.app"; "javascript:alert(1)"; "ftp://files.example.com"; buildApiUrl; buildPlayerUrl; ServerUrlSource.MANUAL_OVERRIDE; ServerUrlSource.REMOTE_CONFIG; ServerUrlSource.REMOTE_FALLBACK; ServerUrlSource.CACHED_CONFIG; ServerUrlSource.CACHED_FALLBACK; ServerUrlSource.BUILT_IN_DEFAULT }\n}\n`
  );
  await fs.writeFile(
    path.join(artifactsRoot, 'TV APK', 'app', 'src', 'test', 'java', 'com', 'adtv', 'kiosk', 'ConfigParserTest.kt'),
    `class ConfigParserTest {\n  fun t1() { ConfigParser.parseRemoteConfig(null); ConfigParser.parseRemoteConfig(""); ConfigParser.parseRemoteConfig("{not-json"); "javascript:void(0)"; "ftp://bad"; "https://adtv-system-pnd.vercel.app"; }\n}\n`
  );
  await fs.writeFile(
    path.join(artifactsRoot, 'TV APK', 'app', 'src', 'test', 'java', 'com', 'adtv', 'kiosk', 'PairingStateMachineTest.kt'),
    `class PairingStateMachineTest {\n  fun t1() { assertEquals("------", PairingStateMachine.formatCodeForDisplay("   ")) }\n}\n`
  );
}

export async function startContractStub(options = {}) {
  if (process.env.ADTV_E2E_MODE !== 'self-check') {
    throw new Error('contractStub.mjs must NEVER be started outside --self-check mode!');
  }

  const {
    envOverrides = {},
    adminUsername = 'e2e_admin',
    adminPassword = 'e2e_password_123',
    authSecret = 'e2e_auth_secret_123',
    dataDir: providedDataDir = null,
    socialLinksFile: providedSocialLinksFile = null,
    keepTempOnStop = false,
  } = options;

  const dataDir = providedDataDir || (await fs.mkdtemp(path.join(os.tmpdir(), 'adtv-stub-')));
  const uploadsDir = path.join(dataDir, 'uploads');
  const artifactsRoot = path.join(dataDir, 'stub-artifacts');
  const socialLinksFile =
    envOverrides.SOCIAL_LINKS_FILE || providedSocialLinksFile || path.join(dataDir, 'social-links.json');

  await fs.mkdir(uploadsDir, { recursive: true });
  await fs.mkdir(path.dirname(socialLinksFile), { recursive: true });
  await writeStubArtifacts(artifactsRoot);

  // Initialize social-links.json if missing or blank
  if (!fsSync.existsSync(socialLinksFile)) {
    await fs.writeFile(socialLinksFile, JSON.stringify({ links: [] }, null, 2));
  }

  const onlineWindowMs = Number(envOverrides.ADTV_ONLINE_WINDOW_MS || 65000);

  const tokens = new Set();
  let standardDriveConfig = null;
  if (envOverrides.GOOGLE_DRIVE_CONFIG) {
    try {
      standardDriveConfig = JSON.parse(envOverrides.GOOGLE_DRIVE_CONFIG);
    } catch {
      standardDriveConfig = null;
    }
  }

  const demoSvg1 =
    'data:image/svg+xml;utf8,' +
    encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450"><rect width="800" height="450" fill="#1e293b"/><text x="40" y="220" fill="#fff" font-size="36">AdTV Demo 1</text></svg>');
  const demoSvg2 =
    'data:image/svg+xml;utf8,' +
    encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450"><rect width="800" height="450" fill="#312e81"/><text x="40" y="220" fill="#fff" font-size="36">AdTV Demo 2</text></svg>');

  const mediaMap = new Map([
    [
      'media-demo-1',
      {
        id: 'media-demo-1',
        title: 'Demo Slide 1',
        type: 'image',
        url: demoSvg1,
        embed_url: null,
        filename: null,
        mime_type: 'image/svg+xml',
        size_bytes: demoSvg1.length,
        storage_account: 'local',
        storageProvider: 'local',
        created_at: Date.now(),
      },
    ],
    [
      'media-demo-2',
      {
        id: 'media-demo-2',
        title: 'Demo Slide 2',
        type: 'image',
        url: demoSvg2,
        embed_url: null,
        filename: null,
        mime_type: 'image/svg+xml',
        size_bytes: demoSvg2.length,
        storage_account: 'local',
        storageProvider: 'local',
        created_at: Date.now(),
      },
    ],
  ]);

  const playlistsMap = new Map([
    [
      'default-playlist',
      {
        id: 'default-playlist',
        name: 'Main Lobby Display',
        layout: 'lbar',
        ticker_text: 'Welcome to AdTV Digital Signage',
        ticker_speed: 35,
        bg_color: '#09090b',
        accent_color: '#6366f1',
        show_clock: 1,
        show_branding: 1,
        branding_title: 'AdTV Signage',
        sidebar_title: 'Info Panel',
        sidebar_body: 'Live signage demo',
        revision: 'rev-default-1',
        updated_at: Date.now(),
        items: [
          { id: 'pi-1', playlist_id: 'default-playlist', media_id: 'media-demo-1', duration_sec: 8, transition: 'fade', muted: 1, sort_order: 0 },
          { id: 'pi-2', playlist_id: 'default-playlist', media_id: 'media-demo-2', duration_sec: 8, transition: 'fade', muted: 1, sort_order: 1 },
        ],
      },
    ],
  ]);

  const devicesMap = new Map();
  const apkReleases = [];
  const usedCodes = new Set();
  const sseClients = new Map();
  const openControllers = new Set();
  let alertEvalChain = Promise.resolve();

  function parsePowerOnStub(val) {
    if (val === 0 || val === false) return 0;
    if (val === 1 || val === true) return 1;
    if (typeof val === 'string') {
      const s = val.trim().toLowerCase();
      if (s === '0' || s === 'false') return 0;
      if (s === '1' || s === 'true') return 1;
    }
    return null;
  }

  function parseStrictIntStub(val) {
    if (typeof val === 'number') return Number.isFinite(val) && Number.isInteger(val) ? val : null;
    if (typeof val === 'string' && val.trim() !== '') {
      const n = Number(val);
      return Number.isFinite(n) && Number.isInteger(n) ? n : null;
    }
    return null;
  }

  function generateUniqueCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let attempt = 0; attempt < 50; attempt += 1) {
      let code = '';
      for (let i = 0; i < 6; i += 1) {
        code += chars[crypto.randomInt(0, chars.length)];
      }
      if (!usedCodes.has(code)) {
        usedCodes.add(code);
        return code;
      }
    }
    const fallback = crypto.randomBytes(4).toString('hex').toUpperCase();
    usedCodes.add(fallback);
    return fallback;
  }

  function broadcastSSE(event, data, targetDeviceId = null) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    if (targetDeviceId) {
      const set = sseClients.get(targetDeviceId);
      if (set) for (const res of set) res.write(payload);
      return;
    }
    for (const set of sseClients.values()) {
      for (const res of set) res.write(payload);
    }
  }

  function hydratePlaylist(pl) {
    if (!pl) return null;
    const items = (pl.items || [])
      .map((it) => {
        const m = mediaMap.get(it.media_id);
        if (!m) return null;
        return {
          ...it,
          title: m.title,
          type: m.type,
          url: m.embed_url || m.url,
          original_url: m.url,
          embedUrl: m.embed_url || m.url,
          mime_type: m.mime_type,
        };
      })
      .filter(Boolean);
    return { ...pl, items };
  }

  async function readSocialLinksStore() {
    try {
      const raw = await fs.readFile(socialLinksFile, 'utf8');
      if (!raw.trim()) return { links: [] };
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return { links: parsed };
      return { links: Array.isArray(parsed?.links) ? parsed.links : [] };
    } catch {
      return { links: [] };
    }
  }

  async function writeSocialLinksStore(store) {
    await fs.writeFile(socialLinksFile, JSON.stringify(store, null, 2));
  }

  function ensureDeviceRecord(deviceId) {
    if (!devicesMap.has(deviceId)) {
      const code = generateUniqueCode();
      devicesMap.set(deviceId, {
        id: deviceId,
        name: 'Unpaired Screen',
        location: '',
        playlist_id: null,
        registered: 0,
        registration_code: code,
        registered_at: null,
        registered_by: null,
        power_on: 1,
        network_settings: {},
        sound_display_settings: defaultSoundDisplay(),
        working_hours: defaultWorkingHours(),
        emergency_contact: defaultEmergencyContact(),
        drive_config: null,
        offline_alert_minutes: 0,
        offline_alert_email: '',
        offline_alert_sent_at: null,
        version_code: 0,
        version_name: 'unknown',
        is_device_owner: 0,
        ip_address: '',
        resolution: '',
        orientation: 'landscape',
        current_slide: '',
        ram_total_mb: 0,
        ram_free_mb: 0,
        storage_total_mb: 0,
        storage_free_mb: 0,
        uptime_sec: 0,
        software_version: '',
        hardware_version: '',
        last_seen: 0,
        reload_at: 0,
        apk_check_at: 0,
        settings_revision: 1,
      });
    }
    return devicesMap.get(deviceId);
  }

  function sanitizeDeviceForAdmin(d, now) {
    return {
      ...d,
      drive_config: maskDriveConfig(d.drive_config),
      last_seen: Number(d.last_seen || 0),
      online: Number(d.last_seen || 0) > 0 && now - Number(d.last_seen) < onlineWindowMs,
      sseConnected: Boolean(sseClients.get(d.id)?.size),
    };
  }

  function checkAuth(req) {
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    return Boolean(token && tokens.has(token));
  }

  function buildPlayerPayload(d) {
    const isReg = d.registered === 1;
    let playlist = null;
    if (isReg) {
      const targetPl =
        (d.playlist_id && playlistsMap.get(d.playlist_id)) ||
        playlistsMap.get('default-playlist') ||
        Array.from(playlistsMap.values())[0] ||
        null;
      playlist = hydratePlaylist(targetPl);
    }
    const cleanDevice = {
      ...d,
      drive_config: maskDriveConfig(d.drive_config),
    };
    return {
      registered: isReg,
      registrationCode: d.registration_code,
      device: cleanDevice,
      playlist,
      emergencyContact: d.emergency_contact || defaultEmergencyContact(),
      serverTime: Date.now(),
    };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = parsedUrl.pathname;
      const method = req.method || 'GET';

      if (method === 'GET' && pathname === '/api/health') {
        return jsonRes(res, 200, { ok: true, backend: 'stub-self-check', vercel: false });
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const raw = await readRawBody(req);
        let body = {};
        try {
          body = JSON.parse(raw.toString('utf8') || '{}');
        } catch {
          return jsonRes(res, 400, { error: 'Invalid JSON' });
        }
        if (body.username !== adminUsername || body.password !== adminPassword) {
          return jsonRes(res, 401, { error: 'Invalid credentials' });
        }
        const token = crypto.createHmac('sha256', authSecret).update(`${adminUsername}:${Date.now()}:${crypto.randomUUID()}`).digest('hex');
        tokens.add(token);
        return jsonRes(res, 200, { token, username: adminUsername });
      }

      if (method === 'GET' && pathname === '/api/auth/me') {
        if (!checkAuth(req)) return jsonRes(res, 401, { error: 'Unauthorized' });
        return jsonRes(res, 200, { username: adminUsername, backend: 'stub-self-check' });
      }

      if (method === 'GET' && pathname === '/api/events') {
        const deviceId = parsedUrl.searchParams.get('deviceId') || 'default-tv';
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        if (!sseClients.has(deviceId)) sseClients.set(deviceId, new Set());
        sseClients.get(deviceId).add(res);
        res.write(`event: connected\ndata: ${JSON.stringify({ deviceId, ts: Date.now() })}\n\n`);
        req.on('close', () => {
          const set = sseClients.get(deviceId);
          if (set) {
            set.delete(res);
            if (set.size === 0) sseClients.delete(deviceId);
          }
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/player/register-session') {
        const raw = await readRawBody(req);
        const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        const deviceId = String(body.deviceId || `tv-${crypto.randomUUID().slice(0, 6)}`).trim();
        const d = ensureDeviceRecord(deviceId);
        return jsonRes(res, 200, buildPlayerPayload(d));
      }

      const playerRevMatch = pathname.match(/^\/api\/player\/([^/]+)\/revision$/);
      if (method === 'GET' && playerRevMatch) {
        const deviceId = decodeURIComponent(playerRevMatch[1]);
        const d = ensureDeviceRecord(deviceId);
        const isReg = d.registered === 1;
        const pl = isReg
          ? playlistsMap.get(d.playlist_id || 'default-playlist') || Array.from(playlistsMap.values())[0] || null
          : null;
        return jsonRes(res, 200, {
          registered: isReg,
          playlistId: pl ? pl.id : null,
          revision: pl ? pl.revision : '',
          settingsRevision: d.settings_revision,
          powerOn: Boolean(d.power_on),
          reloadAt: d.reload_at,
          apkCheckAt: d.apk_check_at,
        });
      }

      const playerMatch = pathname.match(/^\/api\/player\/([^/]+)$/);
      if (method === 'GET' && playerMatch) {
        const deviceId = decodeURIComponent(playerMatch[1]);
        const d = ensureDeviceRecord(deviceId);
        return jsonRes(res, 200, buildPlayerPayload(d));
      }

      const hbMatch = pathname.match(/^\/api\/devices\/([^/]+)\/heartbeat$/);
      if (method === 'POST' && hbMatch) {
        const deviceId = decodeURIComponent(hbMatch[1]);
        const raw = await readRawBody(req);
        let body = {};
        try {
          body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        } catch {
          return jsonRes(res, 400, { error: 'Invalid JSON' });
        }
        const d = ensureDeviceRecord(deviceId);
        const now = Date.now();
        const numNonNeg = (v, fallback) => {
          if (v === undefined || v === null) return fallback;
          const n = Number(v);
          return Number.isFinite(n) && n >= 0 ? n : 0;
        };
        const ip =
          body.ipAddress ||
          req.headers['x-forwarded-for']?.toString().split(',')[0].trim() ||
          req.socket?.remoteAddress ||
          '127.0.0.1';

        d.version_code = numNonNeg(body.versionCode, d.version_code);
        d.version_name = String(body.versionName ?? d.version_name ?? 'unknown').slice(0, 256);
        d.is_device_owner = body.isDeviceOwner ? 1 : 0;
        d.ip_address = String(ip).slice(0, 128);
        d.resolution = String(body.resolution ?? d.resolution ?? '').slice(0, 64);
        d.current_slide = String(body.currentSlide ?? d.current_slide ?? '').slice(0, 512);
        d.ram_total_mb = numNonNeg(body.ramTotalMb, d.ram_total_mb);
        d.ram_free_mb = numNonNeg(body.ramFreeMb, d.ram_free_mb);
        d.storage_total_mb = numNonNeg(body.storageTotalMb, d.storage_total_mb);
        d.storage_free_mb = numNonNeg(body.storageFreeMb, d.storage_free_mb);
        d.uptime_sec = numNonNeg(body.uptimeSec, d.uptime_sec);
        d.software_version = String(body.softwareVersion ?? d.software_version ?? d.version_name ?? '').slice(0, 256);
        d.orientation = String(body.orientation ?? d.orientation ?? 'landscape').slice(0, 64);
        d.hardware_version = String(body.hardwareVersion ?? d.hardware_version ?? '').slice(0, 512);
        d.last_seen = now;
        d.offline_alert_sent_at = null;
        return jsonRes(res, 200, { ok: true, serverTime: now });
      }

      if (pathname.startsWith('/uploads/')) {
        const safe = path.basename(pathname);
        const full = path.join(uploadsDir, safe);
        if (!fsSync.existsSync(full)) return jsonRes(res, 404, { error: 'Not found' });
        const buf = await fs.readFile(full);
        const ext = path.extname(safe).toLowerCase();
        const safeInline = new Set([
          '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.avif',
          '.mp4', '.webm', '.mov', '.m4v', '.ogv', '.pdf',
        ]);
        const headers = {
          'Content-Type': ext === '.svg' ? 'image/svg+xml' : 'application/octet-stream',
          'Content-Length': buf.length,
          'X-Content-Type-Options': 'nosniff',
        };
        if (!safeInline.has(ext)) {
          headers['Content-Security-Policy'] = "sandbox; default-src 'none'";
          headers['Content-Disposition'] = 'attachment';
        }
        res.writeHead(200, headers);
        return res.end(buf);
      }

      if (method === 'GET' && pathname === '/api/apk/latest') {
        if (apkReleases.length === 0) return jsonRes(res, 404, { error: 'No APK release published yet' });
        const latest = [...apkReleases].sort((a, b) => b.version_code - a.version_code)[0];
        const rawProto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim().toLowerCase();
        const proto = rawProto === 'https' || rawProto === 'http' ? rawProto : 'http';
        const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1').split(',')[0].trim();
        const host = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost) ? rawHost : (req.headers.host || '127.0.0.1');
        return jsonRes(res, 200, {
          id: latest.id,
          versionCode: latest.version_code,
          versionName: latest.version_name,
          filename: latest.filename,
          sizeBytes: latest.size_bytes,
          sha256: latest.sha256,
          changelog: latest.changelog,
          mandatory: Boolean(latest.mandatory),
          downloadUrl: latest.download_url || `${proto}://${host}/api/apk/download/${encodeURIComponent(latest.filename)}`,
          createdAt: latest.created_at,
        });
      }

      if (pathname.startsWith('/api/admin/')) {
        if (!checkAuth(req)) return jsonRes(res, 401, { error: 'Unauthorized' });
      }

      if (method === 'GET' && pathname === '/api/admin/dashboard') {
        const now = Number(parsedUrl.searchParams.get('now') || envOverrides.ADTV_TEST_NOW_MS || Date.now());
        const list = Array.from(devicesMap.values()).map((d) => sanitizeDeviceForAdmin(d, now));
        const total = list.length;
        const online = list.filter((d) => d.online).length;
        const offline = total - online;
        const registered = list.filter((d) => d.registered === 1).length;
        const unregistered = total - registered;
        return jsonRes(res, 200, { stats: { total, online, offline, registered, unregistered } });
      }

      if (method === 'GET' && pathname === '/api/admin/devices') {
        const now = Number(parsedUrl.searchParams.get('now') || envOverrides.ADTV_TEST_NOW_MS || Date.now());
        return jsonRes(
          res,
          200,
          Array.from(devicesMap.values()).map((d) => sanitizeDeviceForAdmin(d, now))
        );
      }

      if (method === 'POST' && pathname === '/api/admin/devices/register') {
        const raw = await readRawBody(req);
        const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        const normalized = String(body.registrationCode || '')
          .trim()
          .toUpperCase()
          .replace(/[-\s]/g, '');
        if (!normalized) return jsonRes(res, 400, { error: 'registrationCode is required' });

        const targetDev = Array.from(devicesMap.values()).find((d) => d.registration_code === normalized);
        if (!targetDev) return jsonRes(res, 404, { error: 'Invalid registration code' });
        if (targetDev.registered === 1) return jsonRes(res, 409, { error: 'Screen already registered' });

        targetDev.registered = 1;
        targetDev.registered_by = adminUsername;
        targetDev.registered_at = Date.now();
        if (body.name) targetDev.name = String(body.name).trim();
        if (body.location !== undefined) targetDev.location = String(body.location).trim();
        targetDev.playlist_id = body.playlist_id || 'default-playlist';
        if (body.drive_config !== undefined) targetDev.drive_config = body.drive_config;
        targetDev.settings_revision += 1;

        broadcastSSE('registered', { deviceId: targetDev.id, ts: Date.now() }, targetDev.id);
        broadcastSSE(
          'config-updated',
          { deviceId: targetDev.id, settingsRevision: targetDev.settings_revision, ts: Date.now() },
          targetDev.id
        );
        return jsonRes(res, 200, { device: sanitizeDeviceForAdmin(targetDev, Date.now()) });
      }

      if (method === 'POST' && pathname === '/api/admin/devices') {
        const raw = await readRawBody(req);
        const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        const id = String(body.id || `tv-${crypto.randomUUID().slice(0, 6)}`).trim();
        const d = ensureDeviceRecord(id);
        d.name = String(body.name || id).trim();
        d.location = String(body.location || '').trim();
        d.playlist_id = body.playlist_id || 'default-playlist';
        d.registered = body.registered === 0 ? 0 : 1;
        d.registered_at = d.registered ? Date.now() : null;
        return jsonRes(res, 201, sanitizeDeviceForAdmin(d, Date.now()));
      }

      const devCmdMatch = pathname.match(/^\/api\/admin\/devices\/([^/]+)\/command$/);
      if (method === 'POST' && devCmdMatch) {
        const id = decodeURIComponent(devCmdMatch[1]);
        const raw = await readRawBody(req);
        const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return jsonRes(res, 400, { error: 'Request body must be a JSON object' });
        }
        const cmd = body.command === undefined ? 'reload' : body.command;
        if (typeof cmd !== 'string' || !['reload', 'apk-update', 'power-off', 'power-on'].includes(cmd)) {
          return jsonRes(res, 400, { error: 'Unknown command' });
        }
        if (id !== 'all' && !devicesMap.has(id)) {
          return jsonRes(res, 404, { error: 'Device not found' });
        }
        const targets = id === 'all' ? Array.from(devicesMap.values()) : [devicesMap.get(id)];
        const now = Date.now();
        for (const d of targets) {
          if (cmd === 'reload') d.reload_at = now;
          if (cmd === 'apk-update') d.apk_check_at = now;
          if (cmd === 'power-off') d.power_on = 0;
          if (cmd === 'power-on') d.power_on = 1;
          d.settings_revision += 1;
        }
        broadcastSSE(cmd, { ts: now, deviceId: id }, id === 'all' ? null : id);
        if (cmd === 'power-off' || cmd === 'power-on') {
          broadcastSSE('config-updated', { ts: now, deviceId: id, command: cmd }, id === 'all' ? null : id);
        }
        return jsonRes(res, 200, { ok: true, command: cmd, target: id });
      }

      const devMatch = pathname.match(/^\/api\/admin\/devices\/([^/]+)$/);
      if (method === 'PUT' && devMatch) {
        const id = decodeURIComponent(devMatch[1]);
        const d = devicesMap.get(id);
        if (!d) return jsonRes(res, 404, { error: 'Device not found' });
        const raw = await readRawBody(req);
        const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};

        if (body.emergency_contact !== undefined && (typeof body.emergency_contact !== 'object' || body.emergency_contact === null || Array.isArray(body.emergency_contact))) {
          return jsonRes(res, 400, { error: 'Invalid emergency_contact object' });
        }
        if (body.working_hours !== undefined) {
          const wh = body.working_hours;
          if (typeof wh !== 'object' || wh === null) return jsonRes(res, 400, { error: 'Invalid working_hours' });
          const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;
          if ((wh.start && !timeRe.test(wh.start)) || (wh.end && !timeRe.test(wh.end))) {
            return jsonRes(res, 400, { error: 'Invalid working_hours time format' });
          }
          if (Array.isArray(wh.days) && wh.days.some((day) => typeof day !== 'number' || day < 1 || day > 7)) {
            return jsonRes(res, 400, { error: 'Invalid working_hours days' });
          }
        }
        if (body.sound_display_settings !== undefined) {
          const sd = body.sound_display_settings;
          if (typeof sd !== 'object' || sd === null) return jsonRes(res, 400, { error: 'Invalid sound_display_settings' });
          const clamped = { ...d.sound_display_settings, ...sd };
          if (typeof clamped.volume === 'number') clamped.volume = Math.max(0, Math.min(100, clamped.volume));
          if (typeof clamped.brightness === 'number') clamped.brightness = Math.max(0, Math.min(100, clamped.brightness));
          if (clamped.orientation && !['landscape', 'portrait', 'auto'].includes(clamped.orientation)) {
            return jsonRes(res, 400, { error: 'Invalid orientation' });
          }
          d.sound_display_settings = clamped;
        }

        if (body.name !== undefined) d.name = String(body.name);
        if (body.location !== undefined) d.location = String(body.location);
        if (body.playlist_id !== undefined) d.playlist_id = body.playlist_id;
        if (body.power_on !== undefined) {
          const parsedPwr = parsePowerOnStub(body.power_on);
          if (parsedPwr === null) return jsonRes(res, 400, { error: 'power_on must be a boolean or 0/1' });
          d.power_on = parsedPwr;
        }
        if (body.network_settings !== undefined) d.network_settings = body.network_settings;
        if (body.working_hours !== undefined) d.working_hours = body.working_hours;
        if (body.offline_alert_minutes !== undefined) d.offline_alert_minutes = Number(body.offline_alert_minutes);
        if (body.offline_alert_email !== undefined) d.offline_alert_email = String(body.offline_alert_email || '');
        if (body.emergency_contact !== undefined) d.emergency_contact = body.emergency_contact;
        if (body.drive_config !== undefined) d.drive_config = body.drive_config;

        d.settings_revision += 1;
        broadcastSSE('config-updated', { deviceId: id, settingsRevision: d.settings_revision, ts: Date.now() }, id);
        return jsonRes(res, 200, sanitizeDeviceForAdmin(d, Date.now()));
      }

      if (method === 'DELETE' && devMatch) {
        const id = decodeURIComponent(devMatch[1]);
        devicesMap.delete(id);
        return jsonRes(res, 200, { ok: true });
      }

      if (method === 'GET' && pathname === '/api/admin/storage/drive') {
        return jsonRes(res, 200, maskDriveConfig(standardDriveConfig) || { enabled: false, mode: 'mock', folderId: '' });
      }

      if (method === 'PUT' && pathname === '/api/admin/storage/drive') {
        const raw = await readRawBody(req);
        const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        standardDriveConfig = body;
        return jsonRes(res, 200, maskDriveConfig(standardDriveConfig));
      }

      if (method === 'GET' && pathname === '/api/admin/media') {
        await readSocialLinksStore();
        return jsonRes(res, 200, Array.from(mediaMap.values()));
      }

      if (method === 'POST' && pathname === '/api/admin/media/upload') {
        const raw = await readRawBody(req);
        const { fields, file } = parseMultipart(raw, req.headers['content-type']);
        if (!file) return jsonRes(res, 400, { error: 'No file uploaded' });
        const storageMode = fields.storageMode || 'auto';
        if (!['auto', 'screen', 'standard'].includes(storageMode)) {
          return jsonRes(res, 400, { error: 'Invalid storageMode' });
        }
        const screenId = fields.screenId || null;
        const screen = screenId ? devicesMap.get(screenId) : null;
        const hasScreenDrive = Boolean(screen?.drive_config?.enabled);
        const hasStandardDrive = Boolean(standardDriveConfig?.enabled);

        if (storageMode === 'screen' && !hasScreenDrive) {
          return jsonRes(res, 400, { error: 'Per-screen Google Drive is not configured for this screen' });
        }

        let storageAccount = 'local';
        let storageProvider = 'local';
        let activeDriveCfg = null;
        if (storageMode === 'screen' || (storageMode === 'auto' && hasScreenDrive)) {
          storageAccount = 'screen';
          storageProvider = 'google-drive-screen';
          activeDriveCfg = screen.drive_config;
        } else if (storageMode === 'standard' || (storageMode === 'auto' && hasStandardDrive)) {
          storageAccount = 'standard';
          storageProvider = 'google-drive-standard';
          activeDriveCfg = standardDriveConfig;
        }

        if (storageAccount !== 'local' && activeDriveCfg && activeDriveCfg.mode !== 'mock') {
          if (!activeDriveCfg.tokenUrl) {
            return jsonRes(res, 502, { error: 'Google Drive OAuth tokenUrl/credentials unavailable' });
          }
          try {
            const tokenResp = await fetch(activeDriveCfg.tokenUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: 'grant_type=refresh_token',
            });
            if (!tokenResp.ok) {
              return jsonRes(res, 502, { error: `Google Drive OAuth token failed (${tokenResp.status})` });
            }
            if (activeDriveCfg.uploadUrl) {
              const uploadResp = await fetch(activeDriveCfg.uploadUrl, {
                method: 'POST',
                body: file.buffer,
              });
              if (!uploadResp.ok) {
                return jsonRes(res, 502, { error: `Google Drive upload failed (${uploadResp.status})` });
              }
            }
          } catch (driveErr) {
            return jsonRes(res, 502, {
              error: `Google Drive transport failed: ${driveErr instanceof Error ? driveErr.message : String(driveErr)}`,
            });
          }
        }

        const rawMime = String(file.mimetype || '');
        const mime = rawMime.split(';')[0].trim().toLowerCase();
        const ext = path.extname(String(file.originalname || '').trim()).toLowerCase();
        const imgExts = {
          '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
          '.webp': 'image/webp', '.svg': 'image/svg+xml', '.svgz': 'image/svg+xml',
          '.bmp': 'image/bmp', '.avif': 'image/avif', '.ico': 'image/x-icon',
        };
        const safeImgMimes = new Set([...Object.values(imgExts), 'image/jpg', 'image/x-png', 'image/pjpeg', 'image/x-ms-bmp', 'image/vnd.microsoft.icon']);
        const vidExts = {
          '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v': 'video/x-m4v',
          '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo', '.ogv': 'video/ogg',
          '.mpeg': 'video/mpeg', '.mpg': 'video/mpeg', '.3gp': 'video/3gpp',
        };
        const safeVidMimes = new Set([...Object.values(vidExts), 'video/mp4v-es']);

        let type = null;
        let resolvedMime = mime;
        if (mime.startsWith('image/')) {
          if (!safeImgMimes.has(mime) || (ext !== '' && !imgExts[ext])) {
            return jsonRes(res, 400, { error: `Unsupported image upload (${mime} / ${ext})` });
          }
          type = 'image';
        } else if (mime.startsWith('video/')) {
          if (!safeVidMimes.has(mime) || (ext !== '' && !vidExts[ext])) {
            return jsonRes(res, 400, { error: `Unsupported video upload (${mime} / ${ext})` });
          }
          type = 'video';
        } else if (mime === 'application/pdf' || mime === 'application/x-pdf') {
          if (ext !== '' && ext !== '.pdf') {
            return jsonRes(res, 400, { error: `Unsupported PDF upload (${ext})` });
          }
          type = 'document';
          resolvedMime = 'application/pdf';
        } else if (!mime || mime === 'application/octet-stream' || mime === 'binary/octet-stream') {
          if (ext === '.pdf') {
            type = 'document';
            resolvedMime = 'application/pdf';
          } else if (imgExts[ext]) {
            type = 'image';
            resolvedMime = imgExts[ext];
          } else if (vidExts[ext]) {
            type = 'video';
            resolvedMime = vidExts[ext];
          }
        }
        if (!type) {
          return jsonRes(res, 400, { error: `Unsupported file type (${mime || ext || 'unknown'})` });
        }

        const id = `media-${crypto.randomUUID().slice(0, 8)}`;
        const storedName = `${Date.now()}-${id}${ext}`;
        await fs.writeFile(path.join(uploadsDir, storedName), file.buffer);
        const url =
          storageAccount === 'local'
            ? `/uploads/${storedName}`
            : `https://drive.google.com/uc?id=mock-${storageAccount}-${id}`;

        const created = {
          id,
          title: (fields.title || file.originalname).trim(),
          type,
          url,
          embed_url: null,
          filename: storedName,
          mime_type: resolvedMime,
          size_bytes: file.size,
          storage_account: storageAccount,
          storageProvider,
          screen_id: screenId,
          created_at: Date.now(),
        };
        mediaMap.set(id, created);
        return jsonRes(res, 201, created);
      }

      if (method === 'POST' && pathname === '/api/admin/media/url') {
        const raw = await readRawBody(req);
        const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        const title = String(body.title || '').trim();
        const urlStr = String(body.url || '').trim();
        const type = body.type === undefined ? 'web' : body.type;
        if (!title || !urlStr) return jsonRes(res, 400, { error: 'title and url are required' });
        if (!['image', 'video', 'document', 'web', 'youtube', 'tiktok', 'instagram'].includes(type)) {
          return jsonRes(res, 400, { error: 'Invalid media type' });
        }
        let parsedUrl;
        try {
          parsedUrl = new URL(urlStr);
        } catch {
          return jsonRes(res, 400, { error: 'Malformed URL' });
        }
        if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
          return jsonRes(res, 400, { error: 'Unsafe URL protocol' });
        }

        let embedUrl = null;
        if (['youtube', 'tiktok', 'instagram'].includes(type)) {
          const social = parseSocialUrl(urlStr, type);
          if (!social) return jsonRes(res, 400, { error: `Invalid ${type} URL` });
          embedUrl = social.embedUrl;
          const id = `media-${crypto.randomUUID().slice(0, 8)}`;
          const store = await readSocialLinksStore();
          store.links.push({
            id,
            title,
            type,
            url: urlStr,
            embedUrl: social.embedUrl,
            externalId: social.externalId,
            createdAt: Date.now(),
          });
          await writeSocialLinksStore(store);

          const created = {
            id,
            title,
            type,
            url: urlStr,
            embedUrl: social.embedUrl,
            embed_url: social.embedUrl,
            filename: null,
            mime_type: null,
            size_bytes: 0,
            storage_account: 'social-json',
            created_at: Date.now(),
          };
          mediaMap.set(id, created);
          return jsonRes(res, 201, created);
        }

        const id = `media-${crypto.randomUUID().slice(0, 8)}`;
        const created = {
          id,
          title,
          type,
          url: urlStr,
          embed_url: embedUrl,
          filename: null,
          mime_type: type === 'document' ? 'application/pdf' : null,
          size_bytes: 0,
          storage_account: 'external',
          created_at: Date.now(),
        };
        mediaMap.set(id, created);
        return jsonRes(res, 201, created);
      }

      const mediaMatch = pathname.match(/^\/api\/admin\/media\/([^/]+)$/);
      if (method === 'DELETE' && mediaMatch) {
        const id = decodeURIComponent(mediaMatch[1]);
        const m = mediaMap.get(id);
        if (!m) return jsonRes(res, 404, { error: 'Media not found' });
        mediaMap.delete(id);
        if (m.filename) {
          const fp = path.join(uploadsDir, m.filename);
          if (fsSync.existsSync(fp)) await fs.unlink(fp);
        }
        if (['youtube', 'tiktok', 'instagram'].includes(m.type)) {
          const store = await readSocialLinksStore();
          store.links = store.links.filter((l) => l.id !== id);
          await writeSocialLinksStore(store);
        }
        for (const pl of playlistsMap.values()) {
          const before = pl.items.length;
          pl.items = pl.items
            .filter((it) => it.media_id !== id)
            .map((it, idx) => ({ ...it, sort_order: idx }));
          if (pl.items.length !== before) {
            pl.revision = crypto.randomUUID().slice(0, 8);
            pl.updated_at = Date.now();
          }
        }
        broadcastSSE('config-updated', { reason: 'media-deleted', ts: Date.now() });
        return jsonRes(res, 200, { ok: true });
      }

      if (method === 'GET' && pathname === '/api/admin/playlists') {
        return jsonRes(
          res,
          200,
          Array.from(playlistsMap.values()).map((pl) => hydratePlaylist(pl))
        );
      }

      if (method === 'POST' && pathname === '/api/admin/playlists') {
        const raw = await readRawBody(req);
        const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        const showClock = body.show_clock !== undefined ? parsePowerOnStub(body.show_clock) : 1;
        if (showClock === null) {
          return jsonRes(res, 400, { error: 'show_clock must be a boolean or 0/1' });
        }
        const showBranding = body.show_branding !== undefined ? parsePowerOnStub(body.show_branding) : 1;
        if (showBranding === null) {
          return jsonRes(res, 400, { error: 'show_branding must be a boolean or 0/1' });
        }
        const id = `pl-${crypto.randomUUID().slice(0, 8)}`;
        const pl = {
          id,
          name: body.name || 'New Playlist',
          layout: body.layout || 'fullscreen',
          ticker_text: body.ticker_text || '',
          ticker_speed: Number(body.ticker_speed || 35),
          bg_color: body.bg_color || '#09090b',
          accent_color: body.accent_color || '#6366f1',
          show_clock: showClock,
          show_branding: showBranding,
          branding_title: body.branding_title || 'AdTV Signage',
          sidebar_title: body.sidebar_title || 'Info Panel',
          sidebar_body: body.sidebar_body || '',
          revision: crypto.randomUUID().slice(0, 8),
          updated_at: Date.now(),
          items: [],
        };
        playlistsMap.set(id, pl);
        return jsonRes(res, 201, hydratePlaylist(pl));
      }

      const plItemsMatch = pathname.match(/^\/api\/admin\/playlists\/([^/]+)\/items$/);
      if (method === 'PUT' && plItemsMatch) {
        const id = decodeURIComponent(plItemsMatch[1]);
        const pl = playlistsMap.get(id);
        if (!pl) return jsonRes(res, 404, { error: 'Playlist not found' });
        const raw = await readRawBody(req);
        const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        const incoming = Array.isArray(body.items) ? body.items : [];
        const normalized = [];
        for (let idx = 0; idx < incoming.length; idx += 1) {
          const it = incoming[idx];
          if (!it?.media_id || !mediaMap.has(it.media_id)) {
            return jsonRes(res, 400, { error: `Unknown media_id: ${it?.media_id}` });
          }
          const rawDur = Number(it.duration_sec ?? 10);
          if (!Number.isFinite(rawDur) || rawDur < 2) {
            return jsonRes(res, 400, { error: 'duration_sec must be >= 2' });
          }
          normalized.push({
            id: `pi-${crypto.randomUUID().slice(0, 6)}`,
            playlist_id: id,
            media_id: it.media_id,
            duration_sec: Math.round(rawDur),
            transition: ['fade', 'slide', 'zoom', 'none'].includes(it.transition) ? it.transition : 'fade',
            muted: it.muted === false || it.muted === 0 ? 0 : 1,
            sort_order: idx,
          });
        }
        pl.items = normalized;
        pl.revision = crypto.randomUUID().slice(0, 8);
        pl.updated_at = Date.now();
        broadcastSSE('config-updated', { playlistId: id, revision: pl.revision, ts: Date.now() });
        return jsonRes(res, 200, hydratePlaylist(pl));
      }

      const plMatch = pathname.match(/^\/api\/admin\/playlists\/([^/]+)$/);
      if (method === 'PUT' && plMatch) {
        const id = decodeURIComponent(plMatch[1]);
        const pl = playlistsMap.get(id);
        if (!pl) return jsonRes(res, 404, { error: 'Playlist not found' });
        const raw = await readRawBody(req);
        const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        const showClock = body.show_clock !== undefined ? parsePowerOnStub(body.show_clock) : pl.show_clock;
        if (showClock === null) {
          return jsonRes(res, 400, { error: 'show_clock must be a boolean or 0/1' });
        }
        const showBranding = body.show_branding !== undefined ? parsePowerOnStub(body.show_branding) : pl.show_branding;
        if (showBranding === null) {
          return jsonRes(res, 400, { error: 'show_branding must be a boolean or 0/1' });
        }
        Object.assign(pl, {
          name: body.name ?? pl.name,
          layout: body.layout ?? pl.layout,
          ticker_text: body.ticker_text ?? pl.ticker_text,
          ticker_speed: body.ticker_speed ?? pl.ticker_speed,
          bg_color: body.bg_color ?? pl.bg_color,
          accent_color: body.accent_color ?? pl.accent_color,
          show_clock: showClock,
          show_branding: showBranding,
          sidebar_title: body.sidebar_title ?? pl.sidebar_title,
          sidebar_body: body.sidebar_body ?? pl.sidebar_body,
          branding_title: body.branding_title ?? pl.branding_title,
          revision: crypto.randomUUID().slice(0, 8),
          updated_at: Date.now(),
        });
        broadcastSSE('config-updated', { playlistId: id, revision: pl.revision, ts: Date.now() });
        return jsonRes(res, 200, hydratePlaylist(pl));
      }

      if (method === 'DELETE' && plMatch) {
        const id = decodeURIComponent(plMatch[1]);
        if (!playlistsMap.has(id)) return jsonRes(res, 404, { error: 'Playlist not found' });
        if (id === 'default-playlist' || playlistsMap.size <= 1) {
          return jsonRes(res, 409, { error: 'Cannot delete the default or last remaining playlist' });
        }
        playlistsMap.delete(id);
        broadcastSSE('config-updated', { reason: 'playlist-deleted', ts: Date.now() });
        return jsonRes(res, 200, { ok: true });
      }

      if (method === 'POST' && pathname === '/api/admin/apk/upload') {
        const raw = await readRawBody(req);
        const { fields, file } = parseMultipart(raw, req.headers['content-type']);
        if (!file) return jsonRes(res, 400, { error: 'No APK file uploaded' });
        const versionCode = parseStrictIntStub(fields.versionCode);
        const versionName = String(fields.versionName || '').trim();
        if (versionCode === null || versionCode < 1 || !versionName) {
          return jsonRes(res, 400, { error: 'Valid integer versionCode >= 1 and versionName are required' });
        }
        if (apkReleases.some((r) => r.version_code === versionCode)) {
          return jsonRes(res, 409, { error: 'Duplicate versionCode' });
        }
        const sha256 = crypto.createHash('sha256').update(file.buffer).digest('hex');
        const created = {
          id: `apk-${crypto.randomUUID().slice(0, 8)}`,
          version_code: versionCode,
          version_name: versionName,
          filename: `${Date.now()}-${file.originalname}`,
          download_url: null,
          size_bytes: file.size,
          sha256,
          changelog: String(fields.changelog || '').trim(),
          mandatory: fields.mandatory === 'true' ? 1 : 0,
          created_at: Date.now(),
        };
        apkReleases.push(created);
        return jsonRes(res, 201, created);
      }

      if (method === 'POST' && pathname === '/api/admin/apk/url') {
        const raw = await readRawBody(req);
        const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return jsonRes(res, 400, { error: 'Request body must be a JSON object' });
        }
        const versionCode = parseStrictIntStub(body.versionCode);
        const versionName = typeof body.versionName === 'string' ? body.versionName.trim() : '';
        const downloadUrl = typeof body.downloadUrl === 'string' ? body.downloadUrl.trim() : '';
        if (versionCode === null || versionCode < 1 || !versionName || !downloadUrl) {
          return jsonRes(res, 400, { error: 'Valid integer versionCode >= 1, versionName, and downloadUrl are required' });
        }
        let parsedApkUrl;
        try {
          parsedApkUrl = new URL(downloadUrl);
        } catch {
          return jsonRes(res, 400, { error: 'Invalid downloadUrl' });
        }
        if (!['http:', 'https:'].includes(parsedApkUrl.protocol)) {
          return jsonRes(res, 400, { error: 'Unsafe downloadUrl protocol' });
        }
        if (apkReleases.some((r) => r.version_code === versionCode)) {
          return jsonRes(res, 409, { error: 'Duplicate versionCode' });
        }
        const created = {
          id: `apk-${crypto.randomUUID().slice(0, 8)}`,
          version_code: versionCode,
          version_name: versionName,
          filename: path.basename(downloadUrl.split('?')[0]) || `adtv-${versionName}.apk`,
          download_url: downloadUrl,
          size_bytes: 0,
          sha256: String(body.sha256 || '').trim().toLowerCase(),
          changelog: String(body.changelog || '').trim(),
          mandatory: body.mandatory ? 1 : 0,
          created_at: Date.now(),
        };
        apkReleases.push(created);
        return jsonRes(res, 201, created);
      }

      if (method === 'POST' && pathname === '/api/admin/alerts/check') {
        const raw = await readRawBody(req);
        const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        const now = Number(body.now || Date.now());
        const useSmtp =
          String(envOverrides.ALERT_MAIL_TRANSPORT || '').toLowerCase() === 'smtp' &&
          Boolean(envOverrides.SMTP_HOST);

        const result = await (alertEvalChain = alertEvalChain.catch(() => {}).then(async () => {
          const sent = [];
          const errors = [];
          let evaluated = 0;

          for (const d of devicesMap.values()) {
            if (d.registered !== 1) continue;
            const mins = Number(d.offline_alert_minutes || 0);
            const email = String(d.offline_alert_email || '').trim();
            if (mins <= 0 || !email || !email.includes('@')) continue;
            if (!d.last_seen || d.last_seen <= 0) continue;
            if (d.offline_alert_sent_at) continue;
            evaluated += 1;
            const thresholdMs = Math.round(mins * 60_000);
            const snapLastSeen = d.last_seen;
            if (now - snapLastSeen < thresholdMs) continue;

            const offlineMinutes = Math.floor((now - snapLastSeen) / 60_000);
            const subject = `[AdTV Alert] Screen "${d.name}" (${d.id}) is offline`;
            const text = `Screen ${d.name} (${d.id}) has been offline for at least ${offlineMinutes} minute(s) (threshold: ${mins}m).`;
            const html = `<p>${text}</p>`;

            if (useSmtp) {
              try {
                await sendStubSmtpMail({
                  host: envOverrides.SMTP_HOST,
                  port: envOverrides.SMTP_PORT || 587,
                  from: envOverrides.SMTP_FROM || 'alerts@adtv.local',
                  to: email,
                  subject,
                  text,
                  html,
                });
              } catch (smtpErr) {
                errors.push({
                  deviceId: d.id,
                  email,
                  error: smtpErr instanceof Error ? smtpErr.message : String(smtpErr),
                });
                continue;
              }
            }

            if (d.last_seen <= snapLastSeen) {
              d.offline_alert_sent_at = now;
            }
            sent.push({
              deviceId: d.id,
              email,
              offlineMinutes,
              thresholdMinutes: mins,
            });
          }
          return { ok: true, checkedAt: now, evaluated, sent, skipped: [], errors };
        }));
        return jsonRes(res, 200, result);
      }

      if (method === 'GET' && (pathname === '/' || pathname.startsWith('/player/') || pathname.startsWith('/tv/'))) {
        const html = await fs.readFile(path.join(artifactsRoot, 'WebPanel', 'dist', 'index.html'), 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      }

      return jsonRes(res, 404, { error: 'Not found' });
    } catch (err) {
      return jsonRes(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    mode: 'self-check',
    baseUrl,
    port,
    dataDir,
    socialLinksFile,
    artifactsRoot,
    adminUsername,
    adminPassword,
    registerSseController(ctrl) {
      openControllers.add(ctrl);
      return () => openControllers.delete(ctrl);
    },
    async stop() {
      for (const ctrl of openControllers) {
        try {
          ctrl.abort();
        } catch {
          // ignore
        }
      }
      openControllers.clear();
      for (const set of sseClients.values()) {
        for (const res of set) {
          try {
            res.end();
          } catch {
            // ignore
          }
        }
      }
      sseClients.clear();
      await new Promise((resolve) => server.close(() => resolve()));
      if (!keepTempOnStop) {
        await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    },
  };
}
