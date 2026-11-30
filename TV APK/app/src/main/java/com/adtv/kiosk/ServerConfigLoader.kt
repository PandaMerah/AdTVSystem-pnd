package com.adtv.kiosk

import android.content.Context
import android.util.Log
import com.adtv.kiosk.logic.ConfigParser
import com.adtv.kiosk.logic.RemoteServerConfig
import com.adtv.kiosk.logic.ResolvedServerUrl
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

object ServerConfigLoader {
    private const val TAG = "AdTVConfigLoader"
    private val executor = Executors.newSingleThreadExecutor()

    fun loadBlocking(context: Context): ResolvedServerUrl {
        val appCtx = context.applicationContext
        val fetched = fetchRemoteConfig(BuildConfig.CONFIG_URL)
        if (fetched != null) {
            KioskPrefs.saveRemoteConfig(appCtx, fetched)
            Log.i(TAG, "Loaded remote config: primary=${fetched.serverUrl}, fallback=${fetched.fallbackServerUrl}")
        }
        return KioskPrefs.resolveServerUrl(appCtx, fetched)
    }

    fun loadAsync(context: Context, callback: (ResolvedServerUrl) -> Unit) {
        val appCtx = context.applicationContext
        executor.execute {
            val resolved = loadBlocking(appCtx)
            callback(resolved)
        }
    }

    private fun fetchRemoteConfig(configUrl: String): RemoteServerConfig? {
        val urlStr = configUrl.trim()
        if (urlStr.isEmpty()) return null
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 4_000
                readTimeout = 4_000
                useCaches = false
                setRequestProperty("Cache-Control", "no-cache")
                setRequestProperty("Accept", "application/json")
            }
            if (conn.responseCode !in 200..299) {
                Log.w(TAG, "Remote config HTTP ${conn.responseCode} from $urlStr")
                return null
            }
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            ConfigParser.parseRemoteConfig(body)
        } catch (e: Exception) {
            Log.w(TAG, "Failed to fetch remote config from $urlStr: ${e.message}")
            null
        } finally {
            conn?.disconnect()
        }
    }
}
