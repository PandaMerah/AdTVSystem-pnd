package com.adtv.kiosk.logic

enum class ScreenMode {
    CONNECTING,
    UNPAIRED,
    PLAYING,
    OFFLINE_EMERGENCY,
    POWER_STANDBY
}

data class KioskUiState(
    val mode: ScreenMode = ScreenMode.CONNECTING,
    val registered: Boolean = false,
    val registrationCode: String = "",
    val serverReachable: Boolean = false,
    val hasConnectedOnce: Boolean = false,
    val consecutiveFailures: Int = 0,
    val settings: DeviceSettings = DeviceSettings(),
    val withinWorkingHours: Boolean = true,
    val emergencyContact: EmergencyContact = EmergencyContact(),
    val statusMessage: String = "Connecting to server..."
)

object PairingStateMachine {
    const val DEFAULT_FAILURE_THRESHOLD = 2

    fun onPlayerConfigReceived(
        state: KioskUiState,
        snapshot: PlayerSyncSnapshot,
        nowEpochMs: Long = System.currentTimeMillis()
    ): KioskUiState {
        val withinHours = WorkingHoursEvaluator.isWithinWorkingHours(
            snapshot.deviceSettings.workingHours,
            nowEpochMs
        )
        val nextCode = snapshot.registrationCode.trim().uppercase().ifEmpty { state.registrationCode }
        val next = state.copy(
            registered = snapshot.registered,
            registrationCode = nextCode,
            serverReachable = true,
            hasConnectedOnce = true,
            consecutiveFailures = 0,
            settings = snapshot.deviceSettings,
            withinWorkingHours = withinHours,
            emergencyContact = snapshot.emergencyContact
        )
        val nextMode = resolveActiveMode(
            registered = next.registered,
            serverReachable = true,
            hasConnectedOnce = true,
            powerOn = next.settings.powerOn,
            withinWorkingHours = withinHours,
            currentMode = next.mode
        )
        val status = when (nextMode) {
            ScreenMode.POWER_STANDBY -> if (!next.settings.powerOn) "Screen powered off" else "Outside working hours"
            ScreenMode.UNPAIRED -> "Application working — awaiting admin pairing"
            ScreenMode.PLAYING -> "Connected and playing"
            ScreenMode.OFFLINE_EMERGENCY -> "Offline — showing cached emergency info"
            ScreenMode.CONNECTING -> "Connecting to server..."
        }
        return next.copy(mode = nextMode, statusMessage = status)
    }

    fun onServerUnreachable(
        state: KioskUiState,
        immediate: Boolean = false,
        failureThreshold: Int = DEFAULT_FAILURE_THRESHOLD,
        nowEpochMs: Long = System.currentTimeMillis(),
        reason: String = "Unable to reach admin panel"
    ): KioskUiState {
        val threshold = failureThreshold.coerceAtLeast(1)
        val failures = state.consecutiveFailures + 1
        val withinHours = WorkingHoursEvaluator.isWithinWorkingHours(
            state.settings.workingHours,
            nowEpochMs
        )
        val markUnreachable = immediate || failures >= threshold
        val reachable = if (markUnreachable) false else state.serverReachable
        val nextMode = when {
            !state.settings.powerOn || !withinHours -> ScreenMode.POWER_STANDBY
            markUnreachable || state.mode == ScreenMode.OFFLINE_EMERGENCY -> ScreenMode.OFFLINE_EMERGENCY
            !state.hasConnectedOnce -> ScreenMode.CONNECTING
            !reachable -> ScreenMode.OFFLINE_EMERGENCY
            !state.registered -> ScreenMode.UNPAIRED
            else -> ScreenMode.PLAYING
        }
        return state.copy(
            mode = nextMode,
            serverReachable = reachable,
            consecutiveFailures = failures,
            withinWorkingHours = withinHours,
            statusMessage = if (nextMode == ScreenMode.OFFLINE_EMERGENCY) reason else state.statusMessage
        )
    }

    fun onRegistrationBridgeUpdate(
        state: KioskUiState,
        registered: Boolean,
        registrationCode: String,
        nowEpochMs: Long = System.currentTimeMillis()
    ): KioskUiState {
        val withinHours = WorkingHoursEvaluator.isWithinWorkingHours(
            state.settings.workingHours,
            nowEpochMs
        )
        val cleanCode = registrationCode.trim().uppercase().ifEmpty { state.registrationCode }
        val nextMode = resolveActiveMode(
            registered = registered,
            serverReachable = true,
            hasConnectedOnce = true,
            powerOn = state.settings.powerOn,
            withinWorkingHours = withinHours,
            currentMode = state.mode
        )
        return state.copy(
            mode = nextMode,
            registered = registered,
            registrationCode = cleanCode,
            serverReachable = true,
            hasConnectedOnce = true,
            consecutiveFailures = 0,
            withinWorkingHours = withinHours,
            statusMessage = when (nextMode) {
                ScreenMode.PLAYING -> "Connected and playing"
                ScreenMode.UNPAIRED -> "Application working — awaiting admin pairing"
                ScreenMode.POWER_STANDBY -> "Standby"
                else -> state.statusMessage
            }
        )
    }

    fun onSettingsUpdated(
        state: KioskUiState,
        settings: DeviceSettings,
        nowEpochMs: Long = System.currentTimeMillis()
    ): KioskUiState {
        val withinHours = WorkingHoursEvaluator.isWithinWorkingHours(
            settings.workingHours,
            nowEpochMs
        )
        val nextMode = resolveActiveMode(
            registered = state.registered,
            serverReachable = state.serverReachable,
            hasConnectedOnce = state.hasConnectedOnce,
            powerOn = settings.powerOn,
            withinWorkingHours = withinHours,
            currentMode = state.mode
        )
        return state.copy(
            mode = nextMode,
            settings = settings,
            withinWorkingHours = withinHours
        )
    }

    fun onScheduleTick(
        state: KioskUiState,
        nowEpochMs: Long = System.currentTimeMillis()
    ): KioskUiState {
        val withinHours = WorkingHoursEvaluator.isWithinWorkingHours(
            state.settings.workingHours,
            nowEpochMs
        )
        val nextMode = resolveActiveMode(
            registered = state.registered,
            serverReachable = state.serverReachable,
            hasConnectedOnce = state.hasConnectedOnce,
            powerOn = state.settings.powerOn,
            withinWorkingHours = withinHours,
            currentMode = state.mode
        )
        return state.copy(
            mode = nextMode,
            withinWorkingHours = withinHours
        )
    }

    fun formatCodeForDisplay(code: String): String {
        val clean = code.trim().uppercase().replace(Regex("[^A-Z0-9]"), "")
        if (clean.isEmpty()) return "------"
        return if (clean.length >= 6) {
            clean.chunked(3).joinToString(" ")
        } else {
            clean
        }
    }

    private fun resolveActiveMode(
        registered: Boolean,
        serverReachable: Boolean,
        hasConnectedOnce: Boolean,
        powerOn: Boolean,
        withinWorkingHours: Boolean,
        currentMode: ScreenMode
    ): ScreenMode {
        if (!powerOn || !withinWorkingHours) {
            return ScreenMode.POWER_STANDBY
        }
        if (!serverReachable) {
            return if (hasConnectedOnce || currentMode == ScreenMode.OFFLINE_EMERGENCY) {
                ScreenMode.OFFLINE_EMERGENCY
            } else {
                ScreenMode.CONNECTING
            }
        }
        return if (registered) ScreenMode.PLAYING else ScreenMode.UNPAIRED
    }
}
