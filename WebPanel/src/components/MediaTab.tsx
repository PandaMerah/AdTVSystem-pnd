import { useMemo, useState } from 'react';
import {
  Upload,
  Link as LinkIcon,
  Trash2,
  Image as ImageIcon,
  Film,
  Globe,
  FileText,
  Play,
  Share2,
  Search,
  LayoutGrid,
  List,
  Plus,
  X,
  Eye,
  ExternalLink,
  HardDrive,
  AlertCircle,
} from 'lucide-react';
import {
  addMediaUrl,
  deleteMediaItem,
  fetchSocialLinks,
  fetchStandardDriveConfig,
  updateStandardDriveConfig,
  uploadMediaFile,
} from '../api';
import type {
  Device,
  MediaItem,
  MediaStorageMode,
  MediaType,
  SocialLinkEntry,
  StandardDriveSettings,
} from '../types';

interface Props {
  media: MediaItem[];
  devices?: Device[];
  onRefresh: () => void;
  onToast: (msg: string) => void;
}

type FilterType = 'all' | MediaType;
type SortBy = 'newest' | 'name' | 'size';

function getStorageLabel(m: MediaItem): { label: string; className: string } {
  const acct = m.storage_account || '';
  const provider = m.storage_provider || m.storageProvider || '';
  if (acct === 'screen' || provider === 'google-drive-screen') {
    return {
      label: m.screen_id ? `Screen Drive (${m.screen_id})` : 'Screen Drive',
      className: 'bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300',
    };
  }
  if (acct === 'standard' || provider === 'google-drive-standard') {
    return {
      label: 'Standard Drive',
      className: 'bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300',
    };
  }
  if (acct === 'social-json' || provider === 'social-links-json') {
    return {
      label: 'Social JSON',
      className: 'bg-fuchsia-50 text-fuchsia-700 dark:bg-fuchsia-500/15 dark:text-fuchsia-300',
    };
  }
  if (acct === 'external-url' || provider === 'external-url') {
    return {
      label: 'External URL',
      className: 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
    };
  }
  return {
    label: 'Local Storage',
    className: 'bg-slate-100 text-slate-600 dark:bg-zinc-800 dark:text-zinc-300',
  };
}

export function MediaTab({ media, devices = [], onRefresh, onToast }: Props) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterType>('all');
  const [sortBy, setSortBy] = useState<SortBy>('newest');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');

  const [showAddModal, setShowAddModal] = useState(false);
  const [addTab, setAddTab] = useState<'upload' | 'url'>('upload');
  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [modalError, setModalError] = useState('');

  const [uploadScreenId, setUploadScreenId] = useState('');
  const [storageMode, setStorageMode] = useState<MediaStorageMode>('auto');

  const [urlTitle, setUrlTitle] = useState('');
  const [urlValue, setUrlValue] = useState('');
  const [urlType, setUrlType] = useState<MediaType>('web');

  const [previewItem, setPreviewItem] = useState<MediaItem | null>(null);

  // Standard Google Drive Config Modal
  const [showDriveModal, setShowDriveModal] = useState(false);
  const [driveLoading, setDriveLoading] = useState(false);
  const [driveSaving, setDriveSaving] = useState(false);
  const [driveError, setDriveError] = useState('');
  const [driveConfig, setDriveConfig] = useState<StandardDriveSettings>({
    enabled: false,
    mode: 'mock',
    email: '',
    folderId: '',
    clientId: '',
    clientSecret: '',
    refreshToken: '',
    tokenUrl: '',
    uploadUrl: '',
    hasClientSecret: false,
    hasRefreshToken: false,
  });

  // Social Links JSON Modal
  const [showSocialModal, setShowSocialModal] = useState(false);
  const [socialLoading, setSocialLoading] = useState(false);
  const [socialError, setSocialError] = useState('');
  const [socialLinks, setSocialLinks] = useState<SocialLinkEntry[]>([]);
  const [socialUpdatedAt, setSocialUpdatedAt] = useState<number | null>(null);

  const openDriveModal = async () => {
    setShowDriveModal(true);
    setDriveLoading(true);
    setDriveError('');
    try {
      const cfg = await fetchStandardDriveConfig();
      setDriveConfig({
        enabled: Boolean(cfg.enabled),
        mode: cfg.mode || 'mock',
        email: cfg.email || '',
        folderId: cfg.folderId || '',
        clientId: cfg.clientId || '',
        clientSecret: cfg.clientSecret || '',
        refreshToken: cfg.refreshToken || '',
        tokenUrl: cfg.tokenUrl || '',
        uploadUrl: cfg.uploadUrl || '',
        hasClientSecret: Boolean(cfg.hasClientSecret),
        hasRefreshToken: Boolean(cfg.hasRefreshToken),
      });
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Failed to load Standard Drive settings');
    } finally {
      setDriveLoading(false);
    }
  };

  const handleSaveDrive = async (e: React.FormEvent) => {
    e.preventDefault();
    setDriveSaving(true);
    setDriveError('');
    try {
      const payload: Partial<StandardDriveSettings> = {
        enabled: Boolean(driveConfig.enabled),
        mode: driveConfig.mode || 'mock',
        email: (driveConfig.email || '').trim(),
        folderId: (driveConfig.folderId || '').trim(),
        clientId: (driveConfig.clientId || '').trim(),
        tokenUrl: (driveConfig.tokenUrl || '').trim(),
        uploadUrl: (driveConfig.uploadUrl || '').trim(),
      };
      if (driveConfig.clientSecret) {
        payload.clientSecret = driveConfig.clientSecret;
      } else if (!driveConfig.hasClientSecret) {
        payload.clientSecret = '';
      }
      if (driveConfig.refreshToken) {
        payload.refreshToken = driveConfig.refreshToken;
      } else if (!driveConfig.hasRefreshToken) {
        payload.refreshToken = '';
      }
      await updateStandardDriveConfig(payload);
      setShowDriveModal(false);
      onToast('Standard Google Drive configuration saved');
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Failed to save Standard Drive config');
    } finally {
      setDriveSaving(false);
    }
  };

  const openSocialModal = async () => {
    setShowSocialModal(true);
    setSocialLoading(true);
    setSocialError('');
    try {
      const data = await fetchSocialLinks();
      setSocialLinks(data.links || []);
      setSocialUpdatedAt(data.updatedAt ?? null);
    } catch (err) {
      setSocialError(err instanceof Error ? err.message : 'Failed to load social links JSON');
    } finally {
      setSocialLoading(false);
    }
  };

  const uploadFiles = async (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (!arr.length) return;
    setUploading(true);
    setModalError('');
    try {
      for (const file of arr) {
        await uploadMediaFile({
          file,
          title: file.name.replace(/\.[^.]+$/, ''),
          screenId: uploadScreenId || undefined,
          storageMode,
        });
      }
      onToast(`Uploaded ${arr.length} media file${arr.length > 1 ? 's' : ''}`);
      setShowAddModal(false);
      onRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Upload failed';
      setModalError(msg);
      onToast(`Upload failed: ${msg}`);
    } finally {
      setUploading(false);
    }
  };

  const handleFileInput = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.length) {
      await uploadFiles(e.target.files);
      e.target.value = '';
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    if (e.dataTransfer.files?.length) {
      await uploadFiles(e.dataTransfer.files);
    }
  };

  const handleAddUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlTitle.trim() || !urlValue.trim()) return;
    setModalError('');
    try {
      await addMediaUrl({
        title: urlTitle.trim(),
        url: urlValue.trim(),
        type: urlType,
      });
      setUrlTitle('');
      setUrlValue('');
      setShowAddModal(false);
      onToast(`${urlType.toUpperCase()} media added to library`);
      onRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to add URL';
      setModalError(msg);
      onToast(`Failed to add media: ${msg}`);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Delete this media item? It will also be removed from playlists.')) return;
    try {
      await deleteMediaItem(id);
      if (previewItem?.id === id) setPreviewItem(null);
      onToast('Media item deleted');
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? `Delete failed: ${err.message}` : 'Delete failed');
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return media
      .filter((m) => (filter === 'all' ? true : m.type === filter))
      .filter((m) =>
        !q
          ? true
          : m.title.toLowerCase().includes(q) ||
            m.url.toLowerCase().includes(q) ||
            (m.type || '').toLowerCase().includes(q)
      )
      .sort((a, b) => {
        if (sortBy === 'name') return a.title.localeCompare(b.title);
        if (sortBy === 'size') return b.size_bytes - a.size_bytes;
        return b.created_at - a.created_at;
      });
  }, [media, filter, search, sortBy]);

  const counts: Record<FilterType, number> = {
    all: media.length,
    image: media.filter((m) => m.type === 'image').length,
    video: media.filter((m) => m.type === 'video').length,
    document: media.filter((m) => m.type === 'document').length,
    web: media.filter((m) => m.type === 'web').length,
    youtube: media.filter((m) => m.type === 'youtube').length,
    tiktok: media.filter((m) => m.type === 'tiktok').length,
    instagram: media.filter((m) => m.type === 'instagram').length,
  };

  const typeBadge = (type: MediaType) => {
    switch (type) {
      case 'image':
        return (
          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/90 px-2 py-0.5 text-[11px] font-semibold text-white">
            <ImageIcon className="h-3 w-3" /> Image
          </span>
        );
      case 'video':
        return (
          <span className="inline-flex items-center gap-1 rounded-md bg-indigo-500/90 px-2 py-0.5 text-[11px] font-semibold text-white">
            <Film className="h-3 w-3" /> Video
          </span>
        );
      case 'document':
        return (
          <span className="inline-flex items-center gap-1 rounded-md bg-rose-500/90 px-2 py-0.5 text-[11px] font-semibold text-white">
            <FileText className="h-3 w-3" /> PDF
          </span>
        );
      case 'youtube':
        return (
          <span className="inline-flex items-center gap-1 rounded-md bg-red-600/95 px-2 py-0.5 text-[11px] font-semibold text-white">
            <Play className="h-3 w-3" /> YouTube
          </span>
        );
      case 'tiktok':
        return (
          <span className="inline-flex items-center gap-1 rounded-md bg-zinc-800/95 px-2 py-0.5 text-[11px] font-semibold text-white">
            <Share2 className="h-3 w-3" /> TikTok
          </span>
        );
      case 'instagram':
        return (
          <span className="inline-flex items-center gap-1 rounded-md bg-pink-600/95 px-2 py-0.5 text-[11px] font-semibold text-white">
            <Share2 className="h-3 w-3" /> Instagram
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/90 px-2 py-0.5 text-[11px] font-semibold text-white">
            <Globe className="h-3 w-3" /> Web
          </span>
        );
    }
  };

  const renderCardThumbnail = (m: MediaItem, compact = false) => {
    if (m.type === 'image') {
      return (
        <img
          src={m.url}
          alt={m.title}
          className={`h-full w-full object-cover ${compact ? '' : 'transition duration-300 group-hover:scale-105'}`}
        />
      );
    }
    if (m.type === 'video') {
      return <video src={m.url} className="h-full w-full object-cover" muted />;
    }
    if (m.type === 'document') {
      return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-slate-900 text-rose-400">
          <FileText className={compact ? 'h-4 w-4' : 'h-8 w-8'} />
          {!compact && <span className="text-xs font-medium text-slate-300">PDF Document</span>}
        </div>
      );
    }
    if (m.type === 'youtube' || m.type === 'tiktok' || m.type === 'instagram') {
      return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-slate-900 text-white">
          <Play className={`${compact ? 'h-4 w-4' : 'h-8 w-8'} text-orange-400`} />
          {!compact && (
            <span className="max-w-[85%] truncate px-2 text-xs text-slate-300">
              {m.type.toUpperCase()} · {m.original_url || m.url}
            </span>
          )}
        </div>
      );
    }
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-slate-900 text-slate-300">
        <Globe className={`${compact ? 'h-4 w-4' : 'h-8 w-8'} text-orange-400`} />
        {!compact && <span className="max-w-[85%] truncate px-2 text-xs text-slate-400">{m.url}</span>}
      </div>
    );
  };

  const urlPlaceholder =
    urlType === 'youtube'
      ? 'https://www.youtube.com/watch?v=...'
      : urlType === 'tiktok'
        ? 'https://www.tiktok.com/@creator/video/1234567890'
        : urlType === 'instagram'
          ? 'https://www.instagram.com/reel/ABC123/'
          : urlType === 'document'
            ? 'https://example.com/menu.pdf'
            : 'https://...';

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">Media Library</h1>
          <p className="text-sm text-slate-500 dark:text-zinc-400">
            Upload images, videos, and PDF documents to Google Drive or add web pages and YouTube / TikTok / Instagram links.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={openSocialModal}
            data-testid="media-social-links-btn"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <Share2 className="h-3.5 w-3.5 text-fuchsia-500" />
            Social Links JSON
          </button>
          <button
            onClick={openDriveModal}
            data-testid="media-standard-drive-btn"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <HardDrive className="h-3.5 w-3.5 text-violet-500" />
            Standard Drive Settings
          </button>
          <button
            onClick={() => {
              setModalError('');
              setShowAddModal(true);
            }}
            data-testid="media-add-btn"
            className="inline-flex items-center gap-2 rounded-lg bg-orange-500 px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-orange-600"
          >
            <Plus className="h-4 w-4" />
            Add Media
          </button>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'image', label: 'Images' },
              { id: 'video', label: 'Videos' },
              { id: 'document', label: 'PDF Docs' },
              { id: 'web', label: 'Web Pages' },
              { id: 'youtube', label: 'YouTube' },
              { id: 'tiktok', label: 'TikTok' },
              { id: 'instagram', label: 'Instagram' },
            ] as { id: FilterType; label: string }[]
          ).map((f) => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id)}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                filter === f.id
                  ? 'bg-orange-500 text-white'
                  : 'text-slate-600 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-zinc-800'
              }`}
            >
              {f.label} ({counts[f.id]})
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search media..."
              className="w-48 rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-8 text-xs text-slate-900 placeholder-slate-400 focus:border-orange-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
            />
          </div>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortBy)}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
          >
            <option value="newest">Newest first</option>
            <option value="name">Name (A-Z)</option>
            <option value="size">File size</option>
          </select>

          <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-zinc-700 dark:bg-zinc-950">
            <button
              onClick={() => setViewMode('grid')}
              className={`rounded-md p-1.5 ${
                viewMode === 'grid'
                  ? 'bg-white text-slate-900 shadow-2xs dark:bg-zinc-800 dark:text-white'
                  : 'text-slate-400 hover:text-slate-600'
              }`}
              title="Grid view"
            >
              <LayoutGrid className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => setViewMode('list')}
              className={`rounded-md p-1.5 ${
                viewMode === 'list'
                  ? 'bg-white text-slate-900 shadow-2xs dark:bg-zinc-800 dark:text-white'
                  : 'text-slate-400 hover:text-slate-600'
              }`}
              title="List view"
            >
              <List className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Empty State */}
      {filtered.length === 0 && (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white py-14 text-center dark:border-zinc-700 dark:bg-zinc-900/40">
          <ImageIcon className="h-10 w-10 text-slate-300 dark:text-zinc-600" />
          <p className="mt-3 text-sm font-semibold text-slate-700 dark:text-zinc-300">No media assets found</p>
          <p className="mt-1 text-xs text-slate-400 dark:text-zinc-500">
            {search || filter !== 'all' ? 'Try clearing your search or filter.' : 'Click "Add Media" to upload your first asset.'}
          </p>
        </div>
      )}

      {/* Grid View */}
      {viewMode === 'grid' && filtered.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filtered.map((m) => {
            const storageInfo = getStorageLabel(m);
            return (
              <div
                key={m.id}
                className="group overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs transition hover:border-orange-300 dark:border-zinc-800 dark:bg-zinc-900/70 dark:hover:border-orange-500/50"
              >
                <div
                  onClick={() => setPreviewItem(m)}
                  className="relative aspect-video cursor-pointer overflow-hidden bg-slate-900"
                >
                  {renderCardThumbnail(m)}
                  <div className="absolute top-2 left-2">{typeBadge(m.type)}</div>
                  <div className="absolute inset-0 flex items-center justify-center bg-black/0 opacity-0 transition group-hover:bg-black/30 group-hover:opacity-100">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-white/95 px-3 py-1 text-xs font-semibold text-slate-900 shadow">
                      <Eye className="h-3.5 w-3.5" /> Preview
                    </span>
                  </div>
                </div>
                <div className="flex items-start justify-between gap-2 p-3.5">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-slate-900 dark:text-white">{m.title}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-400 dark:text-zinc-500">
                      <span>{m.size_bytes > 0 ? `${(m.size_bytes / 1024 / 1024).toFixed(2)} MB` : 'Remote / Link'}</span>
                      <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${storageInfo.className}`}>
                        {storageInfo.label}
                      </span>
                    </div>
                  </div>
                  <button
                    onClick={() => handleDelete(m.id)}
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:text-zinc-500 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                    title="Delete media"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* List View */}
      {viewMode === 'list' && filtered.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500 uppercase dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400">
              <tr>
                <th className="px-4 py-3">Asset</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Storage</th>
                <th className="px-4 py-3">Size</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
              {filtered.map((m) => {
                const storageInfo = getStorageLabel(m);
                return (
                  <tr key={m.id} className="hover:bg-slate-50 dark:hover:bg-zinc-800/40">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <div
                          onClick={() => setPreviewItem(m)}
                          className="h-10 w-16 shrink-0 cursor-pointer overflow-hidden rounded-md bg-slate-900"
                        >
                          {renderCardThumbnail(m, true)}
                        </div>
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-slate-900 dark:text-white">{m.title}</div>
                          <div className="max-w-xs truncate text-xs text-slate-400 dark:text-zinc-500">
                            {m.original_url || m.url}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">{typeBadge(m.type)}</td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex rounded px-2 py-0.5 text-[11px] font-semibold ${storageInfo.className}`}>
                        {storageInfo.label}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500 dark:text-zinc-400">
                      {m.size_bytes > 0 ? `${(m.size_bytes / 1024 / 1024).toFixed(2)} MB` : 'Remote / Link'}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          onClick={() => setPreviewItem(m)}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800 dark:hover:text-white"
                          title="Preview"
                        >
                          <Eye className="h-4 w-4" />
                        </button>
                        <button
                          onClick={() => handleDelete(m.id)}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                          title="Delete"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Add Media Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-zinc-800">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Add Media to Library</h3>
              <button
                onClick={() => setShowAddModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex border-b border-slate-100 px-5 dark:border-zinc-800">
              <button
                onClick={() => {
                  setAddTab('upload');
                  setModalError('');
                }}
                className={`border-b-2 px-4 py-2.5 text-xs font-semibold ${
                  addTab === 'upload'
                    ? 'border-orange-500 text-orange-600 dark:text-orange-400'
                    : 'border-transparent text-slate-500 hover:text-slate-700 dark:text-zinc-400'
                }`}
              >
                Upload Images / Videos / PDFs
              </button>
              <button
                onClick={() => {
                  setAddTab('url');
                  setModalError('');
                }}
                className={`border-b-2 px-4 py-2.5 text-xs font-semibold ${
                  addTab === 'url'
                    ? 'border-orange-500 text-orange-600 dark:text-orange-400'
                    : 'border-transparent text-slate-500 hover:text-slate-700 dark:text-zinc-400'
                }`}
              >
                Web Page / Social Video URL
              </button>
            </div>

            <div className="space-y-4 p-5">
              {modalError && (
                <div
                  data-testid="media-modal-error"
                  className="flex items-start gap-2 rounded-lg bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700 dark:bg-rose-500/15 dark:text-rose-300"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{modalError}</span>
                </div>
              )}

              {addTab === 'upload' ? (
                <div className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                        Google Drive Storage Mode
                      </label>
                      <select
                        value={storageMode}
                        onChange={(e) => setStorageMode(e.target.value as MediaStorageMode)}
                        data-testid="media-storage-mode-select"
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                      >
                        <option value="auto">Auto (Screen Drive → Standard Drive → Local)</option>
                        <option value="screen">Selected Screen Google Drive</option>
                        <option value="standard">Standard Google Drive Account</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                        Target Screen (for Screen Drive)
                      </label>
                      <select
                        value={uploadScreenId}
                        onChange={(e) => setUploadScreenId(e.target.value)}
                        data-testid="media-screen-select"
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                      >
                        <option value="">None (use Standard Drive / fallback)</option>
                        {devices.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name} ({d.id}){d.drive_config?.enabled ? ' · Drive Configured' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <label
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragActive(true);
                    }}
                    onDragLeave={() => setDragActive(false)}
                    onDrop={handleDrop}
                    className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-10 text-center transition ${
                      dragActive
                        ? 'border-orange-500 bg-orange-50 dark:bg-orange-500/10'
                        : 'border-slate-300 bg-slate-50 hover:border-orange-400 dark:border-zinc-700 dark:bg-zinc-950'
                    }`}
                  >
                    <Upload className="h-9 w-9 text-orange-500" />
                    <p className="mt-3 text-sm font-semibold text-slate-800 dark:text-white">
                      {uploading ? 'Uploading files...' : 'Drag & drop files here, or click to browse'}
                    </p>
                    <p className="mt-1 text-xs text-slate-400 dark:text-zinc-500">
                      Supports PNG, JPG, WebP, SVG, MP4, WebM, and PDF documents
                    </p>
                    <input
                      type="file"
                      multiple
                      accept="image/*,video/*,application/pdf,.pdf"
                      className="hidden"
                      onChange={handleFileInput}
                      disabled={uploading}
                    />
                  </label>
                </div>
              ) : (
                <form onSubmit={handleAddUrl} className="space-y-4">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                      Media Type
                    </label>
                    <select
                      value={urlType}
                      onChange={(e) => setUrlType(e.target.value as MediaType)}
                      data-testid="media-url-type-select"
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                    >
                      <option value="web">Web Page (iframe)</option>
                      <option value="youtube">YouTube Video Link (JSON Store)</option>
                      <option value="tiktok">TikTok Video Link (JSON Store)</option>
                      <option value="instagram">Instagram Video / Reel Link (JSON Store)</option>
                      <option value="document">Remote PDF Document URL</option>
                      <option value="image">Remote Image URL</option>
                      <option value="video">Remote Video URL</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                      Media Title
                    </label>
                    <input
                      value={urlTitle}
                      onChange={(e) => setUrlTitle(e.target.value)}
                      placeholder="e.g. Promo Reel or Live Weather Dashboard"
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                      required
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                      URL
                    </label>
                    <input
                      value={urlValue}
                      onChange={(e) => setUrlValue(e.target.value)}
                      placeholder={urlPlaceholder}
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                      required
                    />
                  </div>
                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setShowAddModal(false)}
                      className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="inline-flex items-center gap-2 rounded-lg bg-orange-500 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-600"
                    >
                      <LinkIcon className="h-4 w-4" /> Add Media
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Standard Google Drive Settings Modal */}
      {showDriveModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-zinc-800">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Standard Google Drive Account</h3>
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  Fallback Google Drive account used when a screen does not have its own Drive configured.
                </p>
              </div>
              <button
                onClick={() => setShowDriveModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleSaveDrive} className="max-h-[80vh] space-y-3.5 overflow-y-auto p-5">
              {driveLoading && <div className="text-xs text-slate-400">Loading configuration...</div>}
              {driveError && (
                <div className="rounded-lg bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
                  {driveError}
                </div>
              )}

              <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-zinc-700 dark:bg-zinc-950">
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-zinc-200">
                  <input
                    type="checkbox"
                    checked={Boolean(driveConfig.enabled)}
                    onChange={(e) => setDriveConfig((c) => ({ ...c, enabled: e.target.checked }))}
                  />
                  Enable Standard Google Drive Storage
                </label>
                <select
                  value={driveConfig.mode || 'mock'}
                  onChange={(e) => setDriveConfig((c) => ({ ...c, mode: e.target.value }))}
                  className="rounded border border-slate-200 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                >
                  <option value="mock">Mock / Local Test Mode</option>
                  <option value="oauth">Google OAuth2 Mode</option>
                </select>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                    Drive Account Email
                  </label>
                  <input
                    value={driveConfig.email || ''}
                    onChange={(e) => setDriveConfig((c) => ({ ...c, email: e.target.value }))}
                    placeholder="signage-standard@company.com"
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                    Target Folder ID
                  </label>
                  <input
                    value={driveConfig.folderId || ''}
                    onChange={(e) => setDriveConfig((c) => ({ ...c, folderId: e.target.value }))}
                    placeholder="1A2B3C..."
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                  OAuth Client ID
                </label>
                <input
                  value={driveConfig.clientId || ''}
                  onChange={(e) => setDriveConfig((c) => ({ ...c, clientId: e.target.value }))}
                  placeholder="client-id.apps.googleusercontent.com"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                    Client Secret {driveConfig.hasClientSecret ? '(saved)' : ''}
                  </label>
                  <input
                    type="password"
                    value={driveConfig.clientSecret || ''}
                    onChange={(e) => setDriveConfig((c) => ({ ...c, clientSecret: e.target.value }))}
                    placeholder="Leave *** to keep existing"
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                    Refresh Token {driveConfig.hasRefreshToken ? '(saved)' : ''}
                  </label>
                  <input
                    type="password"
                    value={driveConfig.refreshToken || ''}
                    onChange={(e) => setDriveConfig((c) => ({ ...c, refreshToken: e.target.value }))}
                    placeholder="Leave *** to keep existing"
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowDriveModal(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={driveSaving}
                  className="rounded-lg bg-orange-500 px-4 py-2 text-xs font-semibold text-white hover:bg-orange-600 disabled:opacity-50"
                >
                  {driveSaving ? 'Saving...' : 'Save Standard Drive'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Social Links JSON Modal */}
      {showSocialModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-zinc-800">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Social Video Links JSON Store</h3>
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  Persisted YouTube, TikTok, and Instagram links loaded from social-links.json
                  {socialUpdatedAt ? ` · Updated ${new Date(socialUpdatedAt).toLocaleString()}` : ''}
                </p>
              </div>
              <button
                onClick={() => setShowSocialModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="max-h-[70vh] overflow-y-auto p-5">
              {socialLoading && <div className="text-xs text-slate-400">Loading social links...</div>}
              {socialError && (
                <div className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
                  {socialError}
                </div>
              )}
              {!socialLoading && !socialError && socialLinks.length === 0 && (
                <div className="py-8 text-center text-xs text-slate-400">
                  No YouTube, TikTok, or Instagram links saved yet.
                </div>
              )}
              {socialLinks.length > 0 && (
                <div className="space-y-2.5">
                  {socialLinks.map((link) => (
                    <div
                      key={link.id}
                      className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-950"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-900 dark:text-white">{link.title}</span>
                        <span className="rounded bg-slate-200 px-2 py-0.5 font-mono text-[10px] uppercase text-slate-700 dark:bg-zinc-800 dark:text-zinc-300">
                          {link.type}
                        </span>
                      </div>
                      <div className="mt-1 truncate text-slate-500 dark:text-zinc-400">Source: {link.url}</div>
                      <div className="truncate font-mono text-[11px] text-orange-600 dark:text-orange-400">
                        Embed: {link.embedUrl}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Preview Modal */}
      {previewItem && (
        <div
          onClick={() => setPreviewItem(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-3xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
          >
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5 dark:border-zinc-800">
              <div className="flex items-center gap-2.5">
                {typeBadge(previewItem.type)}
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">{previewItem.title}</h3>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href={previewItem.original_url || previewItem.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> Open
                </a>
                <button
                  onClick={() => setPreviewItem(null)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>
            <div className="aspect-video bg-black">
              {previewItem.type === 'image' ? (
                <img src={previewItem.url} alt={previewItem.title} className="h-full w-full object-contain" />
              ) : previewItem.type === 'video' ? (
                <video src={previewItem.url} controls autoPlay className="h-full w-full object-contain" />
              ) : (
                <iframe
                  src={previewItem.embed_url || previewItem.embedUrl || previewItem.url}
                  title={previewItem.title}
                  className="h-full w-full border-0 bg-white"
                  allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
