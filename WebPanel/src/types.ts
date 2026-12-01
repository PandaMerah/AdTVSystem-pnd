export type MediaType = 'image' | 'video' | 'document' | 'web' | 'youtube' | 'tiktok' | 'instagram';
export type ExtendedMediaType = MediaType;
export type MediaStorageMode = 'auto' | 'screen' | 'standard';
export type StorageAccountType = 'screen' | 'standard' | 'local' | 'social-json' | 'external-url';
export type SocialPlatform = 'youtube' | 'tiktok' | 'instagram';
export type LayoutType = 'fullscreen' | 'split' | 'lbar';
export type TransitionType = 'fade' | 'slide' | 'zoom' | 'none';
export type DeviceCommandType = 'reload' | 'apk-update' | 'power-off' | 'power-on';

export interface NetworkSettings {
  mode?: 'dhcp' | 'static' | string;
  wifiSsid?: string;
  ssid?: string;
  ipAddress?: string;
  ip?: string;
  gateway?: string;
  dns?: string;
  proxyUrl?: string;
  proxy?: string;
}

export interface SoundDisplaySettings {
  volume: number;
  muted: boolean;
  brightness: number;
  orientation: 'landscape' | 'portrait' | 'reverse-landscape' | 'reverse-portrait' | string;
}

export interface WorkingHoursConfig {
  enabled: boolean;
  start: string;
  end: string;
  days: number[];
  timezone: string;
}

export interface EmergencyContact {
  enabled: boolean;
  name: string;
  phone: string;
  email: string;
  message: string;
}

export interface DriveConfigSummary {
  enabled?: boolean;
  mode?: 'screen' | 'standard' | 'mock' | 'oauth' | string;
  email?: string;
  folderId?: string;
  clientId?: string;
  clientSecret?: string;
  refreshToken?: string;
  accessToken?: string;
  privateKey?: string;
  serviceAccountJson?: string;
  tokenUrl?: string;
  uploadUrl?: string;
  hasClientSecret?: boolean;
  hasRefreshToken?: boolean;
}

export interface StandardDriveSettings extends DriveConfigSummary {
  enabled: boolean;
  mode: 'mock' | 'oauth' | string;
}

export interface SocialLinkEntry {
  id: string;
  title: string;
  type: SocialPlatform;
  url: string;
  embedUrl: string;
  videoId: string;
  createdAt: number;
}

export interface SocialLinksResponse {
  updatedAt: number | null;
  links: SocialLinkEntry[];
}

export interface DashboardStats {
  total: number;
  online: number;
  offline: number;
  registered: number;
  unregistered: number;
}

export interface OfflineAlertSentEntry {
  deviceId: string;
  email: string;
  offlineMinutes?: number;
  thresholdMinutes?: number;
}

export interface OfflineAlertErrorEntry {
  deviceId: string;
  email: string;
  error: string;
}

export interface OfflineAlertCheckResult {
  ok: boolean;
  checkedAt: number;
  evaluated?: number;
  sent: OfflineAlertSentEntry[];
  skipped: string[];
  errors: OfflineAlertErrorEntry[];
}

export interface PlayerRevision {
  registered: boolean;
  playlistId: string | null;
  revision: string;
  settingsRevision: number;
  powerOn: boolean;
  reloadAt: number;
  apkCheckAt: number;
}

export interface TelemetryPayload {
  screenId?: string;
  ramTotalMb?: number;
  ramFreeMb?: number;
  storageTotalMb?: number;
  storageFreeMb?: number;
  uptimeSec?: number;
  softwareVersion?: string;
  resolution?: string;
  orientation?: string;
  hardwareVersion?: string;
  ipAddress?: string;
}

export interface AndroidKioskBridge {
  getVersionCode: () => number;
  getVersionName: () => string;
  getDeviceId: () => string;
  isDeviceOwner: () => boolean;
  checkForUpdate: () => void;
  reloadPage: () => void;
  openSettings: () => void;
  getTelemetryJson?: () => string;
  saveEmergencyContact?: (json: string) => void;
  applyDeviceSettings?: (json: string) => void;
  onRegistrationStateChanged?: (registered: boolean, registrationCode: string) => void;
}

export interface MediaItem {
  id: string;
  title: string;
  type: MediaType;
  url: string;
  filename: string | null;
  mime_type: string | null;
  size_bytes: number;
  embed_url?: string | null;
  embedUrl?: string | null;
  original_url?: string | null;
  storage_account?: StorageAccountType | string;
  storage_provider?: string | null;
  storageProvider?: string | null;
  drive_file_id?: string | null;
  screen_id?: string | null;
  created_at: number;
}

export type ExtendedMediaItem = MediaItem;

export interface PlaylistItem {
  id: string;
  playlist_id: string;
  media_id: string;
  sort_order: number;
  duration_sec: number;
  transition: TransitionType;
  muted: number;
  title: string;
  type: MediaType;
  url: string;
  original_url?: string | null;
  embed_url?: string | null;
  embedUrl?: string | null;
  storage_account?: StorageAccountType | string;
  storage_provider?: string | null;
  storageProvider?: string | null;
  mime_type: string | null;
}

export interface Playlist {
  id: string;
  name: string;
  layout: LayoutType;
  ticker_text: string;
  ticker_speed: number;
  bg_color: string;
  accent_color: string;
  show_clock: number;
  show_branding: number;
  branding_title: string;
  sidebar_title: string;
  sidebar_body: string;
  revision: string;
  updated_at: number;
  items: PlaylistItem[];
}

export interface Device {
  id: string;
  name: string;
  location: string;
  playlist_id: string | null;
  registered?: number;
  registration_code?: string | null;
  registered_at?: number | null;
  registered_by?: string | null;
  power_on?: number;
  reload_at?: number;
  apk_check_at?: number;
  settings_revision?: number;
  network_settings?: NetworkSettings;
  sound_display_settings?: SoundDisplaySettings;
  working_hours?: WorkingHoursConfig;
  offline_alert_minutes?: number;
  offline_alert_email?: string;
  offline_alert_sent_at?: number | null;
  emergency_contact?: EmergencyContact;
  drive_config?: DriveConfigSummary | null;
  version_code: number;
  version_name: string;
  is_device_owner: number;
  ip_address: string;
  resolution: string;
  orientation?: string;
  hardware_version?: string;
  software_version?: string;
  ram_total_mb?: number;
  ram_free_mb?: number;
  storage_total_mb?: number;
  storage_free_mb?: number;
  uptime_sec?: number;
  current_slide: string;
  last_seen: number;
  online?: boolean;
  sseConnected?: boolean;
}

export interface ApkRelease {
  id: string;
  version_code: number;
  version_name: string;
  filename: string;
  download_url?: string | null;
  size_bytes: number;
  sha256: string;
  changelog: string;
  mandatory: number;
  created_at: number;
}

export interface PlayerConfig {
  registered?: boolean;
  registrationCode?: string | null;
  device: Device;
  playlist: Playlist | null;
  emergencyContact?: EmergencyContact;
  serverTime: number;
}

export interface DashboardResponse {
  stats: DashboardStats;
  devices: Device[];
  counts: {
    playlists: number;
    media: number;
    apks: number;
  };
}
