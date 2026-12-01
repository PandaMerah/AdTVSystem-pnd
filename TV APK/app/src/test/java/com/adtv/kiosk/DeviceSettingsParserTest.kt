package com.adtv.kiosk

import com.adtv.kiosk.logic.DeviceSettingsParser
import com.adtv.kiosk.logic.ScreenOrientationMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceSettingsParserTest {

    @Test
    fun `parse supports nested snake_case device payload with numeric power_on`() {
        val json = """
            {
              "power_on": 0,
              "sound_display_settings": {
                "volume": 135,
                "muted": true,
                "brightness": -10,
                "orientation": "reverse_landscape"
              },
              "working_hours": {
                "enabled": true,
                "start": "09:00",
                "end": "18:30",
                "days": [1, 2, 3, 4, 5],
                "timezone": "Asia/Singapore"
              },
              "network_settings": {
                "mode": "static",
                "ssid": "AdTV-Lobby",
                "proxy": "http://proxy.local:8080",
                "dns": "1.1.1.1"
              }
            }
        """.trimIndent()

        val parsed = DeviceSettingsParser.parse(json)
        assertNotNull(parsed)
        assertFalse(parsed!!.powerOn)
        assertEquals(100, parsed.soundDisplay.volume)
        assertTrue(parsed.soundDisplay.muted)
        assertEquals(0, parsed.soundDisplay.brightness)
        assertEquals(ScreenOrientationMode.REVERSE_LANDSCAPE, parsed.soundDisplay.orientation)
        assertTrue(parsed.workingHours.enabled)
        assertEquals("09:00", parsed.workingHours.start)
        assertEquals("18:30", parsed.workingHours.end)
        assertEquals(setOf(1, 2, 3, 4, 5), parsed.workingHours.days)
        assertEquals("Asia/Singapore", parsed.workingHours.timezone)
        assertEquals("static", parsed.network.mode)
        assertEquals("AdTV-Lobby", parsed.network.ssid)
        assertEquals("http://proxy.local:8080", parsed.network.proxy)
        assertEquals("1.1.1.1", parsed.network.dns)
    }

    @Test
    fun `parse supports flat camelCase JS bridge payload and stringified subfields`() {
        val json = """
            {
              "powerOn": true,
              "volume": 65,
              "muted": false,
              "brightness": 80,
              "orientation": "portrait",
              "workingHours": "{\"enabled\":true,\"start\":\"07:30\",\"end\":\"20:00\",\"days\":[1,3,5]}",
              "networkSettings": "{\"mode\":\"dhcp\",\"ssid\":\"CorpWifi\"}"
            }
        """.trimIndent()

        val parsed = DeviceSettingsParser.parse(json)
        assertNotNull(parsed)
        assertTrue(parsed!!.powerOn)
        assertEquals(65, parsed.soundDisplay.volume)
        assertFalse(parsed.soundDisplay.muted)
        assertEquals(80, parsed.soundDisplay.brightness)
        assertEquals(ScreenOrientationMode.PORTRAIT, parsed.soundDisplay.orientation)
        assertTrue(parsed.workingHours.enabled)
        assertEquals(setOf(1, 3, 5), parsed.workingHours.days)
        assertEquals("dhcp", parsed.network.mode)
        assertEquals("CorpWifi", parsed.network.ssid)
    }

    @Test
    fun `parse handles all orientation modes and round-trips via toJson`() {
        assertEquals(ScreenOrientationMode.LANDSCAPE, ScreenOrientationMode.fromWire("landscape"))
        assertEquals(ScreenOrientationMode.PORTRAIT, ScreenOrientationMode.fromWire("portrait"))
        assertEquals(ScreenOrientationMode.REVERSE_LANDSCAPE, ScreenOrientationMode.fromWire("reverse-landscape"))
        assertEquals(ScreenOrientationMode.REVERSE_PORTRAIT, ScreenOrientationMode.fromWire("reverse_portrait"))
        assertEquals(ScreenOrientationMode.AUTO, ScreenOrientationMode.fromWire("auto"))

        val initial = DeviceSettingsParser.parse("""{"powerOn": true, "volume": 42, "orientation": "reverse_portrait"}""")!!
        val serialized = DeviceSettingsParser.toJson(initial)
        val roundTrip = DeviceSettingsParser.parse(serialized)!!
        assertEquals(initial.powerOn, roundTrip.powerOn)
        assertEquals(42, roundTrip.soundDisplay.volume)
        assertEquals(ScreenOrientationMode.REVERSE_PORTRAIT, roundTrip.soundDisplay.orientation)
    }

    @Test
    fun `parse returns null on invalid json`() {
        assertNull(DeviceSettingsParser.parse(null))
        assertNull(DeviceSettingsParser.parse("{bad"))
    }

    @Test
    fun `parse handles NaN Infinity and 64-bit Long overflow safely`() {
        val nonFinite = DeviceSettingsParser.parse(
            """{"volume":"NaN","brightness":"Infinity","powerOn":true}"""
        )
        assertNotNull(nonFinite)
        assertEquals(100, nonFinite!!.soundDisplay.volume)
        assertEquals(100, nonFinite.soundDisplay.brightness)

        val negInf = DeviceSettingsParser.parse(
            """{"volume":"-Infinity","brightness":"NaN"}"""
        )
        assertNotNull(negInf)
        assertEquals(100, negInf!!.soundDisplay.volume)
        assertEquals(100, negInf.soundDisplay.brightness)

        val longOverflow = DeviceSettingsParser.parse(
            """{"volume": 4294967296, "brightness": -9999999999}"""
        )
        assertNotNull(longOverflow)
        assertEquals(100, longOverflow!!.soundDisplay.volume)
        assertEquals(0, longOverflow.soundDisplay.brightness)

        val stringLongOverflow = DeviceSettingsParser.parse(
            """{"volume": "4294967296", "brightness": "-9999999999"}"""
        )
        assertNotNull(stringLongOverflow)
        assertEquals(100, stringLongOverflow!!.soundDisplay.volume)
        assertEquals(0, stringLongOverflow.soundDisplay.brightness)
    }

    @Test
    fun `parse supports WebPanel wifiSsid and proxyUrl aliases in network_settings`() {
        val json = """
            {
              "power_on": 1,
              "network_settings": {
                "mode": "static",
                "wifiSsid": "AdTV-Guest-5G",
                "proxyUrl": "http://webpanel-proxy.local:3128",
                "dns": "8.8.8.8"
              }
            }
        """.trimIndent()

        val parsed = DeviceSettingsParser.parse(json)
        assertNotNull(parsed)
        assertEquals("static", parsed!!.network.mode)
        assertEquals("AdTV-Guest-5G", parsed.network.ssid)
        assertEquals("http://webpanel-proxy.local:3128", parsed.network.proxy)
        assertEquals("8.8.8.8", parsed.network.dns)
    }
}
