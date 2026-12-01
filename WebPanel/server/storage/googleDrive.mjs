import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DEFAULT_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DEFAULT_DRIVE_UPLOAD_URL =
  'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink,webContentLink';

const IMAGE_EXT_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.svgz': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
};

const SAFE_IMAGE_MIMES = new Set([
  ...Object.values(IMAGE_EXT_MIME),
  'image/jpg',
  'image/x-png',
  'image/pjpeg',
  'image/x-ms-bmp',
  'image/vnd.microsoft.icon',
]);

const VIDEO_EXT_MIME = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.ogv': 'video/ogg',
  '.mpeg': 'video/mpeg',
  '.mpg': 'video/mpeg',
  '.3gp': 'video/3gpp',
};

const SAFE_VIDEO_MIMES = new Set([
  ...Object.values(VIDEO_EXT_MIME),
  'video/mp4v-es',
]);

const DOCUMENT_EXT_MIME = {
  '.pdf': 'application/pdf',
};

const SAFE_DOCUMENT_MIMES = new Set(['application/pdf', 'application/x-pdf']);

export class DriveUploadError extends Error {
  constructor(message, status = 502, code = 'DRIVE_UPLOAD_ERROR') {
    super(message);
    this.name = 'DriveUploadError';
    this.status = status;
    this.code = code;
  }
}

function sanitizeHeaderValue(value) {
  return String(value || '')
    .split(/[\r\n\0]/)[0]
    .trim();
}

function sanitizeFilename(value) {
  return String(value || '')
    .replace(/[\r\n\0]+/g, ' ')
    .trim();
}

export function detectUploadedMediaType(mimeType = '', originalname = '') {
  const rawMime = String(mimeType || '');
  if (/[\r\n\0]/.test(rawMime)) {
    throw new DriveUploadError('Invalid MIME type header', 400, 'UNSUPPORTED_MEDIA_TYPE');
  }
  const mime = sanitizeHeaderValue(rawMime).split(';')[0].trim().toLowerCase();
  const safeName = sanitizeFilename(originalname);
  const ext = path.extname(safeName).trim().toLowerCase();

  if (mime.startsWith('image/')) {
    if (!SAFE_IMAGE_MIMES.has(mime)) {
      throw new DriveUploadError(`Unsupported image MIME type: ${mime}`, 400, 'UNSUPPORTED_MEDIA_TYPE');
    }
    if (ext !== '' && !IMAGE_EXT_MIME[ext]) {
      throw new DriveUploadError(`Unsupported file extension for image upload: ${ext}`, 400, 'UNSUPPORTED_MEDIA_TYPE');
    }
    return { type: 'image', mimeType: mime };
  }
  if (mime.startsWith('video/')) {
    if (!SAFE_VIDEO_MIMES.has(mime)) {
      throw new DriveUploadError(`Unsupported video MIME type: ${mime}`, 400, 'UNSUPPORTED_MEDIA_TYPE');
    }
    if (ext !== '' && !VIDEO_EXT_MIME[ext]) {
      throw new DriveUploadError(`Unsupported file extension for video upload: ${ext}`, 400, 'UNSUPPORTED_MEDIA_TYPE');
    }
    return { type: 'video', mimeType: mime };
  }
  if (SAFE_DOCUMENT_MIMES.has(mime)) {
    if (ext !== '' && !DOCUMENT_EXT_MIME[ext]) {
      throw new DriveUploadError(`Unsupported file extension for PDF upload: ${ext}`, 400, 'UNSUPPORTED_MEDIA_TYPE');
    }
    return { type: 'document', mimeType: 'application/pdf' };
  }

  if (!mime || mime === 'application/octet-stream' || mime === 'binary/octet-stream') {
    if (DOCUMENT_EXT_MIME[ext]) {
      return { type: 'document', mimeType: DOCUMENT_EXT_MIME[ext] };
    }
    if (IMAGE_EXT_MIME[ext]) {
      return { type: 'image', mimeType: IMAGE_EXT_MIME[ext] };
    }
    if (VIDEO_EXT_MIME[ext]) {
      return { type: 'video', mimeType: VIDEO_EXT_MIME[ext] };
    }
  }

  throw new DriveUploadError(
    `Unsupported file type (${mime || ext || 'unknown'}); allowed: images, videos, and PDF documents`,
    400,
    'UNSUPPORTED_MEDIA_TYPE'
  );
}

export function resolveDriveTarget({
  storageMode = 'auto',
  screenDevice = null,
  standardDriveConfig = null,
} = {}) {
  const normalizedMode =
    storageMode === undefined || storageMode === null || storageMode === ''
      ? 'auto'
      : String(storageMode).trim().toLowerCase();

  if (!['auto', 'screen', 'standard'].includes(normalizedMode)) {
    throw new DriveUploadError(
      'Invalid storageMode; must be one of: auto, screen, standard',
      400,
      'INVALID_STORAGE_MODE'
    );
  }

  const screenDrive = screenDevice?.drive_config;
  const hasScreenDrive = Boolean(screenDrive && typeof screenDrive === 'object' && screenDrive.enabled);
  const hasStandardDrive = Boolean(
    standardDriveConfig && typeof standardDriveConfig === 'object' && standardDriveConfig.enabled
  );

  if (normalizedMode === 'screen') {
    if (!hasScreenDrive) {
      throw new DriveUploadError(
        'Per-screen Google Drive is not configured or enabled for this screen',
        400,
        'SCREEN_DRIVE_NOT_CONFIGURED'
      );
    }
    return {
      storageAccount: 'screen',
      storageProvider: 'google-drive-screen',
      driveConfig: screenDrive,
    };
  }

  if (normalizedMode === 'standard') {
    if (!hasStandardDrive) {
      throw new DriveUploadError(
        'Standard Google Drive is not configured or enabled',
        400,
        'STANDARD_DRIVE_NOT_CONFIGURED'
      );
    }
    return {
      storageAccount: 'standard',
      storageProvider: 'google-drive-standard',
      driveConfig: standardDriveConfig,
    };
  }

  if (hasScreenDrive) {
    return {
      storageAccount: 'screen',
      storageProvider: 'google-drive-screen',
      driveConfig: screenDrive,
    };
  }
  if (hasStandardDrive) {
    return {
      storageAccount: 'standard',
      storageProvider: 'google-drive-standard',
      driveConfig: standardDriveConfig,
    };
  }
  return {
    storageAccount: 'local',
    storageProvider: 'local',
    driveConfig: null,
  };
}

async function safeParseResponseJson(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { rawText: text };
  }
}

function buildMultipartRelatedBody({ metadata, fileBuffer, mimeType }) {
  const boundary = `adtv-drive-${crypto.randomUUID().replace(/-/g, '')}`;
  const safeMimeType = sanitizeHeaderValue(mimeType) || 'application/octet-stream';
  const headerPart = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${safeMimeType}\r\n\r\n`,
    'utf8'
  );
  const footerPart = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return {
    boundary,
    body: Buffer.concat([headerPart, fileBuffer, footerPart]),
  };
}

export function createGoogleDriveAdapter({ fetchImpl = globalThis.fetch } = {}) {
  async function exchangeRefreshToken(driveConfig) {
    if (typeof driveConfig.accessToken === 'string' && driveConfig.accessToken.trim()) {
      return driveConfig.accessToken.trim();
    }

    const clientId = typeof driveConfig.clientId === 'string' ? driveConfig.clientId.trim() : '';
    const clientSecret = typeof driveConfig.clientSecret === 'string' ? driveConfig.clientSecret.trim() : '';
    const refreshToken = typeof driveConfig.refreshToken === 'string' ? driveConfig.refreshToken.trim() : '';

    if (!clientId || !clientSecret || !refreshToken) {
      throw new DriveUploadError(
        'Missing Google Drive OAuth credentials (clientId, clientSecret, refreshToken or accessToken)',
        400,
        'MISSING_OAUTH_CREDENTIALS'
      );
    }

    const tokenUrl =
      typeof driveConfig.tokenUrl === 'string' && driveConfig.tokenUrl.trim()
        ? driveConfig.tokenUrl.trim()
        : DEFAULT_OAUTH_TOKEN_URL;

    let tokenRes;
    try {
      tokenRes = await fetchImpl(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: refreshToken,
        }).toString(),
      });
    } catch (err) {
      throw new DriveUploadError(
        `Google Drive OAuth token request failed: ${err instanceof Error ? err.message : String(err)}`,
        502,
        'OAUTH_NETWORK_ERROR'
      );
    }

    const tokenPayload = await safeParseResponseJson(tokenRes);
    if (!tokenRes.ok) {
      if (tokenPayload?.error === 'invalid_grant') {
        throw new DriveUploadError(
          tokenPayload.error_description || 'Invalid Google Drive OAuth grant',
          422,
          'OAUTH_INVALID_GRANT'
        );
      }
      throw new DriveUploadError(
        `Google Drive OAuth token exchange failed with status ${tokenRes.status}`,
        502,
        'OAUTH_TOKEN_ERROR'
      );
    }

    const accessToken = typeof tokenPayload?.access_token === 'string' ? tokenPayload.access_token.trim() : '';
    if (!accessToken) {
      throw new DriveUploadError(
        'Google Drive OAuth token response missing access_token',
        502,
        'OAUTH_NO_ACCESS_TOKEN'
      );
    }
    return accessToken;
  }

  async function uploadToOAuthDrive({
    driveConfig,
    fileBuffer,
    filename,
    mimeType,
    mediaId,
    storageAccount,
    storageProvider,
  }) {
    const accessToken = await exchangeRefreshToken(driveConfig);
    const uploadUrl =
      typeof driveConfig.uploadUrl === 'string' && driveConfig.uploadUrl.trim()
        ? driveConfig.uploadUrl.trim()
        : DEFAULT_DRIVE_UPLOAD_URL;

    const folderId = typeof driveConfig.folderId === 'string' && driveConfig.folderId.trim()
      ? driveConfig.folderId.trim()
      : null;

    const safeFilename = sanitizeFilename(filename) || mediaId;
    const metadata = {
      name: safeFilename,
      ...(folderId ? { parents: [folderId] } : {}),
    };

    const { boundary, body } = buildMultipartRelatedBody({
      metadata,
      fileBuffer,
      mimeType,
    });

    let uploadRes;
    try {
      uploadRes = await fetchImpl(uploadUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
          'Content-Length': String(body.length),
        },
        body,
      });
    } catch (err) {
      throw new DriveUploadError(
        `Google Drive upload request failed: ${err instanceof Error ? err.message : String(err)}`,
        502,
        'UPLOAD_NETWORK_ERROR'
      );
    }

    const uploadPayload = await safeParseResponseJson(uploadRes);
    if (!uploadRes.ok) {
      throw new DriveUploadError(
        `Google Drive upload failed with status ${uploadRes.status}`,
        502,
        'UPLOAD_HTTP_ERROR'
      );
    }

    const isValidJsonObject =
      Boolean(uploadPayload) &&
      typeof uploadPayload === 'object' &&
      !Array.isArray(uploadPayload) &&
      !uploadPayload.rawText;
    const driveFileId =
      isValidJsonObject && typeof uploadPayload.id === 'string' ? uploadPayload.id.trim() : '';

    if (!driveFileId) {
      throw new DriveUploadError(
        'Google Drive upload returned invalid response (missing file id)',
        502,
        'UPLOAD_INVALID_RESPONSE'
      );
    }

    const url =
      (typeof uploadPayload.webContentLink === 'string' && uploadPayload.webContentLink.trim()) ||
      `https://drive.google.com/uc?id=${encodeURIComponent(driveFileId)}`;

    return {
      storageAccount,
      storageProvider,
      driveFileId,
      url,
    };
  }

  async function uploadMedia({
    buffer,
    filePath,
    filename,
    mimeType,
    mediaId,
    storageMode = 'auto',
    screenDevice = null,
    standardDriveConfig = null,
  } = {}) {
    const target = resolveDriveTarget({
      storageMode,
      screenDevice,
      standardDriveConfig,
    });

    if (target.storageAccount === 'local') {
      return {
        storageAccount: 'local',
        storageProvider: 'local',
        driveFileId: null,
        url: null,
      };
    }

    const cfg = target.driveConfig;
    const mode = typeof cfg.mode === 'string' && cfg.mode.trim() ? cfg.mode.trim().toLowerCase() : 'oauth';

    if (mode === 'mock') {
      const driveFileId = `mock-${target.storageAccount}-${mediaId}`;
      return {
        storageAccount: target.storageAccount,
        storageProvider: target.storageProvider,
        driveFileId,
        url: `https://drive.google.com/uc?id=${encodeURIComponent(driveFileId)}`,
      };
    }

    const fileBuffer = Buffer.isBuffer(buffer)
      ? buffer
      : filePath
        ? await fs.promises.readFile(filePath)
        : Buffer.alloc(0);

    return uploadToOAuthDrive({
      driveConfig: cfg,
      fileBuffer,
      filename,
      mimeType,
      mediaId,
      storageAccount: target.storageAccount,
      storageProvider: target.storageProvider,
    });
  }

  return { uploadMedia };
}

export const googleDriveAdapter = createGoogleDriveAdapter();
