package com.adtv.kiosk

import android.content.Context
import android.provider.Settings
import com.adtv.kiosk.logic.DeviceSettings
import com.adtv.kiosk.logic.DeviceSettingsParser
import com.adtv.kiosk.logic.EmergencyContact
import com.adtv.kiosk.logic.EmergencyContactCodec
import com.adtv.kiosk.logic.RemoteServerConfig
import com.adtv.kiosk.logic.ResolvedServerUrl
import com.adtv.kiosk.logic.UrlNormalizer

object KioskPrefs {
    private const val PREFS_NAME = "adtv_kiosk_prefs"
    private const val KEY_SERVER_URL = "server_url"
    private const val KEY_MANUAL_SERVER_URL = "manual_server_url"
    private const val KEY_USE_MANUAL_SERVER_URL = "use_manual_server_url"
    private const val KEY_CACHED_SERVER_URL = "cached_server_url"
    private const val KEY_CACHED_FALLBACK_URL = "cached_fallback_server_url"
    private const val KEY_CACHED_UPDATED_AT = "cached_config_updated_at"
    private const val KEY_DEVICE_ID = "device_id"
    private const val KEY_REGISTRATION_CODE = "registration_code"
    private const val KEY_IS_REGISTERED = "is_registered"
    private const val KEY_EMERGENCY_CONTACT_JSON = "emergency_contact_json"
    private const val KEY_DEVICE_SETTINGS_JSON = "device_settings_json"

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun resolveServerUrl(
        context: Context,
        fetchedConfig: RemoteServerConfig? = null
    ): ResolvedServerUrl {
        val p = prefs(context)
        val useManual = p.getBoolean(KEY_USE_MANUAL_SERVER_URL, false)
        val manualUrl = p.getString(KEY_MANUAL_SERVER_URL, null)
            ?: if (useManual) p.getString(KEY_SERVER_URL, null) else null
        val cachedPrimary = p.getString(KEY_CACHED_SERVER_URL, null)
        val cachedFallback = p.getString(KEY_CACHED_FALLBACK_URL, null)

        return UrlNormalizer.resolveServerUrl(
            manualUrl = manualUrl,
            useManualOverride = useManual,
            fetchedPrimary = fetchedConfig?.serverUrl,
            fetchedFallback = fetchedConfig?.fallbackServerUrl,
            cachedPrimary = cachedPrimary,
            cachedFallback = cachedFallback,
            defaultUrl = BuildConfig.DEFAULT_SERVER_URL
        )
    }

    fun getServerUrl(context: Context): String {
        return resolveServerUrl(context).url
    }

    fun setServerUrl(context: Context, url: String) {
        val normalized = UrlNormalizer.normalizeBaseUrl(url)
        if (normalized == null) {
            clearManualServerUrl(context)
            return
        }
        prefs(context).edit()
            .putString(KEY_MANUAL_SERVER_URL, normalized)
            .putString(KEY_SERVER_URL, normalized)
            .putBoolean(KEY_USE_MANUAL_SERVER_URL, true)
            .apply()
    }

    fun clearManualServerUrl(context: Context) {
        prefs(context).edit()
            .remove(KEY_MANUAL_SERVER_URL)
            .remove(KEY_SERVER_URL)
            .putBoolean(KEY_USE_MANUAL_SERVER_URL, false)
            .apply()
    }

    fun isUsingManualServerUrl(context: Context): Boolean {
        return prefs(context).getBoolean(KEY_USE_MANUAL_SERVER_URL, false)
    }

    fun saveRemoteConfig(context: Context, config: RemoteServerConfig) {
        prefs(context).edit()
            .putString(KEY_CACHED_SERVER_URL, config.serverUrl)
            .putString(KEY_CACHED_FALLBACK_URL, config.fallbackServerUrl)
            .putString(KEY_CACHED_UPDATED_AT, config.updatedAt)
            .apply()
    }

    fun getCachedRemoteConfig(context: Context): RemoteServerConfig? {
        val p = prefs(context)
        val primary = UrlNormalizer.normalizeBaseUrl(p.getString(KEY_CACHED_SERVER_URL, null))
        val fallback = UrlNormalizer.normalizeBaseUrl(p.getString(KEY_CACHED_FALLBACK_URL, null))
        val updatedAt = p.getString(KEY_CACHED_UPDATED_AT, null)
        if (primary == null && fallback == null) return null
        return RemoteServerConfig(primary, fallback, updatedAt)
    }

    fun getDeviceId(context: Context): String {
        val p = prefs(context)
        val saved = p.getString(KEY_DEVICE_ID, null)
        if (!saved.isNullOrBlank()) return saved

        val androidId = Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID) ?: "0000"
        val generated = "tv-${androidId.take(6)}"
        p.edit().putString(KEY_DEVICE_ID, generated).apply()
        return generated
    }

    fun setDeviceId(context: Context, deviceId: String) {
        val trimmed = deviceId.trim()
        if (trimmed.isEmpty()) return
        prefs(context).edit()
            .putString(KEY_DEVICE_ID, trimmed)
            .apply()
    }

    fun getRegistrationCode(context: Context): String {
        return prefs(context).getString(KEY_REGISTRATION_CODE, "") ?: ""
    }

    fun setRegistrationCode(context: Context, code: String) {
        prefs(context).edit()
            .putString(KEY_REGISTRATION_CODE, code.trim().uppercase())
            .apply()
    }

    fun isRegistered(context: Context): Boolean {
        return prefs(context).getBoolean(KEY_IS_REGISTERED, false)
    }

    fun setRegistered(context: Context, registered: Boolean) {
        prefs(context).edit()
            .putBoolean(KEY_IS_REGISTERED, registered)
            .apply()
    }

    fun getEmergencyContact(context: Context): EmergencyContact {
        val raw = prefs(context).getString(KEY_EMERGENCY_CONTACT_JSON, null)
        return EmergencyContactCodec.fromJson(raw) ?: EmergencyContact()
    }

    fun saveEmergencyContact(context: Context, contact: EmergencyContact) {
        prefs(context).edit()
            .putString(KEY_EMERGENCY_CONTACT_JSON, EmergencyContactCodec.toJson(contact))
            .apply()
    }

    fun saveEmergencyContactJson(context: Context, json: String?): EmergencyContact? {
        val parsed = EmergencyContactCodec.fromJson(json) ?: return null
        saveEmergencyContact(context, parsed)
        return parsed
    }

    fun getDeviceSettings(context: Context): DeviceSettings {
        val raw = prefs(context).getString(KEY_DEVICE_SETTINGS_JSON, null)
        return DeviceSettingsParser.parse(raw) ?: DeviceSettings()
    }

    fun saveDeviceSettings(context: Context, settings: DeviceSettings) {
        prefs(context).edit()
            .putString(KEY_DEVICE_SETTINGS_JSON, DeviceSettingsParser.toJson(settings))
            .apply()
    }

    fun saveDeviceSettingsJson(context: Context, json: String?): DeviceSettings? {
        val parsed = DeviceSettingsParser.parse(json) ?: return null
        saveDeviceSettings(context, parsed)
        return parsed
    }
}
