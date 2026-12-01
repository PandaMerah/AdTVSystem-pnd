import type {
  DashboardResponse,
  Device,
  DeviceCommandType,
  DriveConfigSummary,
  LayoutType,
  MediaItem,
  MediaStorageMode,
  MediaType,
  OfflineAlertCheckResult,
  Playlist,
  SocialLinksResponse,
  StandardDriveSettings,
  TransitionType,
} from './types';

const TOKEN_KEY = 'adtv_admin_token';

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers = new Headers(options.headers || {});
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, { ...options, headers });
  if (res.status === 401) {
    clearToken();
    throw new Error('Unauthorized');
  }
  const text = await res.text();
  if (!res.ok) {
    let errMsg = res.statusText || 'Request failed';
    if (text) {
      try {
        const parsed = JSON.parse(text) as { error?: string };
        if (parsed?.error) errMsg = parsed.error;
      } catch {
        errMsg = text;
      }
    }
    throw new Error(errMsg || 'Request failed');
  }
  if (res.status === 204 || !text) {
    return undefined as T;
  }
  return JSON.parse(text) as T;
}

export function fetchDashboard(now?: number): Promise<DashboardResponse> {
  const qs = typeof now === 'number' ? `?now=${encodeURIComponent(String(now))}` : '';
  return apiFetch<DashboardResponse>(`/api/admin/dashboard${qs}`);
}

export function fetchDevices(): Promise<Device[]> {
  return apiFetch<Device[]>('/api/admin/devices');
}

export function registerScreenByCode(payload: {
  registrationCode: string;
  name?: string;
  location?: string;
  playlist_id?: string | null;
  drive_config?: DriveConfigSummary | null;
}): Promise<{ device: Device }> {
  return apiFetch<{ device: Device }>('/api/admin/devices/register', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function createDevice(payload: {
  id?: string;
  name?: string;
  location?: string;
  playlist_id?: string | null;
  drive_config?: DriveConfigSummary | null;
}): Promise<Device> {
  return apiFetch<Device>('/api/admin/devices', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateDevice(
  id: string,
  payload: Partial<Device> & { power_on?: number | boolean }
): Promise<Device> {
  return apiFetch<Device>(`/api/admin/devices/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function deleteDevice(id: string): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(`/api/admin/devices/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export function sendDeviceCommand(
  id: string,
  command: DeviceCommandType
): Promise<{ ok: boolean; command?: string }> {
  return apiFetch<{ ok: boolean; command?: string }>(
    `/api/admin/devices/${encodeURIComponent(id)}/command`,
    {
      method: 'POST',
      body: JSON.stringify({ command }),
    }
  );
}

export function triggerOfflineAlertsCheck(now?: number): Promise<OfflineAlertCheckResult> {
  return apiFetch<OfflineAlertCheckResult>('/api/admin/alerts/check', {
    method: 'POST',
    body: JSON.stringify(typeof now === 'number' ? { now } : {}),
  });
}

export function fetchMedia(): Promise<MediaItem[]> {
  return apiFetch<MediaItem[]>('/api/admin/media');
}

export function fetchSocialLinks(): Promise<SocialLinksResponse> {
  return apiFetch<SocialLinksResponse>('/api/admin/media/social-links');
}

export function uploadMediaFile(params: {
  file: File;
  title?: string;
  screenId?: string;
  storageMode?: MediaStorageMode;
}): Promise<MediaItem> {
  const fd = new FormData();
  fd.append('file', params.file);
  if (params.title) fd.append('title', params.title);
  if (params.screenId) fd.append('screenId', params.screenId);
  if (params.storageMode) fd.append('storageMode', params.storageMode);
  return apiFetch<MediaItem>('/api/admin/media/upload', {
    method: 'POST',
    body: fd,
  });
}

export function addMediaUrl(payload: {
  title: string;
  url: string;
  type: MediaType;
}): Promise<MediaItem> {
  return apiFetch<MediaItem>('/api/admin/media/url', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function deleteMediaItem(id: string): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(`/api/admin/media/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export function fetchStandardDriveConfig(): Promise<StandardDriveSettings> {
  return apiFetch<StandardDriveSettings>('/api/admin/storage/drive');
}

export function updateStandardDriveConfig(
  payload: Partial<StandardDriveSettings>
): Promise<StandardDriveSettings> {
  return apiFetch<StandardDriveSettings>('/api/admin/storage/drive', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function fetchPlaylists(): Promise<Playlist[]> {
  return apiFetch<Playlist[]>('/api/admin/playlists');
}

export function createPlaylist(payload: {
  name: string;
  layout?: LayoutType;
  ticker_text?: string;
  ticker_speed?: number;
  bg_color?: string;
  accent_color?: string;
  show_clock?: boolean | number;
  show_branding?: boolean | number;
  branding_title?: string;
  sidebar_title?: string;
  sidebar_body?: string;
}): Promise<Playlist> {
  return apiFetch<Playlist>('/api/admin/playlists', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updatePlaylist(
  id: string,
  payload: {
    name?: string;
    layout?: LayoutType;
    ticker_text?: string;
    ticker_speed?: number;
    bg_color?: string;
    accent_color?: string;
    show_clock?: boolean | number;
    show_branding?: boolean | number;
    branding_title?: string;
    sidebar_title?: string;
    sidebar_body?: string;
  }
): Promise<Playlist> {
  return apiFetch<Playlist>(`/api/admin/playlists/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function replacePlaylistItems(
  id: string,
  items: Array<{
    id?: string;
    media_id: string;
    duration_sec: number;
    transition: TransitionType;
    muted: boolean | number;
  }>
): Promise<Playlist> {
  return apiFetch<Playlist>(`/api/admin/playlists/${encodeURIComponent(id)}/items`, {
    method: 'PUT',
    body: JSON.stringify({ items }),
  });
}

export function deletePlaylist(id: string): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(`/api/admin/playlists/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
