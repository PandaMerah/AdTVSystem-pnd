package com.adtv.kiosk

import com.adtv.kiosk.logic.ConfigParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class ConfigParserTest {

    @Test
    fun `parseRemoteConfig parses valid docs config json and normalizes trailing slashes`() {
        val json = """
            {
              "serverUrl": "https://adtv-system-pnd.vercel.app/",
              "fallbackServerUrl": "https://backup.adtv.example.com/",
              "updatedAt": "2026-11-30T00:00:00Z"
            }
        """.trimIndent()

        val parsed = ConfigParser.parseRemoteConfig(json)
        assertNotNull(parsed)
        assertEquals("https://adtv-system-pnd.vercel.app", parsed!!.serverUrl)
        assertEquals("https://backup.adtv.example.com", parsed.fallbackServerUrl)
        assertEquals("2026-11-30T00:00:00Z", parsed.updatedAt)
    }

    @Test
    fun `parseRemoteConfig handles missing fallback and snake_case keys`() {
        val json = """
            {
              "server_url": "https://custom.vercel.app/"
            }
        """.trimIndent()

        val parsed = ConfigParser.parseRemoteConfig(json)
        assertNotNull(parsed)
        assertEquals("https://custom.vercel.app", parsed!!.serverUrl)
        assertNull(parsed.fallbackServerUrl)
        assertNull(parsed.updatedAt)
    }

    @Test
    fun `parseRemoteConfig keeps valid fallback when primary is invalid`() {
        val json = """
            {
              "serverUrl": "javascript:void(0)",
              "fallbackServerUrl": "https://adtv-system-pnd.vercel.app/"
            }
        """.trimIndent()

        val parsed = ConfigParser.parseRemoteConfig(json)
        assertNotNull(parsed)
        assertNull(parsed!!.serverUrl)
        assertEquals("https://adtv-system-pnd.vercel.app", parsed.fallbackServerUrl)
    }

    @Test
    fun `parseRemoteConfig returns null on malformed json or when both urls invalid`() {
        assertNull(ConfigParser.parseRemoteConfig(null))
        assertNull(ConfigParser.parseRemoteConfig(""))
        assertNull(ConfigParser.parseRemoteConfig("{not-json"))
        assertNull(ConfigParser.parseRemoteConfig("""{"serverUrl": null, "fallbackServerUrl": "ftp://bad"}"""))
    }
}
