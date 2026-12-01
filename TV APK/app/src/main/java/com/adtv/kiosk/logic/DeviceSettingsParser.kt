package com.adtv.kiosk.logic

import org.json.JSONArray
import org.json.JSONObject

enum class ScreenOrientationMode(val wireValue: String) {
    LANDSCAPE("landscape"),
    PORTRAIT("portrait"),
    REVERSE_LANDSCAPE("reverse_landscape"),
    REVERSE_PORTRAIT("reverse_portrait"),
    AUTO("auto");

    companion object {
        fun fromWire(raw: String?): ScreenOrientationMode {
            val normalized = raw?.trim()?.lowercase()?.replace('-', '_') ?: return LANDSCAPE
            return when (normalized) {
                "portrait" -> PORTRAIT
                "reverse_landscape", "reverselandscape", "landscape_flipped" -> REVERSE_LANDSCAPE
                "reverse_portrait", "reverseportrait", "portrait_flipped" -> REVERSE_PORTRAIT
                "auto", "unspecified", "sensor" -> AUTO
                else -> LANDSCAPE
            }
        }
    }
}

data class SoundDisplaySettings(
    val volume: Int = 100,
    val muted: Boolean = false,
    val brightness: Int = 100,
    val orientation: ScreenOrientationMode = ScreenOrientationMode.LANDSCAPE
)

data class WorkingHoursConfig(
    val enabled: Boolean = false,
    val start: String = "08:00",
    val end: String = "22:00",
    val days: Set<Int> = setOf(1, 2, 3, 4, 5, 6, 7),
    val timezone: String = "UTC"
)

data class NetworkSettings(
    val mode: String = "auto",
    val ssid: String = "",
    val proxy: String = "",
    val dns: String = "",
    val rawJson: String = "{}"
)

data class DeviceSettings(
    val powerOn: Boolean = true,
    val soundDisplay: SoundDisplaySettings = SoundDisplaySettings(),
    val workingHours: WorkingHoursConfig = WorkingHoursConfig(),
    val network: NetworkSettings = NetworkSettings()
)

object DeviceSettingsParser {
    private val ALL_DAYS = setOf(1, 2, 3, 4, 5, 6, 7)

    fun parse(json: String?): DeviceSettings? {
        if (json.isNullOrBlank()) return null
        return try {
            val obj = JSONObject(json.trim())
            parseFromObject(obj)
        } catch (_: Exception) {
            null
        }
    }

    fun parseFromObject(obj: JSONObject): DeviceSettings {
        val target = if (!hasSettingsKeys(obj) && obj.has("device") && !obj.isNull("device")) {
            obj.optJSONObject("device") ?: obj
        } else {
            obj
        }

        val powerOn = parseBooleanField(target, "powerOn", "power_on", true)

        val sdObj = extractSubObject(target, "soundDisplaySettings", "sound_display_settings", "soundDisplay")
        val soundDisplay = parseSoundDisplay(sdObj ?: target)

        val whObj = extractSubObject(target, "workingHours", "working_hours")
        val workingHours = parseWorkingHours(whObj)

        val netObj = extractSubObject(target, "networkSettings", "network_settings", "network")
        val network = parseNetwork(netObj)

        return DeviceSettings(
            powerOn = powerOn,
            soundDisplay = soundDisplay,
            workingHours = workingHours,
            network = network
        )
    }

    fun toJson(settings: DeviceSettings): String {
        val sd = JSONObject().apply {
            put("volume", settings.soundDisplay.volume)
            put("muted", settings.soundDisplay.muted)
            put("brightness", settings.soundDisplay.brightness)
            put("orientation", settings.soundDisplay.orientation.wireValue)
        }
        val wh = JSONObject().apply {
            put("enabled", settings.workingHours.enabled)
            put("start", settings.workingHours.start)
            put("end", settings.workingHours.end)
            put("days", JSONArray(settings.workingHours.days.sorted()))
            put("timezone", settings.workingHours.timezone)
        }
        val net = try {
            JSONObject(settings.network.rawJson)
        } catch (_: Exception) {
            JSONObject()
        }.apply {
            put("mode", settings.network.mode)
            put("ssid", settings.network.ssid)
            put("proxy", settings.network.proxy)
            put("dns", settings.network.dns)
        }
        return JSONObject().apply {
            put("powerOn", settings.powerOn)
            put("sound_display_settings", sd)
            put("working_hours", wh)
            put("network_settings", net)
        }.toString()
    }

    private fun hasSettingsKeys(obj: JSONObject): Boolean {
        val keys = listOf(
            "powerOn", "power_on",
            "soundDisplaySettings", "sound_display_settings", "soundDisplay",
            "workingHours", "working_hours",
            "networkSettings", "network_settings", "network",
            "volume", "muted", "brightness", "orientation"
        )
        return keys.any { obj.has(it) }
    }

    private fun parseSoundDisplay(obj: JSONObject): SoundDisplaySettings {
        val volume = parseIntClamped(obj, "volume", 100, 0, 100)
        val muted = parseBooleanField(obj, "muted", "isMuted", false)
        val brightness = parseIntClamped(obj, "brightness", 100, 0, 100)
        val orientationRaw = optSafeString(obj, "orientation")
        return SoundDisplaySettings(
            volume = volume,
            muted = muted,
            brightness = brightness,
            orientation = ScreenOrientationMode.fromWire(orientationRaw)
        )
    }

    private fun parseWorkingHours(obj: JSONObject?): WorkingHoursConfig {
        if (obj == null) return WorkingHoursConfig()
        val enabled = parseBooleanField(obj, "enabled", "isEnabled", false)
        val start = optSafeString(obj, "start").ifEmpty { "08:00" }
        val end = optSafeString(obj, "end").ifEmpty { "22:00" }
        val timezone = optSafeString(obj, "timezone").ifEmpty { "UTC" }
        val days = parseDays(obj)
        return WorkingHoursConfig(
            enabled = enabled,
            start = start,
            end = end,
            days = days,
            timezone = timezone
        )
    }

    private fun parseDays(obj: JSONObject): Set<Int> {
        if (!obj.has("days") || obj.isNull("days")) return ALL_DAYS
        val raw = obj.opt("days")
        return when (raw) {
            is JSONArray -> {
                val set = LinkedHashSet<Int>()
                for (i in 0 until raw.length()) {
                    val v = raw.optInt(i, -1)
                    if (v in 1..7) set.add(v)
                }
                set
            }
            is String -> {
                val trimmed = raw.trim()
                if (trimmed.isEmpty()) return emptySet()
                if (trimmed.startsWith("[")) {
                    return try {
                        val arr = JSONArray(trimmed)
                        val set = LinkedHashSet<Int>()
                        for (i in 0 until arr.length()) {
                            val v = arr.optInt(i, -1)
                            if (v in 1..7) set.add(v)
                        }
                        set
                    } catch (_: Exception) {
                        ALL_DAYS
                    }
                }
                trimmed.split(",").mapNotNull { it.trim().toIntOrNull() }.filter { it in 1..7 }.toSet()
            }
            else -> ALL_DAYS
        }
    }

    private fun parseNetwork(obj: JSONObject?): NetworkSettings {
        if (obj == null) return NetworkSettings()
        val mode = optSafeString(obj, "mode").ifEmpty { "auto" }
        val ssid = optSafeString(obj, "ssid").ifEmpty { optSafeString(obj, "wifiSsid") }
        val proxy = optSafeString(obj, "proxy").ifEmpty { optSafeString(obj, "proxyUrl") }
        val dns = optSafeString(obj, "dns")
        return NetworkSettings(
            mode = mode,
            ssid = ssid,
            proxy = proxy,
            dns = dns,
            rawJson = obj.toString()
        )
    }

    private fun extractSubObject(obj: JSONObject, vararg keys: String): JSONObject? {
        for (key in keys) {
            if (!obj.has(key) || obj.isNull(key)) continue
            val value = obj.opt(key)
            when (value) {
                is JSONObject -> return value
                is String -> {
                    val trimmed = value.trim()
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

    private fun parseIntClamped(obj: JSONObject, key: String, default: Int, min: Int, max: Int): Int {
        if (!obj.has(key) || obj.isNull(key)) return default
        val raw = obj.opt(key)
        return when (raw) {
            is Int, is Short, is Byte -> raw.toInt().coerceIn(min, max)
            is Long -> raw.coerceIn(min.toLong(), max.toLong()).toInt()
            is Float, is Double -> {
                val d = raw.toDouble()
                if (!d.isFinite()) default else d.coerceIn(min.toDouble(), max.toDouble()).toInt()
            }
            is java.math.BigInteger -> raw.coerceIn(
                java.math.BigInteger.valueOf(min.toLong()),
                java.math.BigInteger.valueOf(max.toLong())
            ).toInt()
            is java.math.BigDecimal -> raw.coerceIn(
                java.math.BigDecimal.valueOf(min.toLong()),
                java.math.BigDecimal.valueOf(max.toLong())
            ).toInt()
            is Number -> {
                val d = raw.toDouble()
                if (!d.isFinite()) default else d.coerceIn(min.toDouble(), max.toDouble()).toInt()
            }
            is String -> {
                val trimmed = raw.trim()
                if (trimmed.isEmpty()) return default
                val asLong = trimmed.toLongOrNull()
                if (asLong != null) {
                    asLong.coerceIn(min.toLong(), max.toLong()).toInt()
                } else {
                    val asDouble = trimmed.toDoubleOrNull()
                    if (asDouble == null || !asDouble.isFinite()) default
                    else asDouble.coerceIn(min.toDouble(), max.toDouble()).toInt()
                }
            }
            else -> default
        }
    }

    private fun parseBooleanField(obj: JSONObject, primaryKey: String, altKey: String, default: Boolean): Boolean {
        val key = when {
            obj.has(primaryKey) && !obj.isNull(primaryKey) -> primaryKey
            obj.has(altKey) && !obj.isNull(altKey) -> altKey
            else -> return default
        }
        val raw = obj.opt(key)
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
