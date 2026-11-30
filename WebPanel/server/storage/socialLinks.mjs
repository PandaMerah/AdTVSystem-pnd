import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { getDataDir, ValidationError } from '../db.mjs';

const fileQueues = new Map();
const activeLockStorage = new AsyncLocalStorage();

function withFileLock(filePath, fn) {
  const resolved = path.resolve(filePath);
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  const activeKeys = activeLockStorage.getStore();
  if (activeKeys && activeKeys.has(key)) {
    return Promise.resolve().then(() => fn());
  }

  const prev = fileQueues.get(key) || Promise.resolve();
  const run = prev.then(() => {
    const nextKeys = new Set(activeKeys || []);
    nextKeys.add(key);
    return activeLockStorage.run(nextKeys, fn);
  });
  const tail = run.catch(() => {}).finally(() => {
    if (fileQueues.get(key) === tail) {
      fileQueues.delete(key);
    }
  });
  fileQueues.set(key, tail);
  return run;
}

export function withSocialSyncLock(fn, { filePath } = {}) {
  if (typeof fn !== 'function') {
    throw new TypeError('withSocialSyncLock requires a callback function');
  }
  const target = resolveSocialLinksFile(filePath);
  return withFileLock(target, fn);
}

export function resolveSocialLinksFile(overridePath) {
  if (overridePath) return path.resolve(overridePath);
  if (process.env.SOCIAL_LINKS_FILE) return path.resolve(process.env.SOCIAL_LINKS_FILE);
  return path.join(getDataDir(), 'social-links.json');
}

export function validateHttpUrl(urlStr) {
  if (typeof urlStr !== 'string') return null;
  const trimmed = urlStr.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

const YOUTUBE_HOSTS = new Set([
  'youtu.be',
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{6,20}$/;

export function parseSocialUrl(urlStr, type) {
  const parsed = validateHttpUrl(urlStr);
  if (!parsed) return null;

  const host = parsed.hostname.toLowerCase();
  const originalUrl = urlStr.trim();

  if (type === 'youtube') {
    if (!YOUTUBE_HOSTS.has(host)) return null;
    let videoId = '';
    if (host === 'youtu.be') {
      videoId = parsed.pathname.split('/').filter(Boolean)[0] || '';
    } else if (parsed.pathname === '/watch' || parsed.pathname === '/watch/') {
      videoId = parsed.searchParams.get('v') || '';
    } else {
      const m = parsed.pathname.match(/^\/(shorts|embed|live|v)\/([A-Za-z0-9_-]{6,20})(?:\/|$)/);
      if (m) videoId = m[2];
    }
    if (!YOUTUBE_ID_RE.test(videoId)) return null;
    return {
      platform: 'youtube',
      videoId,
      originalUrl,
      embedUrl: `https://www.youtube.com/embed/${videoId}`,
    };
  }

  if (type === 'tiktok') {
    if (host !== 'tiktok.com' && !host.endsWith('.tiktok.com')) return null;
    const m =
      parsed.pathname.match(/\/video\/(\d{6,30})(?:\/|$)/) ||
      parsed.pathname.match(/\/embed\/v2\/(\d{6,30})(?:\/|$)/);
    if (!m) return null;
    const videoId = m[1];
    return {
      platform: 'tiktok',
      videoId,
      originalUrl,
      embedUrl: `https://www.tiktok.com/embed/v2/${videoId}`,
    };
  }

  if (type === 'instagram') {
    if (host !== 'instagram.com' && !host.endsWith('.instagram.com')) return null;
    const m = parsed.pathname.match(/^\/(p|reel|reels|tv)\/([A-Za-z0-9_-]{4,30})(?:\/|$)/);
    if (!m) return null;
    const kind = m[1] === 'reels' ? 'reel' : m[1];
    const videoId = m[2];
    return {
      platform: 'instagram',
      videoId,
      originalUrl,
      embedUrl: `https://www.instagram.com/${kind}/${videoId}/embed`,
    };
  }

  return null;
}

function normalizeStorePayload(parsed) {
  if (Array.isArray(parsed)) {
    return { links: parsed.filter((item) => item && typeof item === 'object'), updatedAt: null };
  }
  if (parsed && typeof parsed === 'object') {
    const links = Array.isArray(parsed.links)
      ? parsed.links.filter((item) => item && typeof item === 'object')
      : [];
    return { links, updatedAt: parsed.updatedAt ?? null };
  }
  return { links: [], updatedAt: null };
}

async function readStoreUnlocked(targetPath) {
  if (!fs.existsSync(targetPath)) {
    return { links: [], updatedAt: null };
  }
  const raw = await fs.promises.readFile(targetPath, 'utf8');
  if (!raw || !raw.trim()) {
    return { links: [], updatedAt: null };
  }
  try {
    const parsed = JSON.parse(raw);
    return normalizeStorePayload(parsed);
  } catch {
    return { links: [], updatedAt: null };
  }
}

async function writeStoreAtomicUnlocked(targetPath, links) {
  const dir = path.dirname(targetPath);
  await fs.promises.mkdir(dir, { recursive: true });
  const payload = {
    updatedAt: Date.now(),
    links,
  };
  const tmpPath = path.join(dir, `.social-links.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`);
  await fs.promises.writeFile(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
  await fs.promises.rename(tmpPath, targetPath);
  return payload;
}

export async function readSocialLinks({ filePath } = {}) {
  const target = resolveSocialLinksFile(filePath);
  return withFileLock(target, () => readStoreUnlocked(target));
}

export async function addSocialLink(entry, { filePath } = {}) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new ValidationError('Social link entry must be an object', 400);
  }
  const parsed = parseSocialUrl(entry.url, entry.type);
  if (!parsed) {
    throw new ValidationError(`Invalid ${entry.type || 'social'} video URL`, 400);
  }
  if (!entry.id || typeof entry.id !== 'string') {
    throw new ValidationError('Social link id is required', 400);
  }

  const normalized = {
    id: entry.id,
    title: String(entry.title || ''),
    type: entry.type,
    url: parsed.originalUrl,
    embedUrl: entry.embedUrl || entry.embed_url || parsed.embedUrl,
    videoId: entry.videoId || parsed.videoId,
    createdAt: Number(entry.createdAt || entry.created_at || Date.now()),
  };

  const target = resolveSocialLinksFile(filePath);
  return withFileLock(target, async () => {
    const current = await readStoreUnlocked(target);
    const filtered = current.links.filter((item) => String(item.id) !== normalized.id);
    filtered.push(normalized);
    await writeStoreAtomicUnlocked(target, filtered);
    return normalized;
  });
}

export async function removeSocialLink(id, { filePath } = {}) {
  if (!id) return false;
  const target = resolveSocialLinksFile(filePath);
  return withFileLock(target, async () => {
    if (!fs.existsSync(target)) return false;
    const current = await readStoreUnlocked(target);
    const filtered = current.links.filter((item) => String(item.id) !== String(id));
    if (filtered.length === current.links.length) {
      return false;
    }
    await writeStoreAtomicUnlocked(target, filtered);
    return true;
  });
}
