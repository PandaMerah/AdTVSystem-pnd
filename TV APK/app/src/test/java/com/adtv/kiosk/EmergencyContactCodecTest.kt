package com.adtv.kiosk

import com.adtv.kiosk.logic.EmergencyContact
import com.adtv.kiosk.logic.EmergencyContactCodec
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EmergencyContactCodecTest {

    @Test
    fun `round trip serialization preserves all emergency contact fields`() {
        val original = EmergencyContact(
            enabled = true,
            name = "IT Operations Desk",
            phone = "+1-555-0199",
            email = "noc@adtv.example.com",
            message = "Please verify lobby switch power."
        )
        val json = EmergencyContactCodec.toJson(original)
        val decoded = EmergencyContactCodec.fromJson(json)
        assertNotNull(decoded)
        assertEquals(original, decoded)
        assertTrue(EmergencyContactCodec.hasDisplayableDetails(decoded!!))
    }

    @Test
    fun `fromJson returns null on blank or malformed json`() {
        assertNull(EmergencyContactCodec.fromJson(null))
        assertNull(EmergencyContactCodec.fromJson("   "))
        assertNull(EmergencyContactCodec.fromJson("{bad-json"))
    }

    @Test
    fun `hasDisplayableDetails handles disabled or empty contacts`() {
        assertFalse(
            EmergencyContactCodec.hasDisplayableDetails(
                EmergencyContact(enabled = false, name = "Helpdesk", phone = "123")
            )
        )
        assertFalse(
            EmergencyContactCodec.hasDisplayableDetails(
                EmergencyContact(enabled = true, name = " ", phone = "", email = "", message = "")
            )
        )
        assertTrue(
            EmergencyContactCodec.hasDisplayableDetails(
                EmergencyContact(enabled = true, message = "Contact front desk")
            )
        )
    }

    @Test
    fun `fromJson safely handles explicit null fields and numeric enabled flag`() {
        val json = """{"enabled": 1, "name": null, "phone": "555-1234", "email": null, "message": "Call support"}"""
        val decoded = EmergencyContactCodec.fromJson(json)
        assertNotNull(decoded)
        assertTrue(decoded!!.enabled)
        assertEquals("", decoded.name)
        assertEquals("555-1234", decoded.phone)
        assertEquals("", decoded.email)
        assertEquals("Call support", decoded.message)
    }
}
