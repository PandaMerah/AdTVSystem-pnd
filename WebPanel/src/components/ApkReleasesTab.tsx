import { useState } from 'react';
import { Upload, Trash2, Shield, Terminal, CheckCircle2 } from 'lucide-react';
import { apiFetch } from '../api';
import type { ApkRelease } from '../types';

interface Props {
  releases: ApkRelease[];
  onRefresh: () => void;
  onToast: (msg: string) => void;
}

function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function getSafeDownloadHref(release: ApkRelease): string | null {
  const raw = (release.download_url || '').trim();
  if (!raw) {
    return `/api/apk/download/${encodeURIComponent(release.filename)}`;
  }
  if (raw.startsWith('/') && !raw.startsWith('//') && !raw.includes('\\')) {
    return raw;
  }
  if (isSafeHttpUrl(raw)) {
    return new URL(raw).toString();
  }
  return null;
}

export function ApkReleasesTab({ releases, onRefresh, onToast }: Props) {
  const [mode, setMode] = useState<'url' | 'file'>('file');
  const [file, setFile] = useState<File | null>(null);
  const [downloadUrl, setDownloadUrl] = useState('');
  const [sha256, setSha256] = useState('');
  const [versionCode, setVersionCode] = useState('2');
  const [versionName, setVersionName] = useState('1.0.1');
  const [changelog, setChangelog] = useState('');
  const [mandatory, setMandatory] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const trimmedCode = versionCode.trim();
    const parsedCode = Number(trimmedCode);
    if (!trimmedCode || !Number.isInteger(parsedCode) || parsedCode < 1 || !versionName.trim()) {
      setError('Version code must be an integer >= 1 and version name is required');
      return;
    }
    if (mode === 'url' && !isSafeHttpUrl(downloadUrl)) {
      setError('Download URL must be a valid http:// or https:// URL');
      return;
    }
    if (mode === 'file' && !file) {
      setError('Please select an APK file');
      return;
    }
    setUploading(true);
    try {
      if (mode === 'url') {
        await apiFetch('/api/admin/apk/url', {
          method: 'POST',
          body: JSON.stringify({
            versionCode: parsedCode,
            versionName: versionName.trim(),
            downloadUrl: downloadUrl.trim(),
            sha256,
            changelog,
            mandatory,
          }),
        });
        setDownloadUrl('');
        setSha256('');
      } else {
        if (!file) return;
        const fd = new FormData();
        fd.append('file', file);
        fd.append('versionCode', String(parsedCode));
        fd.append('versionName', versionName.trim());
        fd.append('changelog', changelog);
        fd.append('mandatory', String(mandatory));
        await apiFetch('/api/admin/apk/upload', { method: 'POST', body: fd });
        setFile(null);
      }
      setChangelog('');
      onToast(`Published APK v${versionName.trim()} (#${parsedCode})`);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Delete this APK release?')) return;
    await apiFetch(`/api/admin/apk/${id}`, { method: 'DELETE' });
    onToast('APK release deleted');
    onRefresh();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900 dark:text-white">Kiosk APK OTA Releases</h1>
        <p className="text-sm text-slate-500 dark:text-zinc-400">
          Upload signed Kiosk APK builds. Provisioned Device Owner TVs verify SHA-256 and silently install + relaunch.
        </p>
      </div>

      <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-4 text-sm text-indigo-900 dark:border-indigo-500/30 dark:bg-indigo-950/20 dark:text-indigo-200">
        <div className="flex items-center gap-2 font-semibold text-indigo-700 dark:text-indigo-300">
          <Terminal className="h-4 w-4" /> One-Time ADB Device Owner Provisioning
        </div>
        <p className="mt-1 text-xs text-indigo-700/80 dark:text-indigo-200/80">
          Run once on a fresh Android TV (with no Google/user accounts signed in) after installing the Kiosk APK:
        </p>
        <code className="mt-2 block rounded-lg bg-slate-900 px-3 py-2 font-mono text-xs text-emerald-400 dark:bg-zinc-950">
          adb shell dpm set-device-owner com.adtv.kiosk/.KioskDeviceAdminReceiver
        </code>
      </div>

      <form
        onSubmit={handleUpload}
        className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-bold text-slate-900 dark:text-white">Publish New APK Release</h3>
          <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs dark:border-zinc-700 dark:bg-zinc-950">
            <button
              type="button"
              onClick={() => setMode('file')}
              className={`rounded-md px-2.5 py-1 font-semibold ${
                mode === 'file' ? 'bg-orange-500 text-white' : 'text-slate-500 dark:text-zinc-400'
              }`}
            >
              Upload .apk
            </button>
            <button
              type="button"
              onClick={() => setMode('url')}
              className={`rounded-md px-2.5 py-1 font-semibold ${
                mode === 'url' ? 'bg-orange-500 text-white' : 'text-slate-500 dark:text-zinc-400'
              }`}
            >
              External APK URL
            </button>
          </div>
        </div>

        {error && <div className="rounded-lg bg-rose-500/15 px-3 py-2 text-sm text-rose-600 dark:text-rose-300">{error}</div>}

        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-500 dark:text-zinc-400">
              Version Code (integer)
            </label>
            <input
              type="number"
              min={1}
              required
              value={versionCode}
              onChange={(e) => setVersionCode(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-500 dark:text-zinc-400">Version Name</label>
            <input
              required
              value={versionName}
              onChange={(e) => setVersionName(e.target.value)}
              placeholder="1.0.1"
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
            />
          </div>
          {mode === 'file' ? (
            <div key="apk-file-field">
              <label className="mb-1 block text-xs font-semibold text-slate-500 dark:text-zinc-400">
                Signed APK File (.apk)
              </label>
              <input
                type="file"
                accept=".apk"
                required
                onChange={(e) => setFile(e.target.files?.[0] || null)}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm text-slate-700 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300"
              />
            </div>
          ) : (
            <div key="apk-sha256-field">
              <label className="mb-1 block text-xs font-semibold text-slate-500 dark:text-zinc-400">
                SHA-256 (optional)
              </label>
              <input
                value={sha256}
                onChange={(e) => setSha256(e.target.value)}
                placeholder="64-char hex checksum"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
              />
            </div>
          )}
        </div>

        {mode === 'url' && (
          <input
            type="url"
            required
            value={downloadUrl}
            onChange={(e) => setDownloadUrl(e.target.value)}
            placeholder="https://github.com/.../releases/download/v1.0.1/app-release.apk"
            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
          />
        )}

        <input
          value={changelog}
          onChange={(e) => setChangelog(e.target.value)}
          placeholder="Changelog / release notes..."
          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
        />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-zinc-200">
            <input type="checkbox" checked={mandatory} onChange={(e) => setMandatory(e.target.checked)} />
            Push immediate silent OTA check to all connected TVs
          </label>
          <button
            type="submit"
            disabled={uploading || (mode === 'file' ? !file : !downloadUrl)}
            className="inline-flex items-center gap-2 rounded-lg bg-orange-500 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-600 disabled:opacity-50"
          >
            <Upload className="h-4 w-4" />
            {uploading ? 'Publishing...' : 'Publish APK'}
          </button>
        </div>
      </form>

      <div className="space-y-3">
        {releases.length === 0 && (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-400 dark:border-zinc-800 dark:bg-zinc-900/40 dark:text-zinc-500">
            No APK releases published yet. Endpoint <code className="text-slate-600 dark:text-zinc-300">GET /api/apk/latest</code> will serve the highest versionCode once uploaded.
          </div>
        )}
        {releases.map((r, i) => (
          <div
            key={r.id}
            className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70"
          >
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="font-bold text-slate-900 dark:text-white">v{r.version_name}</span>
                <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600 dark:bg-zinc-800 dark:text-zinc-300">
                  code {r.version_code}
                </span>
                {i === 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400">
                    <CheckCircle2 className="h-3 w-3" /> Latest
                  </span>
                )}
                {r.mandatory ? (
                  <span className="inline-flex items-center gap-1 rounded bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                    <Shield className="h-3 w-3" /> Mandatory
                  </span>
                ) : null}
              </div>
              <div className="text-xs text-slate-500 dark:text-zinc-400">{r.changelog || 'No changelog'}</div>
              <div className="font-mono text-[11px] text-slate-400 dark:text-zinc-500">
                SHA-256: {r.sha256} • {(r.size_bytes / 1024 / 1024).toFixed(2)} MB
              </div>
            </div>
            <div className="flex items-center gap-2">
              {(() => {
                const safeHref = getSafeDownloadHref(r);
                return safeHref ? (
                  <a
                    href={safeHref}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    Download
                  </a>
                ) : (
                  <span
                    data-testid={`apk-unsafe-url-${r.id}`}
                    className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-600 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
                  >
                    Unsafe URL
                  </span>
                );
              })()}
              <button
                onClick={() => handleDelete(r.id)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
