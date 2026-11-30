package com.adtv.kiosk

import com.adtv.kiosk.logic.PlayerConfigParser
import com.adtv.kiosk.logic.ScreenOrientationMode
import com.adtv.kiosk.logic.SseEventParser
import com.adtv.kiosk.logic.TelemetryFormatter
import com.adtv.kiosk.logic.TelemetrySnapshot
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayerConfigAndTelemetryTest {

    @Test
    fun `parsePlayerConfig parses unpaired response contract`() {
        val json = """
            {
              "registered": false,
              "registrationCode": "AD7K9P",
              "device": {
                "id": "tv-abc123",
                "name": "Unpaired Screen",
                "registered": 0,
                "registration_code": "AD7K9P",
                "power_on": 1,
                "sound_display_settings": { "volume": 85, "muted": false, "brightness": 90, "orientation": "landscape" },
                "working_hours": { "enabled": false, "start": "08:00", "end": "22:00", "days": [1,2,3,4,5,6,7], "timezone": "UTC" },
                "emergency_contact": { "enabled": true, "name": "Support", "phone": "555-9999", "email": "help@adtv.io", "message": "Call IT" }
              },
              "playlist": null,
              "emergencyContact": { "enabled": true, "name": "Support", "phone": "555-9999", "email": "help@adtv.io", "message": "Call IT" },
              "serverTime": 1732930000000
            }
        """.trimIndent()

        val snapshot = PlayerConfigParser.parsePlayerConfig(json)
        assertNotNull(snapshot)
        assertFalse(snapshot!!.registered)
        assertEquals("AD7K9P", snapshot.registrationCode)
        assertTrue(snapshot.deviceSettings.powerOn)
        assertEquals(85, snapshot.deviceSettings.soundDisplay.volume)
        assertEquals(90, snapshot.deviceSettings.soundDisplay.brightness)
        assertEquals(ScreenOrientationMode.LANDSCAPE, snapshot.deviceSettings.soundDisplay.orientation)
        assertTrue(snapshot.emergencyContact.enabled)
        assertEquals("Support", snapshot.emergencyContact.name)
        assertEquals(1732930000000L, snapshot.serverTime)
        assertEquals(0L, snapshot.settingsRevision)
    }

    @Test
    fun `parsePlayerConfig parses settingsRevision from nested device or top-level`() {
        val nestedJson = """
            {
              "registered": true,
              "device": {
                "id": "tv-seam-01",
                "registered": 1,
                "settings_revision": 4,
                "power_on": 1
              },
              "playlist": { "id": "default-playlist", "revision": "6b5fd3d6" }
            }
        """.trimIndent()
        val nested = PlayerConfigParser.parsePlayerConfig(nestedJson)
        assertNotNull(nested)
        assertEquals(4L, nested!!.settingsRevision)
        assertEquals("6b5fd3d6", nested.playlistRevision)

        val topLevelJson = """
            {
              "registered": true,
              "settingsRevision": 9,
              "device": {
                "id": "tv-seam-02",
                "settings_revision": 4
              }
            }
        """.trimIndent()
        val topLevel = PlayerConfigParser.parsePlayerConfig(topLevelJson)
        assertNotNull(topLevel)
        assertEquals(9L, topLevel!!.settingsRevision)
    }

    @Test
    fun `parseRevision parses extended revision contract`() {
        val json = """
            {
              "registered": true,
              "playlistId": "default-playlist",
              "revision": "rev-42",
              "settingsRevision": 7,
              "powerOn": false,
              "reloadAt": 1732930111000,
              "apkCheckAt": 1732930222000
            }
        """.trimIndent()

        val rev = PlayerConfigParser.parseRevision(json)
        assertNotNull(rev)
        assertEquals(true, rev!!.registered)
        assertEquals("default-playlist", rev.playlistId)
        assertEquals("rev-42", rev.revision)
        assertEquals(7L, rev.settingsRevision)
        assertEquals(false, rev.powerOn)
        assertEquals(1732930111000L, rev.reloadAt)
        assertEquals(1732930222000L, rev.apkCheckAt)
    }

    @Test
    fun `TelemetryFormatter outputs required bridge and heartbeat keys`() {
        val snap = TelemetrySnapshot(
            screenId = "tv-lobby-01",
            ramTotalMb = 2048L,
            ramFreeMb = 912L,
            storageTotalMb = 16384L,
            storageFreeMb = 10240L,
            uptimeSec = 4321L,
            softwareVersion = "v1.0.0 (1) / Android 14",
            resolution = "1920x1080",
            orientation = "landscape",
            hardwareVersion = "Google Android TV (ranchu)",
            ipAddress = "192.168.1.44"
        )

        val bridgeObj = JSONObject(TelemetryFormatter.toJson(snap))
        assertEquals("tv-lobby-01", bridgeObj.getString("screenId"))
        assertEquals(2048L, bridgeObj.getLong("ramTotalMb"))
        assertEquals(912L, bridgeObj.getLong("ramFreeMb"))
        assertEquals(16384L, bridgeObj.getLong("storageTotalMb"))
        assertEquals(10240L, bridgeObj.getLong("storageFreeMb"))
        assertEquals(4321L, bridgeObj.getLong("uptimeSec"))
        assertEquals("v1.0.0 (1) / Android 14", bridgeObj.getString("softwareVersion"))
        assertEquals("1920x1080", bridgeObj.getString("resolution"))
        assertEquals("landscape", bridgeObj.getString("orientation"))
        assertEquals("Google Android TV (ranchu)", bridgeObj.getString("hardwareVersion"))

        val hbObj = JSONObject(
            TelemetryFormatter.toHeartbeatPayload(
                snapshot = snap,
                versionCode = 1,
                versionName = "1.0.0",
                isDeviceOwner = true,
                currentSlide = "Welcome Slide"
            )
        )
        assertEquals(1, hbObj.getInt("versionCode"))
        assertEquals("1.0.0", hbObj.getString("versionName"))
        assertTrue(hbObj.getBoolean("isDeviceOwner"))
        assertEquals("1920x1080", hbObj.getString("resolution"))
        assertEquals("Welcome Slide", hbObj.getString("currentSlide"))
        assertEquals("192.168.1.44", hbObj.getString("ipAddress"))
    }

    @Test
    fun `SseEventParser parses named events multi-line data and ping comments`() {
        val parser = SseEventParser()
        assertNull(parser.feedLine(": ping"))
        assertNull(parser.feedLine("event: registered"))
        assertNull(parser.feedLine("id: evt-1"))
        assertNull(parser.feedLine("""data: {"deviceId":"tv-1"}"""))
        val evt = parser.feedLine("")
        assertNotNull(evt)
        assertEquals("registered", evt!!.event)
        assertEquals("evt-1", evt.id)
        assertEquals("""{"deviceId":"tv-1"}""", evt.data)

        assertNull(parser.feedLine("event: config-updated"))
        assertNull(parser.feedLine("data: line1"))
        assertNull(parser.feedLine("data: line2"))
        val evt2 = parser.feedLine("")
        assertNotNull(evt2)
        assertEquals("config-updated", evt2!!.event)
        assertEquals("line1\nline2", evt2.data)
    }
}
