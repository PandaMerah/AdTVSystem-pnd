import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

export const MINIMAL_PNG_BUFFER = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);

export const MINIMAL_MP4_BUFFER = Buffer.concat([
  Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex'),
  Buffer.from('000000086d646174', 'hex'),
]);

export const MINIMAL_PDF_BUFFER = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
  'utf8'
);

export function getRepoRoot() {
  return REPO_ROOT;
}

export async function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

export async function createTempWorkspace(prefix = 'adtv-e2e-') {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const socialLinksFile = path.join(dataDir, 'social-links.json');
  return { dataDir, socialLinksFile };
}

async function pollHealth(baseUrl, childState, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    if (childState?.exited) {
      throw new Error(
        `Target server exited prematurely (code=${childState.code}, signal=${childState.signal}).\nSTDOUT:\n${childState.stdout}\nSTDERR:\n${childState.stderr}`
      );
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        const body = await res.json();
        if (body && body.ok) return body;
      }
      lastErr = new Error(`Health returned HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(
    `Timed out waiting ${timeoutMs}ms for ${baseUrl}/api/health: ${lastErr?.message || 'unknown'}`
  );
}

function killProcessTreeWindows(pid) {
  return new Promise((resolve) => {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => resolve());
  });
}

export async function startTarget(options = {}) {
  const {
    envOverrides = {},
    adminUsername = 'e2e_admin',
    adminPassword = 'e2e_password_123',
    authSecret = 'e2e_auth_secret_123',
    dataDir: providedDataDir = null,
    socialLinksFile: providedSocialLinksFile = null,
    keepTempOnStop = false,
  } = options;

  const mode = process.env.ADTV_E2E_MODE || 'target';

  if (mode === 'self-check') {
    const { startContractStub } = await import('./contractStub.mjs');
    return startContractStub({
      envOverrides,
      adminUsername,
      adminPassword,
      authSecret,
      dataDir: providedDataDir,
      socialLinksFile: providedSocialLinksFile,
      keepTempOnStop,
    });
  }

  const sseControllers = new Set();

  if (process.env.ADTV_E2E_BASE_URL) {
    const baseUrl = normalizeServerUrl(process.env.ADTV_E2E_BASE_URL);
    await pollHealth(baseUrl, null, 15000);
    return {
      mode: 'external',
      baseUrl,
      dataDir: providedDataDir,
      socialLinksFile: providedSocialLinksFile || process.env.SOCIAL_LINKS_FILE || null,
      artifactsRoot: REPO_ROOT,
      adminUsername,
      adminPassword,
      registerSseController(ctrl) {
        sseControllers.add(ctrl);
        return () => sseControllers.delete(ctrl);
      },
      async stop() {
        for (const ctrl of sseControllers) {
          try {
            ctrl.abort();
          } catch {
            // ignore
          }
        }
        sseControllers.clear();
      },
    };
  }

  const workspace = providedDataDir
    ? {
        dataDir: providedDataDir,
        socialLinksFile: providedSocialLinksFile || path.join(providedDataDir, 'social-links.json'),
      }
    : await createTempWorkspace();

  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const env = { ...process.env };
  const unsetKeys = [
    'VERCEL',
    'BLOB_READ_WRITE_TOKEN',
    'FIREBASE_SERVICE_ACCOUNT_JSON',
    'FIREBASE_PROJECT_ID',
    'FIREBASE_CLIENT_EMAIL',
    'FIREBASE_PRIVATE_KEY',
    'GOOGLE_DRIVE_CONFIG',
    'ADTV_MAILER_WEBHOOK_URL',
    'SMTP_HOST',
    'SMTP_URL',
  ];
  for (const key of unsetKeys) {
    delete env[key];
  }

  Object.assign(env, {
    PORT: String(port),
    DATA_DIR: workspace.dataDir,
    SOCIAL_LINKS_FILE: workspace.socialLinksFile,
    ADMIN_USERNAME: adminUsername,
    ADMIN_PASSWORD: adminPassword,
    AUTH_SECRET: authSecret,
    ALERT_MAIL_TRANSPORT: 'memory',
  });

  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined || v === null) {
      delete env[k];
    } else {
      env[k] = String(v);
    }
  }

  const childState = {
    exited: false,
    code: null,
    signal: null,
    stdout: '',
    stderr: '',
  };

  const serverEntry = path.join(REPO_ROOT, 'WebPanel', 'server', 'index.mjs');
  const child = spawn(process.execPath, [serverEntry], {
    cwd: REPO_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  child.stdout?.on('data', (chunk) => {
    childState.stdout += chunk.toString();
  });
  child.stderr?.on('data', (chunk) => {
    childState.stderr += chunk.toString();
  });
  child.on('exit', (code, signal) => {
    childState.exited = true;
    childState.code = code;
    childState.signal = signal;
  });

  try {
    await pollHealth(baseUrl, childState, 15000);
  } catch (err) {
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
    if (!keepTempOnStop) {
      await fs.rm(workspace.dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
    throw err;
  }

  return {
    mode: 'target',
    baseUrl,
    port,
    dataDir: workspace.dataDir,
    socialLinksFile: env.SOCIAL_LINKS_FILE,
    artifactsRoot: REPO_ROOT,
    adminUsername,
    adminPassword,
    child,
    getLogs() {
      return { stdout: childState.stdout, stderr: childState.stderr };
    },
    registerSseController(ctrl) {
      sseControllers.add(ctrl);
      return () => sseControllers.delete(ctrl);
    },
    async stop() {
      for (const ctrl of sseControllers) {
        try {
          ctrl.abort();
        } catch {
          // ignore
        }
      }
      sseControllers.clear();

      if (!childState.exited) {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        await new Promise((resolve) => {
          if (childState.exited) return resolve();
          const timer = setTimeout(resolve, 3000);
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }

      if (!childState.exited && child.pid) {
        if (process.platform === 'win32') {
          await killProcessTreeWindows(child.pid);
        } else {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
        await new Promise((r) => setTimeout(r, 150));
      }

      if (!keepTempOnStop) {
        await fs.rm(workspace.dataDir, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 100,
        });
      }
    },
  };
}

export function createApiClient(baseUrl, target = null) {
  const cleanBase = normalizeServerUrl(baseUrl);
  let authToken = null;

  async function request(reqPath, opts = {}) {
    const url = reqPath.startsWith('http') ? reqPath : `${cleanBase}${reqPath}`;
    const headers = new Headers(opts.headers || {});
    if (authToken && !headers.has('Authorization') && opts.withAuth !== false) {
      headers.set('Authorization', `Bearer ${authToken}`);
    }
    let body = opts.body;
    if (body && typeof body === 'object' && !(body instanceof FormData) && !Buffer.isBuffer(body)) {
      if (!headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      body = JSON.stringify(body);
    }

    const res = await fetch(url, {
      method: opts.method || 'GET',
      headers,
      body,
      signal: opts.signal,
    });

    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    return {
      status: res.status,
      ok: res.ok,
      headers: res.headers,
      data,
      text,
    };
  }

  return {
    baseUrl: cleanBase,
    getToken() {
      return authToken;
    },
    setToken(token) {
      authToken = token;
    },
    async json(reqPath, opts = {}) {
      return request(reqPath, opts);
    },
    async login(username = 'e2e_admin', password = 'e2e_password_123') {
      const res = await request('/api/auth/login', {
        method: 'POST',
        withAuth: false,
        body: { username, password },
      });
      if (res.ok && res.data?.token) {
        authToken = res.data.token;
      }
      return {
        status: res.status,
        ok: res.ok,
        token: res.data?.token || null,
        data: res.data,
      };
    },
    async uploadMultipart(reqPath, { fieldName = 'file', filename, mimeType, buffer, fields = {}, withAuth = true }) {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) {
        if (v !== undefined && v !== null) {
          form.append(k, String(v));
        }
      }
      if (buffer !== undefined && buffer !== null) {
        const blob = new Blob([buffer], { type: mimeType || 'application/octet-stream' });
        form.append(fieldName, blob, filename || 'upload.bin');
      }
      return request(reqPath, {
        method: 'POST',
        body: form,
        withAuth,
      });
    },
    async openSseStream(deviceId) {
      const controller = new AbortController();
      const unregister = target?.registerSseController?.(controller);
      const url = `${cleanBase}/api/events?deviceId=${encodeURIComponent(deviceId)}`;
      const res = await fetch(url, {
        headers: { Accept: 'text/event-stream' },
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        unregister?.();
        throw new Error(`Failed to open SSE stream: HTTP ${res.status}`);
      }

      const events = [];
      const waiters = [];
      const decoder = new TextDecoder();
      const reader = res.body.getReader();
      let buffer = '';
      let closed = false;

      const notifyWaiters = (evt) => {
        for (let i = waiters.length - 1; i >= 0; i -= 1) {
          const w = waiters[i];
          if (w.eventName && w.eventName !== evt.event) continue;
          if (w.predicate && !w.predicate(evt)) continue;
          waiters.splice(i, 1);
          clearTimeout(w.timer);
          w.resolve(evt);
        }
      };

      const dispatchBlock = (block) => {
        const lines = block.split(/\r?\n/);
        let eventName = 'message';
        const dataLines = [];
        for (const line of lines) {
          if (!line || line.startsWith(':')) continue;
          if (line.startsWith('event:')) {
            eventName = line.slice('event:'.length).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice('data:'.length).trimStart());
          }
        }
        if (dataLines.length === 0 && eventName === 'message') return;
        const rawData = dataLines.join('\n');
        let parsed = rawData;
        try {
          parsed = JSON.parse(rawData);
        } catch {
          // keep string
        }
        const evt = { event: eventName, data: parsed, raw: rawData };
        events.push(evt);
        notifyWaiters(evt);
      };

      (async () => {
        try {
          while (!closed) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let idx;
            while ((idx = buffer.search(/\r?\n\r?\n/)) !== -1) {
              const sepMatch = buffer.slice(idx).match(/^\r?\n\r?\n/);
              const sepLen = sepMatch ? sepMatch[0].length : 2;
              const block = buffer.slice(0, idx);
              buffer = buffer.slice(idx + sepLen);
              if (block.trim()) dispatchBlock(block);
            }
          }
        } catch {
          // aborted / closed
        } finally {
          closed = true;
          unregister?.();
        }
      })();

      return {
        events,
        waitForEvent(eventName, predicate = null, timeoutMs = 4000) {
          const existing = events.find(
            (e) => (!eventName || e.event === eventName) && (!predicate || predicate(e))
          );
          if (existing) return Promise.resolve(existing);

          return new Promise((resolve, reject) => {
            const entry = {
              eventName,
              predicate,
              resolve,
              timer: setTimeout(() => {
                const idx = waiters.indexOf(entry);
                if (idx >= 0) waiters.splice(idx, 1);
                reject(
                  new Error(
                    `Timed out after ${timeoutMs}ms waiting for SSE event "${eventName}". Received: ${JSON.stringify(events)}`
                  )
                );
              }, timeoutMs),
            };
            waiters.push(entry);
          });
        },
        async close() {
          closed = true;
          try {
            controller.abort();
          } catch {
            // ignore
          }
          try {
            await reader.cancel();
          } catch {
            // ignore
          }
          unregister?.();
        },
      };
    },
  };
}

export function normalizeServerUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

export function pickField(obj, ...keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return undefined;
}

export function getSentAlertCount(res) {
  const d = res?.data;
  if (!d || typeof d !== 'object') return 0;
  if (typeof d.sentCount === 'number') return d.sentCount;
  if (Array.isArray(d.sent)) return d.sent.length;
  if (typeof d.sent === 'number') return d.sent;
  return 0;
}

export function isDeviceRegistered(device) {
  return Boolean(device?.registered === 1 || device?.registered === true);
}

export function isDeviceOnline(device) {
  return Boolean(device?.online === true || device?.online === 1);
}

export async function getDevicesList(client) {
  const res = await client.json('/api/admin/devices');
  if (!res.ok) return { res, devices: [] };
  const devices = Array.isArray(res.data) ? res.data : Array.isArray(res.data?.devices) ? res.data.devices : [];
  return { res, devices };
}

function isValidDashboardStats(raw) {
  return Boolean(
    raw &&
      typeof raw === 'object' &&
      typeof raw.total === 'number' &&
      typeof raw.online === 'number' &&
      typeof raw.offline === 'number' &&
      typeof raw.registered === 'number' &&
      typeof raw.unregistered === 'number'
  );
}

export async function getDashboardStats(client, queryString = '') {
  const dashRes = await client.json(`/api/admin/dashboard${queryString}`);
  if (dashRes.ok) {
    if (dashRes.data && typeof dashRes.data === 'object') {
      const raw =
        dashRes.data.stats && typeof dashRes.data.stats === 'object' ? dashRes.data.stats : dashRes.data;
      if (isValidDashboardStats(raw)) {
        return { res: dashRes, stats: raw };
      }
    }
    return { res: dashRes, stats: null };
  }
  if (dashRes.status !== 404) {
    return { res: dashRes, stats: null };
  }

  const sep = queryString.includes('?') ? '&' : '?';
  const devRes = await client.json(`/api/admin/devices${queryString}${sep}includeStats=1`);
  if (!devRes.ok) return { res: devRes, stats: null };
  if (devRes.data && !Array.isArray(devRes.data) && isValidDashboardStats(devRes.data.stats)) {
    return { res: devRes, stats: devRes.data.stats };
  }
  return { res: devRes, stats: null };
}

export async function registerScreenViaPlayer(client, deviceId, registerBody = {}) {
  const playerRes = await client.json(`/api/player/${encodeURIComponent(deviceId)}`, { withAuth: false });
  assert.equal(playerRes.status, 200, `Expected 200 from GET /api/player/${deviceId}, got ${playerRes.status}`);
  const registrationCode =
    playerRes.data?.registrationCode || playerRes.data?.device?.registration_code || '';
  assert.ok(registrationCode, `Expected non-empty registrationCode for ${deviceId}`);

  const regRes = await client.json('/api/admin/devices/register', {
    method: 'POST',
    body: {
      registrationCode,
      ...registerBody,
    },
  });
  return { playerRes, registrationCode, regRes };
}

export function getArtifactPaths(target) {
  const root = target?.artifactsRoot || REPO_ROOT;
  return {
    root,
    docsConfigPath: path.join(root, 'docs', 'config.json'),
    docsHtmlPath: path.join(root, 'docs', 'index.html'),
    deployWorkflowPath: path.join(root, '.github', 'workflows', 'deploy-pages.yml'),
    tvApkDir: path.join(root, 'TV APK'),
    tvApkBuildGradlePath: path.join(root, 'TV APK', 'app', 'build.gradle.kts'),
    tvApkBuildConfigPath: path.join(
      root,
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
    tvApkJavaDir: path.join(root, 'TV APK', 'app', 'src', 'main', 'java', 'com', 'adtv', 'kiosk'),
    tvApkLogicDir: path.join(root, 'TV APK', 'app', 'src', 'main', 'java', 'com', 'adtv', 'kiosk', 'logic'),
    tvApkTestDir: path.join(root, 'TV APK', 'app', 'src', 'test', 'java', 'com', 'adtv', 'kiosk'),
    webDistDir: path.join(root, 'WebPanel', 'dist'),
    webSrcDir: path.join(root, 'WebPanel', 'src'),
  };
}

export function fileExists(p) {
  return fsSync.existsSync(p);
}

export async function readJsonFile(p) {
  const raw = await fs.readFile(p, 'utf8');
  return JSON.parse(raw);
}

export async function readAllTextInDir(dirPath, extFilter = null) {
  if (!fsSync.existsSync(dirPath)) return '';
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  let combined = '';
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      combined += '\n' + (await readAllTextInDir(full, extFilter));
    } else if (!extFilter || extFilter.some((ext) => entry.name.endsWith(ext))) {
      combined += `\n/* FILE: ${entry.name} */\n` + (await fs.readFile(full, 'utf8'));
    }
  }
  return combined;
}

export async function readKotlinFile(target, relPath, options = {}) {
  const paths = getArtifactPaths(target);
  const candidates = options.test
    ? [path.join(paths.tvApkTestDir, relPath), path.join(paths.tvApkJavaDir, relPath)]
    : relPath.endsWith('Test.kt')
      ? [path.join(paths.tvApkTestDir, relPath), path.join(paths.tvApkJavaDir, relPath)]
      : [path.join(paths.tvApkJavaDir, relPath), path.join(paths.tvApkTestDir, relPath)];
  for (const full of candidates) {
    if (fsSync.existsSync(full)) {
      return fs.readFile(full, 'utf8');
    }
  }
  throw new Error(`Kotlin file not found for "${relPath}" in ${paths.tvApkJavaDir} or ${paths.tvApkTestDir}`);
}

export function extractKotlinFunctionBody(source, funName) {
  const escaped = String(funName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\bfun\\s+${escaped}\\s*\\(`);
  const match = re.exec(source);
  if (!match) return null;

  let i = match.index + match[0].length;
  let parenDepth = 1;
  while (i < source.length && parenDepth > 0) {
    const ch = source[i];
    if (ch === '"') {
      if (source.startsWith('"""', i)) {
        const endTriple = source.indexOf('"""', i + 3);
        i = endTriple === -1 ? source.length : endTriple + 3;
        continue;
      }
      i += 1;
      while (i < source.length) {
        if (source[i] === '\\') i += 2;
        else if (source[i] === '"') {
          i += 1;
          break;
        } else i += 1;
      }
      continue;
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth -= 1;
    i += 1;
  }

  let braceStart = -1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i);
      i = nl === -1 ? source.length : nl + 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
    if (ch === '{') {
      braceStart = i;
      break;
    }
    if (ch === '=') {
      const nl = source.indexOf('\n', i);
      return source.slice(i, nl === -1 ? source.length : nl);
    }
    i += 1;
  }
  if (braceStart === -1) return null;

  let depth = 0;
  let k = braceStart;
  while (k < source.length) {
    const ch = source[k];
    if (ch === '"') {
      if (source.startsWith('"""', k)) {
        const endTriple = source.indexOf('"""', k + 3);
        k = endTriple === -1 ? source.length : endTriple + 3;
        continue;
      }
      k += 1;
      while (k < source.length) {
        if (source[k] === '\\') k += 2;
        else if (source[k] === '"') {
          k += 1;
          break;
        } else k += 1;
      }
      continue;
    }
    if (ch === "'") {
      k += source[k + 1] === '\\' ? 4 : 3;
      continue;
    }
    if (ch === '/' && source[k + 1] === '/') {
      const nl = source.indexOf('\n', k);
      k = nl === -1 ? source.length : nl + 1;
      continue;
    }
    if (ch === '/' && source[k + 1] === '*') {
      const end = source.indexOf('*/', k + 2);
      k = end === -1 ? source.length : end + 2;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(braceStart, k + 1);
      }
    }
    k += 1;
  }
  return null;
}

const gradleUnitTestCache = new Map();

function checkCommandAvailable(cmd, args) {
  return new Promise((resolve) => {
    const isWinBatch =
      process.platform === 'win32' && /\.(bat|cmd)$/i.test(String(cmd));
    const spawnCmd = isWinBatch ? 'cmd.exe' : cmd;
    const spawnArgs = isWinBatch ? ['/d', '/c', cmd, ...args] : args;
    try {
      execFile(spawnCmd, spawnArgs, { timeout: 10000, windowsHide: true }, (err) => resolve(!err));
    } catch {
      resolve(false);
    }
  });
}

export async function runGradleUnitTestsOnce(target) {
  if (target?.mode === 'self-check') {
    return { available: false, executed: false, passed: false, output: 'Skipped in self-check mode' };
  }
  const paths = getArtifactPaths(target);
  const cacheKey = paths.tvApkDir;
  if (gradleUnitTestCache.has(cacheKey)) {
    return gradleUnitTestCache.get(cacheKey);
  }

  const runPromise = (async () => {
    const requireGradle = process.env.ADTV_REQUIRE_GRADLE === '1';
    const javacCandidates = [
      process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'javac.exe' : 'javac') : null,
      'javac',
    ].filter(Boolean);

    let hasJdk = false;
    for (const candidate of javacCandidates) {
      if (await checkCommandAvailable(candidate, ['-version'])) {
        hasJdk = true;
        break;
      }
    }

    if (!hasJdk) {
      if (requireGradle) {
        return {
          available: false,
          executed: true,
          passed: false,
          output: 'ADTV_REQUIRE_GRADLE=1 set but javac/JDK was not found on host',
        };
      }
      return { available: false, executed: false, passed: false, output: 'JDK (javac) not installed on host' };
    }

    const gradlew = path.join(
      paths.tvApkDir,
      process.platform === 'win32' ? 'gradlew.bat' : 'gradlew'
    );
    if (!fsSync.existsSync(gradlew)) {
      return { available: true, executed: false, passed: false, output: `Gradle wrapper not found at ${gradlew}` };
    }

    return new Promise((resolve) => {
      const isWin = process.platform === 'win32';
      const cmd = isWin ? 'cmd.exe' : gradlew;
      const args = isWin
        ? ['/d', '/c', gradlew, 'testDebugUnitTest', '--no-daemon']
        : ['testDebugUnitTest', '--no-daemon'];
      try {
        execFile(
          cmd,
          args,
          { cwd: paths.tvApkDir, timeout: 180000, maxBuffer: 10 * 1024 * 1024, windowsHide: true },
          (err, stdout, stderr) => {
            resolve({
              available: true,
              executed: true,
              passed: !err,
              output: `${stdout || ''}\n${stderr || ''}`.trim(),
            });
          }
        );
      } catch (spawnErr) {
        resolve({
          available: true,
          executed: true,
          passed: false,
          output: spawnErr?.message || String(spawnErr),
        });
      }
    });
  })();

  gradleUnitTestCache.set(cacheKey, runPromise);
  return runPromise;
}

export async function createEphemeralHttpServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    port,
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

export async function createSmtpLoopbackSink(initialOpts = {}) {
  let failure = initialOpts.failure || null;
  const messages = [];
  const sockets = new Set();

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.setEncoding('utf8');
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});

    let inData = false;
    let buf = '';
    let currentFrom = '';
    let currentRcpt = [];

    socket.write('220 127.0.0.1 ESMTP AdTV-Sink\r\n');

    const processData = () => {
      while (buf.length > 0) {
        if (inData) {
          let rawData = null;
          let remainder = '';
          if (buf.startsWith('.\r\n')) {
            rawData = '';
            remainder = buf.slice(3);
          } else {
            const endIdx = buf.indexOf('\r\n.\r\n');
            if (endIdx === -1) return;
            rawData = buf.slice(0, endIdx);
            remainder = buf.slice(endIdx + 5);
          }
          buf = remainder;
          inData = false;

          if (failure?.stage === 'data') {
            socket.write(`${failure.code || 550} ${failure.message || '5.7.1 Message rejected'}\r\n`);
            currentFrom = '';
            currentRcpt = [];
            continue;
          }

          const unstuffed = rawData.replace(/(^|\r\n)\.\./g, '$1.');
          const sepIdx = unstuffed.indexOf('\r\n\r\n');
          const headerText = sepIdx === -1 ? unstuffed : unstuffed.slice(0, sepIdx);
          const bodyText = sepIdx === -1 ? '' : unstuffed.slice(sepIdx + 4);
          const subjectMatch = headerText.match(/^Subject:\s*(.*)$/mi);
          const toMatch = headerText.match(/^To:\s*(.*)$/mi);
          const fromMatch = headerText.match(/^From:\s*(.*)$/mi);

          messages.push({
            from: currentFrom || (fromMatch ? fromMatch[1].trim() : ''),
            rcptTo: [...currentRcpt],
            to: toMatch ? toMatch[1].trim() : currentRcpt.join(', '),
            subject: subjectMatch ? subjectMatch[1].trim() : '',
            body: bodyText,
            raw: unstuffed,
            receivedAt: Date.now(),
          });

          currentFrom = '';
          currentRcpt = [];
          socket.write('250 2.0.0 Queued\r\n');
        } else {
          const nlIdx = buf.indexOf('\n');
          if (nlIdx === -1) return;
          const rawLine = buf.slice(0, nlIdx).replace(/\r$/, '');
          buf = buf.slice(nlIdx + 1);

          const upper = rawLine.toUpperCase();
          if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
            socket.write('250-127.0.0.1\r\n250 SIZE 10485760\r\n');
          } else if (upper.startsWith('MAIL FROM:')) {
            const m = rawLine.match(/<([^>]*)>/);
            currentFrom = m ? m[1].trim() : rawLine.slice('MAIL FROM:'.length).trim();
            currentRcpt = [];
            if (failure?.stage === 'mail') {
              socket.write(`${failure.code || 550} ${failure.message || '5.1.0 Sender rejected'}\r\n`);
            } else {
              socket.write('250 2.1.0 OK\r\n');
            }
          } else if (upper.startsWith('RCPT TO:')) {
            const m = rawLine.match(/<([^>]*)>/);
            const addr = m ? m[1].trim() : rawLine.slice('RCPT TO:'.length).trim();
            if (failure?.stage === 'rcpt') {
              socket.write(`${failure.code || 550} ${failure.message || '5.1.1 Mailbox unavailable'}\r\n`);
            } else {
              currentRcpt.push(addr);
              socket.write('250 2.1.5 OK\r\n');
            }
          } else if (upper === 'DATA') {
            inData = true;
            socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
          } else if (upper === 'RSET') {
            currentFrom = '';
            currentRcpt = [];
            socket.write('250 2.0.0 OK\r\n');
          } else if (upper === 'NOOP') {
            socket.write('250 2.0.0 OK\r\n');
          } else if (upper === 'QUIT') {
            socket.write('221 2.0.0 Bye\r\n');
            socket.end();
            return;
          } else {
            socket.write('500 5.5.1 Unknown command\r\n');
          }
        }
      }
    };

    socket.on('data', (chunk) => {
      buf += chunk;
      processData();
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    host: '127.0.0.1',
    port,
    messages,
    setFailure(nextFailure) {
      failure = nextFailure || null;
    },
    reset() {
      messages.length = 0;
    },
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
