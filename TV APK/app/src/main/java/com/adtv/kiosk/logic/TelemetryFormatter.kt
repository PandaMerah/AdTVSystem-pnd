package com.adtv.kiosk.logic

import org.json.JSONObject

data class TelemetrySnapshot(
    val screenId: String,
    val ramTotalMb: Long,
    val ramFreeMb: Long,
    val storageTotalMb: Long,
    val storageFreeMb: Long,
    val uptimeSec: Long,
    val softwareVersion: String,
    val resolution: String,
    val orientation: String,
    val hardwareVersion: String,
    val ipAddress: String = ""
)

object TelemetryFormatter {
    fun toJson(snapshot: TelemetrySnapshot): String {
        return JSONObject().apply {
            put("screenId", snapshot.screenId)
            put("ramTotalMb", snapshot.ramTotalMb)
            put("ramFreeMb", snapshot.ramFreeMb)
            put("storageTotalMb", snapshot.storageTotalMb)
            put("storageFreeMb", snapshot.storageFreeMb)
            put("uptimeSec", snapshot.uptimeSec)
            put("softwareVersion", snapshot.softwareVersion)
            put("resolution", snapshot.resolution)
            put("orientation", snapshot.orientation)
            put("hardwareVersion", snapshot.hardwareVersion)
            if (snapshot.ipAddress.isNotBlank()) {
                put("ipAddress", snapshot.ipAddress)
            }
        }.toString()
    }

    fun toHeartbeatPayload(
        snapshot: TelemetrySnapshot,
        versionCode: Int,
        versionName: String,
        isDeviceOwner: Boolean,
        currentSlide: String = ""
    ): String {
        return JSONObject().apply {
            put("versionCode", versionCode)
            put("versionName", versionName)
            put("isDeviceOwner", isDeviceOwner)
            put("resolution", snapshot.resolution)
            put("currentSlide", currentSlide)
            put("screenId", snapshot.screenId)
            put("ramTotalMb", snapshot.ramTotalMb)
            put("ramFreeMb", snapshot.ramFreeMb)
            put("storageTotalMb", snapshot.storageTotalMb)
            put("storageFreeMb", snapshot.storageFreeMb)
            put("uptimeSec", snapshot.uptimeSec)
            put("softwareVersion", snapshot.softwareVersion)
            put("orientation", snapshot.orientation)
            put("hardwareVersion", snapshot.hardwareVersion)
            if (snapshot.ipAddress.isNotBlank()) {
                put("ipAddress", snapshot.ipAddress)
            }
        }.toString()
    }
}
