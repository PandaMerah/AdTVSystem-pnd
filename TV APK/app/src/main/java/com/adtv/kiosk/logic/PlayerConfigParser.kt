package com.adtv.kiosk.logic

import org.json.JSONObject

data class PlayerSyncSnapshot(
    val registered: Boolean,
    val registrationCode: String,
    val deviceSettings: DeviceSettings,
    val emergencyContact: EmergencyContact,
    val playlistRevision: String,
    val reloadAt: Long,
    val apkCheckAt: Long,
    val serverTime: Long,
    val rawJson: String,
    val settingsRevision: Long = 0L
)

data class RevisionSnapshot(
    val registered: Boolean?,
    val playlistId: String,
    val revision: String,
    val settingsRevision: Long,
    val powerOn: Boolean?,
    val reloadAt: Long,
    val apkCheckAt: Long
)

object PlayerConfigParser {
    fun parsePlayerConfig(json: String?): PlayerSyncSnapshot? {
        if (json.isNullOrBlank()) return null
        return try {
            val root = JSONObject(json.trim())
            val deviceObj = root.optJSONObject("device")

            val registered = when {
                root.has("registered") && !root.isNull("registered") -> parseBool(root.opt("registered"), false)
                deviceObj != null && deviceObj.has("registered") -> parseBool(deviceObj.opt("registered"), false)
                else -> false
            }

            val code = optSafeString(root, "registrationCode")
                .ifEmpty { optSafeString(root, "registration_code") }
                .ifEmpty { deviceObj?.let { optSafeString(it, "registration_code").ifEmpty { optSafeString(it, "registrationCode") } } ?: "" }
                .uppercase()

            val settings = if (deviceObj != null) {
                DeviceSettingsParser.parseFromObject(deviceObj)
            } else {
                DeviceSettingsParser.parseFromObject(root)
            }

            val ecObj = root.optJSONObject("emergencyContact")
                ?: root.optJSONObject("emergency_contact")
                ?: deviceObj?.let { extractJsonObjOrString(it, "emergency_contact", "emergencyContact") }
            val emergencyContact = EmergencyContactCodec.fromJsonObject(ecObj)

            val playlistObj = root.optJSONObject("playlist")
            val playlistRevision = playlistObj?.let { optSafeString(it, "revision") } ?: ""

            val reloadAt = deviceObj?.optLong("reload_at", 0L)
                ?: root.optLong("reloadAt", root.optLong("reload_at", 0L))
            val apkCheckAt = deviceObj?.optLong("apk_check_at", 0L)
                ?: root.optLong("apkCheckAt", root.optLong("apk_check_at", 0L))
            val serverTime = root.optLong("serverTime", 0L)
            val settingsRevision = when {
                root.has("settingsRevision") && !root.isNull("settingsRevision") ->
                    root.optLong("settingsRevision", 0L)
                root.has("settings_revision") && !root.isNull("settings_revision") ->
                    root.optLong("settings_revision", 0L)
                deviceObj != null && deviceObj.has("settings_revision") && !deviceObj.isNull("settings_revision") ->
                    deviceObj.optLong("settings_revision", 0L)
                deviceObj != null && deviceObj.has("settingsRevision") && !deviceObj.isNull("settingsRevision") ->
                    deviceObj.optLong("settingsRevision", 0L)
                else -> 0L
            }

            PlayerSyncSnapshot(
                registered = registered,
                registrationCode = code,
                deviceSettings = settings,
                emergencyContact = emergencyContact,
                playlistRevision = playlistRevision,
                reloadAt = reloadAt,
                apkCheckAt = apkCheckAt,
                serverTime = serverTime,
                rawJson = json,
                settingsRevision = settingsRevision
            )
        } catch (_: Exception) {
            null
        }
    }

    fun parseRevision(json: String?): RevisionSnapshot? {
        if (json.isNullOrBlank()) return null
        return try {
            val root = JSONObject(json.trim())
            val registered = if (root.has("registered") && !root.isNull("registered")) {
                parseBool(root.opt("registered"), false)
            } else {
                null
            }
            val powerOn = when {
                root.has("powerOn") && !root.isNull("powerOn") -> parseBool(root.opt("powerOn"), true)
                root.has("power_on") && !root.isNull("power_on") -> parseBool(root.opt("power_on"), true)
                else -> null
            }
            RevisionSnapshot(
                registered = registered,
                playlistId = optSafeString(root, "playlistId").ifEmpty { optSafeString(root, "playlist_id") },
                revision = optSafeString(root, "revision"),
                settingsRevision = root.optLong("settingsRevision", root.optLong("settings_revision", 0L)),
                powerOn = powerOn,
                reloadAt = root.optLong("reloadAt", root.optLong("reload_at", 0L)),
                apkCheckAt = root.optLong("apkCheckAt", root.optLong("apk_check_at", 0L))
            )
        } catch (_: Exception) {
            null
        }
    }

    private fun extractJsonObjOrString(obj: JSONObject, vararg keys: String): JSONObject? {
        for (key in keys) {
            if (!obj.has(key) || obj.isNull(key)) continue
            when (val raw = obj.opt(key)) {
                is JSONObject -> return raw
                is String -> {
                    val trimmed = raw.trim()
                    if (trimmed.startsWith("{")) {
                        try {
                            return JSONObject(trimmed)
                        } catch (_: Exception) {
                        }
                    }
                }
            }
        }
        return null
    }

    private fun optSafeString(obj: JSONObject, key: String): String {
        if (!obj.has(key) || obj.isNull(key)) return ""
        return obj.optString(key, "").trim()
    }

    private fun parseBool(raw: Any?, default: Boolean): Boolean {
        return when (raw) {
            is Boolean -> raw
            is Number -> raw.toInt() != 0
            is String -> when (raw.trim().lowercase()) {
                "true", "1", "yes", "on" -> true
                "false", "0", "no", "off" -> false
                else -> default
            }
            else -> default
        }
    }
}
