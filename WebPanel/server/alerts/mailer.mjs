import net from 'node:net';
import tls from 'node:tls';
import os from 'node:os';
import crypto from 'node:crypto';

function normalizeRecipients(to) {
  if (Array.isArray(to)) {
    return to.map((v) => String(v || '').trim()).filter(Boolean);
  }
  return String(to || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

function extractEmailAddress(addr) {
  const s = String(addr || '').trim();
  const match = s.match(/<([^>]+)>/);
  return (match ? match[1] : s).replace(/[\r\n]/g, '').trim();
}

function sanitizeHeader(val) {
  return String(val || '').replace(/[\r\n]+/g, ' ').trim();
}

function encodeBodyLines(str) {
  const crlf = String(str || '').replace(/\r?\n/g, '\r\n');
  return crlf.replace(/^\./gm, '..');
}

export function createMemoryMailer({ mode = 'memory', isConfigured = true, defaultFrom = 'alerts@adtv.local' } = {}) {
  const sent = [];

  return {
    mode,
    isConfigured,
    sent,
    clear() {
      sent.length = 0;
    },
    async sendMail(message = {}) {
      const recipients = normalizeRecipients(message.to);
      if (recipients.length === 0) {
        throw new Error('Recipient email address is required');
      }
      const messageId = `<${crypto.randomUUID()}@adtv.local>`;
      const record = {
        to: recipients.length === 1 ? recipients[0] : recipients,
        recipients,
        from: sanitizeHeader(message.from || defaultFrom),
        subject: sanitizeHeader(message.subject || ''),
        text: String(message.text || ''),
        html: String(message.html || ''),
        sentAt: Date.now(),
        messageId,
      };
      sent.push(record);
      return {
        accepted: recipients,
        rejected: [],
        messageId,
      };
    },
  };
}

function createSmtpLineReader(socket, timeoutMs) {
  let buffer = '';
  const queuedLines = [];
  let closed = false;
  let fatalError = null;
  let pendingResolve = null;
  let pendingReject = null;

  const cleanup = () => {
    socket.removeListener('data', onData);
    socket.removeListener('error', onError);
    socket.removeListener('close', onClose);
    socket.removeListener('timeout', onTimeout);
  };

  const settleError = (err) => {
    fatalError = err;
    if (pendingReject) {
      const rej = pendingReject;
      pendingResolve = null;
      pendingReject = null;
      rej(err);
    }
  };

  const onData = (chunk) => {
    buffer += chunk.toString('utf8');
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx).replace(/\r$/, '');
      buffer = buffer.slice(idx + 1);
      if (pendingResolve) {
        const res = pendingResolve;
        pendingResolve = null;
        pendingReject = null;
        res(line);
      } else {
        queuedLines.push(line);
      }
    }
  };

  const onError = (err) => settleError(err);
  const onClose = () => {
    closed = true;
    if (pendingReject) {
      const rej = pendingReject;
      pendingResolve = null;
      pendingReject = null;
      rej(fatalError || new Error('SMTP connection closed unexpectedly'));
    }
  };
  const onTimeout = () => settleError(new Error(`SMTP timeout after ${timeoutMs}ms`));

  socket.setTimeout(timeoutMs);
  socket.on('data', onData);
  socket.on('error', onError);
  socket.on('close', onClose);
  socket.on('timeout', onTimeout);

  const nextLine = () => {
    if (queuedLines.length > 0) {
      return Promise.resolve(queuedLines.shift());
    }
    if (fatalError) return Promise.reject(fatalError);
    if (closed) return Promise.reject(new Error('SMTP connection closed'));
    return new Promise((resolve, reject) => {
      pendingResolve = resolve;
      pendingReject = reject;
    });
  };

  const readResponse = async () => {
    const lines = [];
    let code = 0;
    while (true) {
      const line = await nextLine();
      lines.push(line);
      const match = line.match(/^(\d{3})([ -])(.*)$/);
      if (!match) {
        throw new Error(`Invalid SMTP response line: ${line}`);
      }
      code = Number(match[1]);
      if (match[2] === ' ') {
        return { code, lines, message: lines.join('\n') };
      }
    }
  };

  return {
    readResponse,
    detach: cleanup,
  };
}

async function sendSmtpCommand(socket, reader, command, expectedCodes) {
  if (command !== null) {
    await new Promise((resolve, reject) => {
      socket.write(`${command}\r\n`, 'utf8', (err) => (err ? reject(err) : resolve()));
    });
  }
  const resp = await reader.readResponse();
  if (!expectedCodes.includes(resp.code)) {
    throw new Error(`SMTP error for "${command ? command.split(' ')[0] : 'CONNECT'}" (${resp.code}): ${resp.message}`);
  }
  return resp;
}

export function createSmtpMailer(options = {}) {
  const host = String(options.host || '').trim();
  const port = Number(options.port || (options.secure ? 465 : 587));
  const secure = Boolean(options.secure);
  const user = String(options.user || '');
  const pass = String(options.pass || '');
  const defaultFrom = String(options.from || user || 'alerts@adtv.local').trim();
  const rejectUnauthorized = options.rejectUnauthorized !== false;
  const timeoutMs = Number(options.timeoutMs || 10000);
  const useStartTls = options.useStartTls !== false;

  return {
    mode: 'smtp',
    isConfigured: Boolean(host),
    async sendMail(message = {}) {
      if (!host) {
        throw new Error('SMTP host is not configured');
      }
      const recipients = normalizeRecipients(message.to);
      if (recipients.length === 0) {
        throw new Error('Recipient email address is required');
      }

      const fromHeader = sanitizeHeader(message.from || defaultFrom);
      const fromAddr = extractEmailAddress(fromHeader);
      const subject = sanitizeHeader(message.subject || '');
      const textBody = String(message.text || '');
      const htmlBody = String(message.html || '');
      const messageId = `<${crypto.randomUUID()}@${os.hostname() || 'adtv.local'}>`;

      const servername = host && !net.isIP(host) ? host : undefined;
      const connectTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 10000;

      let socket = secure
        ? tls.connect({
            host,
            port,
            ...(servername ? { servername } : {}),
            rejectUnauthorized,
          })
        : net.connect({ host, port });

      try {
        await new Promise((resolve, reject) => {
          const eventName = secure ? 'secureConnect' : 'connect';
          let settled = false;
          let connectTimer = null;
          const cleanupConnect = () => {
            if (connectTimer) {
              clearTimeout(connectTimer);
              connectTimer = null;
            }
            socket.removeListener(eventName, onConnect);
            socket.removeListener('error', onErr);
            socket.removeListener('timeout', onTimeout);
          };
          const onConnect = () => {
            if (settled) return;
            settled = true;
            cleanupConnect();
            resolve();
          };
          const onErr = (err) => {
            if (settled) return;
            settled = true;
            cleanupConnect();
            reject(err);
          };
          const onTimeout = () => {
            if (settled) return;
            settled = true;
            cleanupConnect();
            const err = new Error(`SMTP timeout after ${connectTimeoutMs}ms`);
            if (!socket.destroyed) socket.destroy();
            reject(err);
          };
          connectTimer = setTimeout(onTimeout, connectTimeoutMs);
          connectTimer.unref?.();
          socket.setTimeout(connectTimeoutMs);
          socket.once(eventName, onConnect);
          socket.once('error', onErr);
          socket.once('timeout', onTimeout);
        });
      } catch (err) {
        if (!socket.destroyed) socket.destroy();
        throw err;
      }

      let reader = createSmtpLineReader(socket, timeoutMs);
      try {
        await sendSmtpCommand(socket, reader, null, [220]);
        const heloName = sanitizeHeader(os.hostname() || 'localhost');
        let ehloResp = await sendSmtpCommand(socket, reader, `EHLO ${heloName}`, [250]);
        let capabilities = ehloResp.lines.map((l) => l.slice(4).toUpperCase());

        if (!secure && useStartTls && capabilities.some((c) => c.startsWith('STARTTLS'))) {
          await sendSmtpCommand(socket, reader, 'STARTTLS', [220]);
          reader.detach();
          socket = await new Promise((resolve, reject) => {
            let settled = false;
            let upgradeTimer = null;
            const upgraded = tls.connect({
              socket,
              ...(servername ? { servername } : {}),
              rejectUnauthorized,
            });
            const cleanupUpgrade = () => {
              if (upgradeTimer) {
                clearTimeout(upgradeTimer);
                upgradeTimer = null;
              }
              upgraded.removeListener('secureConnect', onUpgradeConnect);
              upgraded.removeListener('error', onUpgradeErr);
              upgraded.removeListener('timeout', onUpgradeTimeout);
            };
            const onUpgradeConnect = () => {
              if (settled) return;
              settled = true;
              cleanupUpgrade();
              resolve(upgraded);
            };
            const onUpgradeErr = (err) => {
              if (settled) return;
              settled = true;
              cleanupUpgrade();
              if (!upgraded.destroyed) upgraded.destroy();
              reject(err);
            };
            const onUpgradeTimeout = () => {
              if (settled) return;
              settled = true;
              cleanupUpgrade();
              const err = new Error(`SMTP timeout after ${connectTimeoutMs}ms`);
              if (!upgraded.destroyed) upgraded.destroy();
              reject(err);
            };
            upgradeTimer = setTimeout(onUpgradeTimeout, connectTimeoutMs);
            upgradeTimer.unref?.();
            upgraded.setTimeout(connectTimeoutMs);
            upgraded.once('secureConnect', onUpgradeConnect);
            upgraded.once('error', onUpgradeErr);
            upgraded.once('timeout', onUpgradeTimeout);
          });
          reader = createSmtpLineReader(socket, timeoutMs);
          ehloResp = await sendSmtpCommand(socket, reader, `EHLO ${heloName}`, [250]);
          capabilities = ehloResp.lines.map((l) => l.slice(4).toUpperCase());
        }

        if (user && pass) {
          const authLine = capabilities.find((c) => c.startsWith('AUTH')) || '';
          if (authLine.includes('PLAIN') || !authLine.includes('LOGIN')) {
            const token = Buffer.from(`\u0000${user}\u0000${pass}`, 'utf8').toString('base64');
            await sendSmtpCommand(socket, reader, `AUTH PLAIN ${token}`, [235]);
          } else {
            await sendSmtpCommand(socket, reader, 'AUTH LOGIN', [334]);
            await sendSmtpCommand(socket, reader, Buffer.from(user, 'utf8').toString('base64'), [334]);
            await sendSmtpCommand(socket, reader, Buffer.from(pass, 'utf8').toString('base64'), [235]);
          }
        }

        await sendSmtpCommand(socket, reader, `MAIL FROM:<${fromAddr}>`, [250]);
        for (const rcpt of recipients) {
          await sendSmtpCommand(socket, reader, `RCPT TO:<${extractEmailAddress(rcpt)}>`, [250, 251]);
        }

        await sendSmtpCommand(socket, reader, 'DATA', [354]);

        const headers = [
          `From: ${fromHeader}`,
          `To: ${recipients.map(sanitizeHeader).join(', ')}`,
          `Subject: ${subject}`,
          `Date: ${new Date().toUTCString()}`,
          `Message-ID: ${messageId}`,
          'MIME-Version: 1.0',
        ];

        let rawPayload = '';
        if (htmlBody && textBody) {
          const boundary = `adtv-${crypto.randomUUID().replace(/-/g, '')}`;
          headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
          rawPayload = [
            headers.join('\r\n'),
            '',
            `--${boundary}`,
            'Content-Type: text/plain; charset=utf-8',
            'Content-Transfer-Encoding: 8bit',
            '',
            encodeBodyLines(textBody),
            `--${boundary}`,
            'Content-Type: text/html; charset=utf-8',
            'Content-Transfer-Encoding: 8bit',
            '',
            encodeBodyLines(htmlBody),
            `--${boundary}--`,
          ].join('\r\n');
        } else if (htmlBody) {
          headers.push('Content-Type: text/html; charset=utf-8');
          rawPayload = `${headers.join('\r\n')}\r\n\r\n${encodeBodyLines(htmlBody)}`;
        } else {
          headers.push('Content-Type: text/plain; charset=utf-8');
          rawPayload = `${headers.join('\r\n')}\r\n\r\n${encodeBodyLines(textBody)}`;
        }

        await new Promise((resolve, reject) => {
          socket.write(`${rawPayload}\r\n.\r\n`, 'utf8', (err) => (err ? reject(err) : resolve()));
        });
        const dataResp = await reader.readResponse();
        if (dataResp.code !== 250) {
          throw new Error(`SMTP DATA rejected (${dataResp.code}): ${dataResp.message}`);
        }

        try {
          await sendSmtpCommand(socket, reader, 'QUIT', [221]);
        } catch {
          // Ignore errors during QUIT after message acceptance
        }

        return {
          accepted: recipients,
          rejected: [],
          messageId,
        };
      } finally {
        reader.detach();
        if (!socket.destroyed) socket.destroy();
      }
    },
  };
}

export function createMailerFromEnv(env = process.env, customTransport = null) {
  if (customTransport) {
    if (typeof customTransport === 'function') {
      return {
        mode: 'custom',
        isConfigured: true,
        sendMail: customTransport,
      };
    }
    if (typeof customTransport.sendMail === 'function') {
      return {
        mode: customTransport.mode || 'custom',
        isConfigured: customTransport.isConfigured !== false,
        ...customTransport,
      };
    }
  }

  if (String(env.ALERT_MAIL_TRANSPORT || '').toLowerCase() === 'memory') {
    return createMemoryMailer({
      mode: 'memory',
      isConfigured: true,
      defaultFrom: env.SMTP_FROM || 'alerts@adtv.local',
    });
  }

  if (String(env.SMTP_HOST || '').trim()) {
    const secure = env.SMTP_SECURE === 'true' || env.SMTP_SECURE === '1';
    return createSmtpMailer({
      host: env.SMTP_HOST,
      port: Number(env.SMTP_PORT || (secure ? 465 : 587)),
      secure,
      user: env.SMTP_USER || '',
      pass: env.SMTP_PASS || '',
      from: env.SMTP_FROM || env.SMTP_USER || 'alerts@adtv.local',
      rejectUnauthorized: env.SMTP_REJECT_UNAUTHORIZED !== 'false' && env.SMTP_REJECT_UNAUTHORIZED !== '0',
    });
  }

  return createMemoryMailer({
    mode: 'unconfigured',
    isConfigured: false,
    defaultFrom: env.SMTP_FROM || 'alerts@adtv.local',
  });
}
