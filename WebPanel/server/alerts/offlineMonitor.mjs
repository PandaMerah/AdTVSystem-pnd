let monitorTimer = null;
let alertEvalQueue = Promise.resolve();

function withAlertEvalLock(fn) {
  const run = alertEvalQueue.then(() => fn());
  alertEvalQueue = run.catch(() => {});
  return run;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function evaluateOfflineAlerts({ db, mailer, now = Date.now() }) {
  return withAlertEvalLock(async () => {
    const devices = await db.listDevices();
    const eligible = devices.filter((d) => {
      const isRegistered = Number(d.registered) === 1;
      const thresholdMinutes = Number(d.offline_alert_minutes || 0);
      const email = String(d.offline_alert_email || '').trim();
      const lastSeen = Number(d.last_seen || 0);
      const alreadySent = Boolean(d.offline_alert_sent_at);

      if (!isRegistered) return false;
      if (!Number.isFinite(thresholdMinutes) || thresholdMinutes <= 0) return false;
      if (!email) return false;
      if (!Number.isFinite(lastSeen) || lastSeen <= 0) return false;
      if (alreadySent) return false;

      const elapsedMs = now - lastSeen;
      return elapsedMs >= thresholdMinutes * 60_000;
    });

    if (!mailer || mailer.isConfigured === false) {
      return {
        evaluated: devices.length,
        sent: [],
        skipped: eligible.map((d) => d.id),
        errors: [],
      };
    }

    const sent = [];
    const errors = [];

    for (const device of eligible) {
      const email = String(device.offline_alert_email || '').trim();
      const thresholdMinutes = Number(device.offline_alert_minutes || 0);
      const lastSeen = Number(device.last_seen || 0);
      const offlineMinutes = Math.floor((now - lastSeen) / 60_000);
      const lastSeenIso = new Date(lastSeen).toISOString();
      const displayName = device.name || device.id;

      const subject = `[AdTV Alert] Screen "${displayName}" (${device.id}) is offline`;
      const text = [
        `Screen "${displayName}" (${device.id}) has been offline for ${offlineMinutes} minute(s).`,
        `Location: ${device.location || 'Unspecified'}`,
        `Last seen: ${lastSeenIso}`,
        `Configured threshold: ${thresholdMinutes} minute(s)`,
      ].join('\n');
      const html = [
        `<p>Screen <strong>${escapeHtml(displayName)}</strong> (<code>${escapeHtml(device.id)}</code>) has been offline for <strong>${escapeHtml(offlineMinutes)} minute(s)</strong>.</p>`,
        '<ul>',
        `<li><strong>Location:</strong> ${escapeHtml(device.location || 'Unspecified')}</li>`,
        `<li><strong>Last seen:</strong> ${escapeHtml(lastSeenIso)}</li>`,
        `<li><strong>Configured threshold:</strong> ${escapeHtml(thresholdMinutes)} minute(s)</li>`,
        '</ul>',
      ].join('');

      try {
        await mailer.sendMail({ to: email, subject, text, html });
        await db.setDeviceOfflineAlertSent(device.id, now, { expectedLastSeen: lastSeen });
        sent.push({
          deviceId: device.id,
          email,
          offlineMinutes,
          thresholdMinutes,
        });
      } catch (err) {
        errors.push({
          deviceId: device.id,
          email,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      evaluated: devices.length,
      sent,
      skipped: [],
      errors,
    };
  });
}

export function startOfflineMonitor({ db, getMailer, intervalMs = 60_000, onError } = {}) {
  stopOfflineMonitor();
  let inFlight = false;

  monitorTimer = setInterval(async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const mailer = typeof getMailer === 'function' ? getMailer() : null;
      await evaluateOfflineAlerts({ db, mailer, now: Date.now() });
    } catch (err) {
      if (typeof onError === 'function') {
        onError(err);
      } else {
        console.error('Offline monitor error:', err);
      }
    } finally {
      inFlight = false;
    }
  }, intervalMs);

  monitorTimer.unref?.();
  return monitorTimer;
}

export function stopOfflineMonitor() {
  if (monitorTimer) {
    clearInterval(monitorTimer);
    monitorTimer = null;
  }
}
