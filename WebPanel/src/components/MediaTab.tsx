import { useMemo, useState } from 'react';
import {
  Upload,
  Link as LinkIcon,
  Trash2,
  Image as ImageIcon,
  Film,
  Globe,
  Search,
  LayoutGrid,
  List,
  Plus,
  X,
  Eye,
  ExternalLink,
} from 'lucide-react';
import { apiFetch } from '../api';
import type { MediaItem, MediaType } from '../types';

interface Props {
  media: MediaItem[];
  onRefresh: () => void;
  onToast: (msg: string) => void;
}

type FilterType = 'all' | MediaType;
type SortBy = 'newest' | 'name' | 'size';

export function MediaTab({ media, onRefresh, onToast }: Props) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterType>('all');
  const [sortBy, setSortBy] = useState<SortBy>('newest');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');

  const [showAddModal, setShowAddModal] = useState(false);
  const [addTab, setAddTab] = useState<'upload' | 'url'>('upload');
  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const [urlTitle, setUrlTitle] = useState('');
  const [urlValue, setUrlValue] = useState('');
  const [urlType, setUrlType] = useState<MediaType>('web');

  const [previewItem, setPreviewItem] = useState<MediaItem | null>(null);

  const uploadFiles = async (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (!arr.length) return;
    setUploading(true);
    try {
      for (const file of arr) {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('title', file.name.replace(/\.[^.]+$/, ''));
        await apiFetch('/api/admin/media/upload', { method: 'POST', body: fd });
      }
      onToast(`Uploaded ${arr.length} media file${arr.length > 1 ? 's' : ''}`);
      setShowAddModal(false);
      onRefresh();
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
    await apiFetch('/api/admin/media/url', {
      method: 'POST',
      body: JSON.stringify({ title: urlTitle.trim(), url: urlValue.trim(), type: urlType }),
    });
    setUrlTitle('');
    setUrlValue('');
    setShowAddModal(false);
    onToast('Web / URL media added to library');
    onRefresh();
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Delete this media item? It will also be removed from playlists.')) return;
    await apiFetch(`/api/admin/media/${id}`, { method: 'DELETE' });
    if (previewItem?.id === id) setPreviewItem(null);
    onToast('Media item deleted');
    onRefresh();
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return media
      .filter((m) => (filter === 'all' ? true : m.type === filter))
      .filter((m) => (!q ? true : m.title.toLowerCase().includes(q) || m.url.toLowerCase().includes(q)))
      .sort((a, b) => {
        if (sortBy === 'name') return a.title.localeCompare(b.title);
        if (sortBy === 'size') return b.size_bytes - a.size_bytes;
        return b.created_at - a.created_at;
      });
  }, [media, filter, search, sortBy]);

  const counts = {
    all: media.length,
    image: media.filter((m) => m.type === 'image').length,
    video: media.filter((m) => m.type === 'video').length,
    web: media.filter((m) => m.type === 'web').length,
  };

  const typeBadge = (type: MediaType) => {
    if (type === 'image')
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/90 px-2 py-0.5 text-[11px] font-semibold text-white">
          <ImageIcon className="h-3 w-3" /> Image
        </span>
      );
    if (type === 'video')
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-indigo-500/90 px-2 py-0.5 text-[11px] font-semibold text-white">
          <Film className="h-3 w-3" /> Video
        </span>
      );
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/90 px-2 py-0.5 text-[11px] font-semibold text-white">
        <Globe className="h-3 w-3" /> Web
      </span>
    );
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">Media Library</h1>
          <p className="text-sm text-slate-500 dark:text-zinc-400">
            Upload images and videos or add live web pages to use across your playlists.
          </p>
        </div>
        <button
          onClick={() => setShowAddModal(true)}
          className="inline-flex items-center gap-2 rounded-lg bg-orange-500 px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-orange-600"
        >
          <Plus className="h-4 w-4" />
          Add Media
        </button>
      </div>

      {/* Yodeck-style Filter & Search Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'image', label: 'Images' },
              { id: 'video', label: 'Videos' },
              { id: 'web', label: 'Web Pages' },
            ] as { id: FilterType; label: string }[]
          ).map((f) => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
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
          {filtered.map((m) => (
            <div
              key={m.id}
              className="group overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs transition hover:border-orange-300 dark:border-zinc-800 dark:bg-zinc-900/70 dark:hover:border-orange-500/50"
            >
              <div
                onClick={() => setPreviewItem(m)}
                className="relative aspect-video cursor-pointer overflow-hidden bg-slate-900"
              >
                {m.type === 'image' ? (
                  <img src={m.url} alt={m.title} className="h-full w-full object-cover transition duration-300 group-hover:scale-105" />
                ) : m.type === 'video' ? (
                  <video src={m.url} className="h-full w-full object-cover" muted />
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-slate-900 text-slate-300">
                    <Globe className="h-8 w-8 text-orange-400" />
                    <span className="max-w-[85%] truncate px-2 text-xs text-slate-400">{m.url}</span>
                  </div>
                )}
                <div className="absolute top-2 left-2">{typeBadge(m.type)}</div>
                <div className="absolute inset-0 flex items-center justify-center bg-black/0 opacity-0 transition group-hover:bg-black/30 group-hover:opacity-100">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-white/95 px-3 py-1 text-xs font-semibold text-slate-900 shadow">
                    <Eye className="h-3.5 w-3.5" /> Preview
                  </span>
                </div>
              </div>
              <div className="flex items-center justify-between gap-2 p-3.5">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-slate-900 dark:text-white">{m.title}</div>
                  <div className="text-xs text-slate-400 dark:text-zinc-500">
                    {m.size_bytes > 0 ? `${(m.size_bytes / 1024 / 1024).toFixed(2)} MB` : 'External / Web URL'}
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
          ))}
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
                <th className="px-4 py-3">Size / Source</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
              {filtered.map((m) => (
                <tr key={m.id} className="hover:bg-slate-50 dark:hover:bg-zinc-800/40">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <div
                        onClick={() => setPreviewItem(m)}
                        className="h-10 w-16 shrink-0 cursor-pointer overflow-hidden rounded-md bg-slate-900"
                      >
                        {m.type === 'image' ? (
                          <img src={m.url} alt={m.title} className="h-full w-full object-cover" />
                        ) : m.type === 'video' ? (
                          <video src={m.url} className="h-full w-full object-cover" muted />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-orange-400">
                            <Globe className="h-4 w-4" />
                          </div>
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-slate-900 dark:text-white">{m.title}</div>
                        <div className="max-w-xs truncate text-xs text-slate-400 dark:text-zinc-500">{m.url}</div>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3">{typeBadge(m.type)}</td>
                  <td className="px-4 py-3 text-xs text-slate-500 dark:text-zinc-400">
                    {m.size_bytes > 0 ? `${(m.size_bytes / 1024 / 1024).toFixed(2)} MB` : 'External URL'}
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
              ))}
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
                onClick={() => setAddTab('upload')}
                className={`border-b-2 px-4 py-2.5 text-xs font-semibold ${
                  addTab === 'upload'
                    ? 'border-orange-500 text-orange-600 dark:text-orange-400'
                    : 'border-transparent text-slate-500 hover:text-slate-700 dark:text-zinc-400'
                }`}
              >
                Upload Images / Videos
              </button>
              <button
                onClick={() => setAddTab('url')}
                className={`border-b-2 px-4 py-2.5 text-xs font-semibold ${
                  addTab === 'url'
                    ? 'border-orange-500 text-orange-600 dark:text-orange-400'
                    : 'border-transparent text-slate-500 hover:text-slate-700 dark:text-zinc-400'
                }`}
              >
                Web Page / Remote URL
              </button>
            </div>

            <div className="p-5">
              {addTab === 'upload' ? (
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
                    Supports PNG, JPG, WebP, MP4, WebM
                  </p>
                  <input
                    type="file"
                    multiple
                    accept="image/*,video/*"
                    className="hidden"
                    onChange={handleFileInput}
                    disabled={uploading}
                  />
                </label>
              ) : (
                <form onSubmit={handleAddUrl} className="space-y-4">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                      Media Title
                    </label>
                    <input
                      value={urlTitle}
                      onChange={(e) => setUrlTitle(e.target.value)}
                      placeholder="e.g. Live Weather Dashboard"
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
                      placeholder="https://..."
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                      required
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                      Media Type
                    </label>
                    <select
                      value={urlType}
                      onChange={(e) => setUrlType(e.target.value as MediaType)}
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                    >
                      <option value="web">Web Page (iframe)</option>
                      <option value="image">Remote Image URL</option>
                      <option value="video">Remote Video URL</option>
                    </select>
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
                      <LinkIcon className="h-4 w-4" /> Add URL
                    </button>
                  </div>
                </form>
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
                  href={previewItem.url}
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
                <iframe src={previewItem.url} title={previewItem.title} className="h-full w-full border-0 bg-white" />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
