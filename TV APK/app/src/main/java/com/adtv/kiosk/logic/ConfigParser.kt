package com.adtv.kiosk.logic

import org.json.JSONObject

data class RemoteServerConfig(
    val serverUrl: String?,
    val fallbackServerUrl: String?,
    val updatedAt: String?
)

object ConfigParser {
    fun parseRemoteConfig(jsonString: String?): RemoteServerConfig? {
        if (jsonString.isNullOrBlank()) return null
        return try {
            val obj = JSONObject(jsonString.trim())
            val rawPrimary = optNonBlankString(obj, "serverUrl")
                ?: optNonBlankString(obj, "server_url")
            val rawFallback = optNonBlankString(obj, "fallbackServerUrl")
                ?: optNonBlankString(obj, "fallback_server_url")
            val updatedAt = optNonBlankString(obj, "updatedAt")
                ?: optNonBlankString(obj, "updated_at")

            val primary = UrlNormalizer.normalizeBaseUrl(rawPrimary)
            val fallback = UrlNormalizer.normalizeBaseUrl(rawFallback)
            if (primary == null && fallback == null) {
                return null
            }
            RemoteServerConfig(
                serverUrl = primary,
                fallbackServerUrl = fallback,
                updatedAt = updatedAt
            )
        } catch (_: Exception) {
            null
        }
    }

    private fun optNonBlankString(obj: JSONObject, key: String): String? {
        if (!obj.has(key) || obj.isNull(key)) return null
        val value = obj.optString(key, "").trim()
        return value.ifEmpty { null }
    }
}
