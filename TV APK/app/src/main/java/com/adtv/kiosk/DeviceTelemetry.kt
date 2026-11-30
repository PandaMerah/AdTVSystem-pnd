package com.adtv.kiosk

import android.app.Activity
import android.app.ActivityManager
import android.content.Context
import android.content.res.Configuration
import android.os.Build
import android.os.Environment
import android.os.StatFs
import android.os.SystemClock
import android.util.DisplayMetrics
import android.view.WindowManager
import com.adtv.kiosk.logic.TelemetryFormatter
import com.adtv.kiosk.logic.TelemetrySnapshot
import java.net.Inet4Address
import java.net.NetworkInterface

object DeviceTelemetry {
    fun collect(context: Context, activity: Activity? = null): TelemetrySnapshot {
        val appCtx = context.applicationContext
        val screenId = KioskPrefs.getDeviceId(appCtx)

        val memInfo = ActivityManager.MemoryInfo()
        val am = appCtx.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        am?.getMemoryInfo(memInfo)
        val ramTotalMb = memInfo.totalMem / (1024L * 1024L)
        val ramFreeMb = memInfo.availMem / (1024L * 1024L)

        val (storageTotalMb, storageFreeMb) = readStorageMb()
        val uptimeSec = (SystemClock.elapsedRealtime() / 1000L).coerceAtLeast(0L)
        val softwareVersion = "v${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE}) / Android ${Build.VERSION.RELEASE}"
        val resolution = readResolution(appCtx, activity)
        val orientation = if (appCtx.resources.configuration.orientation == Configuration.ORIENTATION_PORTRAIT) {
            "portrait"
        } else {
            "landscape"
        }
        val hardwareVersion = listOf(Build.MANUFACTURER, Build.MODEL)
            .filter { !it.isNullOrBlank() }
            .joinToString(" ")
            .let { base ->
                if (Build.HARDWARE.isNullOrBlank()) base else "$base (${Build.HARDWARE})"
            }
            .ifBlank { "Android TV" }

        return TelemetrySnapshot(
            screenId = screenId,
            ramTotalMb = ramTotalMb,
            ramFreeMb = ramFreeMb,
            storageTotalMb = storageTotalMb,
            storageFreeMb = storageFreeMb,
            uptimeSec = uptimeSec,
            softwareVersion = softwareVersion,
            resolution = resolution,
            orientation = orientation,
            hardwareVersion = hardwareVersion,
            ipAddress = readLocalIpAddress()
        )
    }

    fun collectJson(context: Context, activity: Activity? = null): String {
        return TelemetryFormatter.toJson(collect(context, activity))
    }

    private fun readStorageMb(): Pair<Long, Long> {
        return try {
            val stat = StatFs(Environment.getDataDirectory().absolutePath)
            val totalMb = stat.totalBytes / (1024L * 1024L)
            val freeMb = stat.availableBytes / (1024L * 1024L)
            totalMb to freeMb
        } catch (_: Exception) {
            0L to 0L
        }
    }

    private fun readResolution(context: Context, activity: Activity?): String {
        val wm = (activity?.getSystemService(Context.WINDOW_SERVICE)
            ?: context.getSystemService(Context.WINDOW_SERVICE)) as? WindowManager
        if (wm != null) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val bounds = wm.currentWindowMetrics.bounds
                if (bounds.width() > 0 && bounds.height() > 0) {
                    return "${bounds.width()}x${bounds.height()}"
                }
            } else {
                val metrics = DisplayMetrics()
                @Suppress("DEPRECATION")
                wm.defaultDisplay?.getRealMetrics(metrics)
                if (metrics.widthPixels > 0 && metrics.heightPixels > 0) {
                    return "${metrics.widthPixels}x${metrics.heightPixels}"
                }
            }
        }
        val dm = context.resources.displayMetrics
        return "${dm.widthPixels}x${dm.heightPixels}"
    }

    private fun readLocalIpAddress(): String {
        return try {
            val interfaces = NetworkInterface.getNetworkInterfaces() ?: return ""
            while (interfaces.hasMoreElements()) {
                val intf = interfaces.nextElement()
                if (!intf.isUp || intf.isLoopback) continue
                val addrs = intf.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (!addr.isLoopbackAddress && addr is Inet4Address) {
                        val host = addr.hostAddress
                        if (!host.isNullOrBlank()) return host
                    }
                }
            }
            ""
        } catch (_: Exception) {
            ""
        }
    }
}
