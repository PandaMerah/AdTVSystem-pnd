package com.adtv.kiosk

import com.adtv.kiosk.logic.ServerUrlSource
import com.adtv.kiosk.logic.UrlNormalizer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class UrlNormalizerTest {

    @Test
    fun `normalizeBaseUrl strips trailing slashes and trims whitespace`() {
        assertEquals(
            "https://adtv-system-pnd.vercel.app",
            UrlNormalizer.normalizeBaseUrl("  https://adtv-system-pnd.vercel.app///  ")
        )
        assertEquals(
            "http://192.168.1.50:3001/kiosk",
            UrlNormalizer.normalizeBaseUrl("http://192.168.1.50:3001/kiosk/")
        )
    }

    @Test
    fun `normalizeBaseUrl rejects blank invalid scheme or missing host`() {
        assertNull(UrlNormalizer.normalizeBaseUrl(null))
        assertNull(UrlNormalizer.normalizeBaseUrl("   "))
        assertNull(UrlNormalizer.normalizeBaseUrl("javascript:alert(1)"))
        assertNull(UrlNormalizer.normalizeBaseUrl("ftp://files.example.com"))
        assertNull(UrlNormalizer.normalizeBaseUrl("https://"))
        assertNull(UrlNormalizer.normalizeBaseUrl("not a valid url"))
    }

    @Test
    fun `buildPlayerUrl and buildApiUrl normalize base and encode deviceId`() {
        assertEquals(
            "https://adtv-system-pnd.vercel.app/player/tv-lobby-01",
            UrlNormalizer.buildPlayerUrl("https://adtv-system-pnd.vercel.app/", "tv-lobby-01")
        )
        assertEquals(
            "https://adtv-system-pnd.vercel.app/player/tv%20lobby",
            UrlNormalizer.buildPlayerUrl("https://adtv-system-pnd.vercel.app", "tv lobby")
        )
        assertEquals(
            "https://adtv-system-pnd.vercel.app/api/player/tv-1",
            UrlNormalizer.buildApiUrl("https://adtv-system-pnd.vercel.app/", "api/player/tv-1")
        )
    }

    @Test
    fun `resolveUrl handles absolute and relative download urls`() {
        assertEquals(
            "https://cdn.example.com/adtv.apk",
            UrlNormalizer.resolveUrl("https://adtv-system-pnd.vercel.app/", "https://cdn.example.com/adtv.apk")
        )
        assertEquals(
            "https://adtv-system-pnd.vercel.app/api/apk/download/12",
            UrlNormalizer.resolveUrl("https://adtv-system-pnd.vercel.app/", "/api/apk/download/12")
        )
    }

    @Test
    fun `resolveServerUrl follows full priority fallback chain`() {
        val defaultUrl = "https://adtv-system-pnd.vercel.app/"

        val manual = UrlNormalizer.resolveServerUrl(
            manualUrl = "http://10.0.0.5:3001/",
            useManualOverride = true,
            fetchedPrimary = "https://fetched.example.com/",
            fetchedFallback = "https://fetched-fb.example.com/",
            cachedPrimary = "https://cached.example.com/",
            cachedFallback = "https://cached-fb.example.com/",
            defaultUrl = defaultUrl
        )
        assertEquals("http://10.0.0.5:3001", manual.url)
        assertEquals(ServerUrlSource.MANUAL_OVERRIDE, manual.source)

        val remotePrimary = UrlNormalizer.resolveServerUrl(
            manualUrl = "http://10.0.0.5:3001/",
            useManualOverride = false,
            fetchedPrimary = "https://fetched.example.com/",
            fetchedFallback = "https://fetched-fb.example.com/",
            cachedPrimary = "https://cached.example.com/",
            cachedFallback = "https://cached-fb.example.com/",
            defaultUrl = defaultUrl
        )
        assertEquals("https://fetched.example.com", remotePrimary.url)
        assertEquals(ServerUrlSource.REMOTE_CONFIG, remotePrimary.source)

        val remoteFallback = UrlNormalizer.resolveServerUrl(
            manualUrl = null,
            useManualOverride = false,
            fetchedPrimary = "javascript:bad",
            fetchedFallback = "https://fetched-fb.example.com/",
            cachedPrimary = "https://cached.example.com/",
            cachedFallback = "https://cached-fb.example.com/",
            defaultUrl = defaultUrl
        )
        assertEquals("https://fetched-fb.example.com", remoteFallback.url)
        assertEquals(ServerUrlSource.REMOTE_FALLBACK, remoteFallback.source)

        val cachedPrimary = UrlNormalizer.resolveServerUrl(
            manualUrl = null,
            useManualOverride = false,
            fetchedPrimary = null,
            fetchedFallback = null,
            cachedPrimary = "https://cached.example.com/",
            cachedFallback = "https://cached-fb.example.com/",
            defaultUrl = defaultUrl
        )
        assertEquals("https://cached.example.com", cachedPrimary.url)
        assertEquals(ServerUrlSource.CACHED_CONFIG, cachedPrimary.source)

        val cachedFallback = UrlNormalizer.resolveServerUrl(
            manualUrl = null,
            useManualOverride = false,
            fetchedPrimary = null,
            fetchedFallback = null,
            cachedPrimary = "",
            cachedFallback = "https://cached-fb.example.com/",
            defaultUrl = defaultUrl
        )
        assertEquals("https://cached-fb.example.com", cachedFallback.url)
        assertEquals(ServerUrlSource.CACHED_FALLBACK, cachedFallback.source)

        val builtIn = UrlNormalizer.resolveServerUrl(
            manualUrl = null,
            useManualOverride = false,
            fetchedPrimary = null,
            fetchedFallback = null,
            cachedPrimary = null,
            cachedFallback = null,
            defaultUrl = defaultUrl
        )
        assertEquals("https://adtv-system-pnd.vercel.app", builtIn.url)
        assertEquals(ServerUrlSource.BUILT_IN_DEFAULT, builtIn.source)
    }

    @Test
    fun `resolveUrl rejects non-http schemes protocol-relative and control characters`() {
        val base = "https://adtv-system-pnd.vercel.app/"
        assertNull(UrlNormalizer.resolveUrl(base, "javascript:alert(1)"))
        assertNull(UrlNormalizer.resolveUrl(base, "JAVASCRIPT:alert(1)"))
        assertNull(UrlNormalizer.resolveUrl(base, "file:///sdcard/evil.apk"))
        assertNull(UrlNormalizer.resolveUrl(base, "data:text/html,<script>alert(1)</script>"))
        assertNull(UrlNormalizer.resolveUrl(base, "data:text/plain,hello"))
        assertNull(UrlNormalizer.resolveUrl(base, "ftp://files.example.com/evil.apk"))
        assertNull(UrlNormalizer.resolveUrl(base, "//evil.example.com/evil.apk"))
        assertNull(UrlNormalizer.resolveUrl(base, "/api/apk\\evil.apk"))
        assertEquals(
            "https://adtv-system-pnd.vercel.app/api/apk/download/v2",
            UrlNormalizer.resolveUrl(base, "api/apk/download/v2")
        )
    }

    @Test
    fun `normalizeBaseUrl strips query and fragment so buildApiUrl and buildPlayerUrl emit valid paths`() {
        assertEquals(
            "https://adtv-system-pnd.vercel.app",
            UrlNormalizer.normalizeBaseUrl("https://adtv-system-pnd.vercel.app/?foo=bar#baz")
        )
        assertEquals(
            "https://adtv-system-pnd.vercel.app/kiosk",
            UrlNormalizer.normalizeBaseUrl("https://adtv-system-pnd.vercel.app/kiosk/?foo=bar#frag")
        )
        assertEquals(
            "https://adtv-system-pnd.vercel.app/api/player/tv-1",
            UrlNormalizer.buildApiUrl("https://adtv-system-pnd.vercel.app/?foo=bar", "/api/player/tv-1")
        )
        assertEquals(
            "https://adtv-system-pnd.vercel.app/player/tv-1",
            UrlNormalizer.buildPlayerUrl("https://adtv-system-pnd.vercel.app/?foo=bar#baz", "tv-1")
        )
    }
}
