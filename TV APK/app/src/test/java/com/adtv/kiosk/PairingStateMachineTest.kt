package com.adtv.kiosk

import com.adtv.kiosk.logic.DeviceSettings
import com.adtv.kiosk.logic.EmergencyContact
import com.adtv.kiosk.logic.KioskUiState
import com.adtv.kiosk.logic.PairingStateMachine
import com.adtv.kiosk.logic.PlayerSyncSnapshot
import com.adtv.kiosk.logic.ScreenMode
import com.adtv.kiosk.logic.WorkingHoursConfig
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Calendar
import java.util.TimeZone

class PairingStateMachineTest {

    private fun utcMillis(hour: Int, minute: Int): Long {
        return Calendar.getInstance(TimeZone.getTimeZone("UTC")).apply {
            set(2026, Calendar.NOVEMBER, 30, hour, minute, 0) // Monday ISO 1
            set(Calendar.MILLISECOND, 0)
        }.timeInMillis
    }

    private fun snapshot(
        registered: Boolean,
        code: String = "AD7K9P",
        powerOn: Boolean = true,
        workingHours: WorkingHoursConfig = WorkingHoursConfig(),
        contact: EmergencyContact = EmergencyContact(enabled = true, name = "Ops", phone = "555-0100")
    ): PlayerSyncSnapshot {
        return PlayerSyncSnapshot(
            registered = registered,
            registrationCode = code,
            deviceSettings = DeviceSettings(powerOn = powerOn, workingHours = workingHours),
            emergencyContact = contact,
            playlistRevision = "rev-1",
            reloadAt = 0L,
            apkCheckAt = 0L,
            serverTime = 1732930000000L,
            rawJson = "{}"
        )
    }

    @Test
    fun `transitions cleanly from CONNECTING to UNPAIRED to PLAYING to OFFLINE_EMERGENCY and recovers`() {
        val initial = KioskUiState()
        assertEquals(ScreenMode.CONNECTING, initial.mode)

        val unpaired = PairingStateMachine.onPlayerConfigReceived(initial, snapshot(registered = false))
        assertEquals(ScreenMode.UNPAIRED, unpaired.mode)
        assertEquals("AD7K9P", unpaired.registrationCode)
        assertFalse(unpaired.registered)

        val playing = PairingStateMachine.onPlayerConfigReceived(unpaired, snapshot(registered = true))
        assertEquals(ScreenMode.PLAYING, playing.mode)
        assertTrue(playing.registered)

        // Single transient failure below threshold stays PLAYING
        val transient = PairingStateMachine.onServerUnreachable(playing, immediate = false, failureThreshold = 2)
        assertEquals(ScreenMode.PLAYING, transient.mode)
        assertEquals(1, transient.consecutiveFailures)

        // Second consecutive failure enters OFFLINE_EMERGENCY preserving cached emergency contact
        val offline = PairingStateMachine.onServerUnreachable(transient, immediate = false, failureThreshold = 2)
        assertEquals(ScreenMode.OFFLINE_EMERGENCY, offline.mode)
        assertEquals("Ops", offline.emergencyContact.name)

        // Immediate WebView main-frame error triggers OFFLINE_EMERGENCY on first failure
        val immediateOffline = PairingStateMachine.onServerUnreachable(playing, immediate = true)
        assertEquals(ScreenMode.OFFLINE_EMERGENCY, immediateOffline.mode)

        // Recovery returns to PLAYING
        val recovered = PairingStateMachine.onPlayerConfigReceived(offline, snapshot(registered = true))
        assertEquals(ScreenMode.PLAYING, recovered.mode)
        assertEquals(0, recovered.consecutiveFailures)
    }

    @Test
    fun `POWER_STANDBY takes precedence over PLAYING UNPAIRED and OFFLINE_EMERGENCY`() {
        val wh = WorkingHoursConfig(enabled = true, start = "08:00", end = "22:00", days = setOf(1), timezone = "UTC")

        // Power off while registered
        val poweredOff = PairingStateMachine.onPlayerConfigReceived(
            KioskUiState(),
            snapshot(registered = true, powerOn = false),
            nowEpochMs = utcMillis(12, 0)
        )
        assertEquals(ScreenMode.POWER_STANDBY, poweredOff.mode)

        // Outside working hours while unpaired
        val afterHours = PairingStateMachine.onPlayerConfigReceived(
            KioskUiState(),
            snapshot(registered = false, powerOn = true, workingHours = wh),
            nowEpochMs = utcMillis(23, 0)
        )
        assertEquals(ScreenMode.POWER_STANDBY, afterHours.mode)

        // Schedule tick at 08:00 wakes up into UNPAIRED
        val wokeUp = PairingStateMachine.onScheduleTick(afterHours, nowEpochMs = utcMillis(8, 0))
        assertEquals(ScreenMode.UNPAIRED, wokeUp.mode)
    }

    @Test
    fun `onRegistrationBridgeUpdate and formatCodeForDisplay behave as expected`() {
        val state = PairingStateMachine.onRegistrationBridgeUpdate(KioskUiState(), registered = true, registrationCode = "ab12cd")
        assertEquals(ScreenMode.PLAYING, state.mode)
        assertEquals("AB12CD", state.registrationCode)

        assertEquals("AD7 K9P", PairingStateMachine.formatCodeForDisplay(" ad7-k9p "))
        assertEquals("------", PairingStateMachine.formatCodeForDisplay("   "))
    }

    @Test
    fun `boot CONNECTING honors failureThreshold before entering OFFLINE_EMERGENCY`() {
        var state = KioskUiState()
        assertEquals(ScreenMode.CONNECTING, state.mode)

        for (attempt in 1..4) {
            state = PairingStateMachine.onServerUnreachable(
                state = state,
                immediate = false,
                failureThreshold = 5,
                reason = "Transient boot error #$attempt"
            )
            assertEquals(ScreenMode.CONNECTING, state.mode)
            assertEquals(attempt, state.consecutiveFailures)
            assertFalse(state.serverReachable)
        }

        state = PairingStateMachine.onServerUnreachable(
            state = state,
            immediate = false,
            failureThreshold = 5,
            reason = "Boot threshold reached"
        )
        assertEquals(ScreenMode.OFFLINE_EMERGENCY, state.mode)
        assertEquals(5, state.consecutiveFailures)
        assertFalse(state.serverReachable)

        val immediateOffline = PairingStateMachine.onServerUnreachable(
            state = KioskUiState(),
            immediate = true,
            failureThreshold = 5,
            reason = "Immediate failure"
        )
        assertEquals(ScreenMode.OFFLINE_EMERGENCY, immediateOffline.mode)
        assertEquals(1, immediateOffline.consecutiveFailures)
    }
}
