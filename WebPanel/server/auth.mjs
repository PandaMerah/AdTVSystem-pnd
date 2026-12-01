import crypto from 'node:crypto';

const DEV_FALLBACK_SECRET = crypto
  .createHash('sha256')
  .update('adtv-dev-secret-change-in-prod')
  .digest('hex');

function isVercelRuntime() {
  return process.env.VERCEL === '1' || process.env.VERCEL === 'true';
}

function getAuthSecret() {
  const configured = process.env.AUTH_SECRET?.trim();
  if (configured) return configured;
  if (isVercelRuntime()) {
    throw new Error('Server misconfigured: AUTH_SECRET must be set on Vercel');
  }
  return DEV_FALLBACK_SECRET;
}

function getAdminCredentials() {
  const username = process.env.ADMIN_USERNAME?.trim() || 'admin';
  const rawPassword = process.env.ADMIN_PASSWORD;
  if (isVercelRuntime()) {
    if (!process.env.AUTH_SECRET?.trim() || !rawPassword) {
      throw new Error('Server misconfigured: AUTH_SECRET and ADMIN_PASSWORD must be set on Vercel');
    }
    return { username, password: rawPassword };
  }
  return { username, password: rawPassword || 'admin123' };
}

export function verifyCredentials(username, password) {
  const creds = getAdminCredentials();
  return username === creds.username && password === creds.password;
}

export function issueToken(username) {
  const authSecret = getAuthSecret();
  const payload = Buffer.from(
    JSON.stringify({
      sub: username,
      iat: Date.now(),
      exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', authSecret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  let authSecret;
  try {
    authSecret = getAuthSecret();
  } catch {
    return null;
  }
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto.createHmac('sha256', authSecret).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (data.exp && Date.now() > data.exp) return null;
    return data;
  } catch {
    return null;
  }
}

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : req.query.token;
  const user = verifyToken(token);
  if (!user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  req.user = user;
  next();
}
