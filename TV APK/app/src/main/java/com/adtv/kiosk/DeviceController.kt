package com.adtv.kiosk

import android.app.Activity
import android.content.Context
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.util.Log
import android.view.View
import android.view.WindowManager
import android.webkit.WebView
import com.adtv.kiosk.logic.DeviceSettings
import com.adtv.kiosk.logic.ScreenOrientationMode
import com.adtv.kiosk.logic.WorkingHoursEvaluator
import kotlin.math.roundToInt

class DeviceController(
    private val activity: Activity,
    private val blackoutView: View
) {
    companion object {
        private const val TAG = "AdTVController"
    }

    init {
        blackoutView.setBackgroundColor(Color.BLACK)
        blackoutView.isClickable = true
        blackoutView.isFocusable = false
        blackoutView.visibility = View.GONE
    }

    fun apply(
        settings: DeviceSettings,
        webView: WebView?,
        nowEpochMs: Long = System.currentTimeMillis(),
        allowWebPlayback: Boolean = true
    ): Boolean {
        KioskPrefs.saveDeviceSettings(activity, settings)
        val withinWorkingHours = WorkingHoursEvaluator.isWithinWorkingHours(settings.workingHours, nowEpochMs)
        val displayActive = settings.powerOn && withinWorkingHours

        applyOrientation(settings.soundDisplay.orientation)

        if (!displayActive) {
            blackoutView.visibility = View.VISIBLE
            activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            setWindowBrightness(0.0f)
            applyAudio(volumePercent = 0, muted = true)
            webView?.onPause()
        } else {
            blackoutView.visibility = View.GONE
            activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            val brightness = (settings.soundDisplay.brightness.coerceIn(1, 100)) / 100.0f
            setWindowBrightness(brightness)
            applyAudio(
                volumePercent = settings.soundDisplay.volume,
                muted = settings.soundDisplay.muted
            )
            if (allowWebPlayback) {
                webView?.onResume()
            } else {
                webView?.onPause()
            }
        }
        return displayActive
    }

    private fun setWindowBrightness(brightness: Float) {
        try {
            val lp = activity.window.attributes
            if (lp.screenBrightness != brightness) {
                lp.screenBrightness = brightness
                activity.window.attributes = lp
            }
        } catch (e: Exception) {
            Log.w(TAG, "Unable to set window brightness: ${e.message}")
        }
    }

    private fun applyOrientation(mode: ScreenOrientationMode) {
        val target = when (mode) {
            ScreenOrientationMode.LANDSCAPE -> ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
            ScreenOrientationMode.PORTRAIT -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            ScreenOrientationMode.REVERSE_LANDSCAPE -> ActivityInfo.SCREEN_ORIENTATION_REVERSE_LANDSCAPE
            ScreenOrientationMode.REVERSE_PORTRAIT -> ActivityInfo.SCREEN_ORIENTATION_REVERSE_PORTRAIT
            ScreenOrientationMode.AUTO -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
        if (activity.requestedOrientation != target) {
            activity.requestedOrientation = target
        }
    }

    private fun applyAudio(volumePercent: Int, muted: Boolean) {
        try {
            val audio = activity.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            val maxVol = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
            val targetVol = ((volumePercent.coerceIn(0, 100) / 100.0f) * maxVol).roundToInt().coerceIn(0, maxVol)
            audio.setStreamVolume(AudioManager.STREAM_MUSIC, targetVol, 0)
            val direction = if (muted || volumePercent <= 0) {
                AudioManager.ADJUST_MUTE
            } else {
                AudioManager.ADJUST_UNMUTE
            }
            audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, direction, 0)
        } catch (e: SecurityException) {
            Log.w(TAG, "Audio adjustment blocked by device policy: ${e.message}")
        } catch (e: Exception) {
            Log.w(TAG, "Unable to apply audio settings: ${e.message}")
        }
    }

    fun getNetworkSummary(context: Context): String {
        return try {
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                ?: return "Network: Unknown"
            val network = cm.activeNetwork ?: return "Network: Disconnected"
            val caps = cm.getNetworkCapabilities(network) ?: return "Network: Disconnected"
            val transport = when {
                caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "Ethernet"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "Wi-Fi"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "Cellular"
                else -> "Connected"
            }
            val validated = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
            val cfgMode = KioskPrefs.getDeviceSettings(context).network.mode
            if (validated) "Network: $transport (Online, mode=$cfgMode)"
            else "Network: $transport (Limited, mode=$cfgMode)"
        } catch (_: Exception) {
            "Network: Unavailable"
        }
    }
}
