package com.adtv.kiosk.logic

import java.net.URI
import java.net.URLEncoder

enum class ServerUrlSource {
    MANUAL_OVERRIDE,
    REMOTE_CONFIG,
    REMOTE_FALLBACK,
    CACHED_CONFIG,
    CACHED_FALLBACK,
    BUILT_IN_DEFAULT
}

data class ResolvedServerUrl(
    val url: String,
    val source: ServerUrlSource
)

object UrlNormalizer {
    private const val FALLBACK_BUILT_IN = "https://adtv-system-pnd.vercel.app"

    fun normalizeBaseUrl(raw: String?): String? {
        if (raw.isNullOrBlank()) return null
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        if (trimmed.any { it.code < 0x20 || it.code == 0x7F } || trimmed.contains('\\')) return null
        return try {
            val uri = URI(trimmed)
            val scheme = uri.scheme?.lowercase() ?: return null
            if (scheme != "http" && scheme != "https") return null
            val host = uri.host ?: return null
            if (host.isBlank()) return null
            val authority = uri.rawAuthority ?: return null
            val cleanPath = (uri.rawPath ?: "").trimEnd('/')
            "$scheme://$authority$cleanPath"
        } catch (_: Exception) {
            null
        }
    }

    fun resolveUrl(baseUrl: String, relativeOrAbsolute: String): String? {
        val target = relativeOrAbsolute.trim()
        if (target.isEmpty()) return null
        if (target.any { it.code < 0x20 || it.code == 0x7F } || target.contains('\\')) return null
        if (target.startsWith("//")) return null

        return try {
            val parsed = URI(target)
            val scheme = parsed.scheme?.lowercase()
            if (scheme != null) {
                if (scheme != "http" && scheme != "https") return null
                if (parsed.host.isNullOrBlank()) return null
                target
            } else {
                val base = normalizeBaseUrl(baseUrl) ?: return null
                val path = if (target.startsWith("/")) target else "/$target"
                val combined = "$base$path"
                URI(combined)
                combined
            }
        } catch (_: Exception) {
            null
        }
    }

    fun buildPlayerUrl(baseUrl: String, deviceId: String): String {
        val base = normalizeBaseUrl(baseUrl) ?: baseUrl.trim().trimEnd('/')
        val encodedId = URLEncoder.encode(deviceId.trim(), "UTF-8").replace("+", "%20")
        return "$base/player/$encodedId"
    }

    fun buildApiUrl(baseUrl: String, path: String): String {
        val base = normalizeBaseUrl(baseUrl) ?: baseUrl.trim().trimEnd('/')
        val cleanPath = if (path.startsWith("/")) path else "/$path"
        return "$base$cleanPath"
    }

    fun resolveServerUrl(
        manualUrl: String?,
        useManualOverride: Boolean,
        fetchedPrimary: String?,
        fetchedFallback: String?,
        cachedPrimary: String?,
        cachedFallback: String?,
        defaultUrl: String
    ): ResolvedServerUrl {
        if (useManualOverride) {
            normalizeBaseUrl(manualUrl)?.let {
                return ResolvedServerUrl(it, ServerUrlSource.MANUAL_OVERRIDE)
            }
        }
        normalizeBaseUrl(fetchedPrimary)?.let {
            return ResolvedServerUrl(it, ServerUrlSource.REMOTE_CONFIG)
        }
        normalizeBaseUrl(fetchedFallback)?.let {
            return ResolvedServerUrl(it, ServerUrlSource.REMOTE_FALLBACK)
        }
        normalizeBaseUrl(cachedPrimary)?.let {
            return ResolvedServerUrl(it, ServerUrlSource.CACHED_CONFIG)
        }
        normalizeBaseUrl(cachedFallback)?.let {
            return ResolvedServerUrl(it, ServerUrlSource.CACHED_FALLBACK)
        }
        val safeDefault = normalizeBaseUrl(defaultUrl) ?: FALLBACK_BUILT_IN
        return ResolvedServerUrl(safeDefault, ServerUrlSource.BUILT_IN_DEFAULT)
    }
}
