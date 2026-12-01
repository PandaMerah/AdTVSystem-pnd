package com.adtv.kiosk

import android.app.Activity
import android.content.Context
import android.util.Log
import com.adtv.kiosk.logic.PlayerConfigParser
import com.adtv.kiosk.logic.PlayerSyncSnapshot
import com.adtv.kiosk.logic.ResolvedServerUrl
import com.adtv.kiosk.logic.RevisionSnapshot
import com.adtv.kiosk.logic.SseEventParser
import com.adtv.kiosk.logic.TelemetryFormatter
import com.adtv.kiosk.logic.UrlNormalizer
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

class DeviceSyncClient(
    private val context: Context,
    private val activityProvider: () -> Activity?,
    private val listener: Listener
) {
    interface Listener {
        fun onServerResolved(resolved: ResolvedServerUrl)
        fun onPlayerConfig(snapshot: PlayerSyncSnapshot, resolved: ResolvedServerUrl)
        fun onRevisionUpdate(revision: RevisionSnapshot)
        fun onServerUnreachable(immediate: Boolean, reason: String)
        fun onReloadRequested()
        fun onApkUpdateRequested()
    }

    companion object {
        private const val TAG = "AdTVSyncClient"
        private const val POLL_INTERVAL_SEC = 3L
        private const val HEARTBEAT_INTERVAL_SEC = 20L
        private const val CONFIG_REFRESH_MS = 30_000L
    }

    private val appCtx = context.applicationContext
    private val running = AtomicBoolean(false)
    private val resolvedRef = AtomicReference(KioskPrefs.resolveServerUrl(appCtx))
    private val registeredRef = AtomicBoolean(KioskPrefs.isRegistered(appCtx))
    private val lastConfigRefreshMs = AtomicReference(0L)
    private val lastRevisionRef = AtomicReference("")
    private val lastSettingsRevRef = AtomicReference(-1L)
    private val unreachableRef = AtomicBoolean(false)

    @Volatile
    private var scheduler: ScheduledExecutorService? = null

    @Volatile
    private var sseThread: Thread? = null

    @Volatile
    private var activeSseConn: HttpURLConnection? = null

    fun getResolvedServerUrl(): ResolvedServerUrl = resolvedRef.get()

    fun start() {
        if (!running.compareAndSet(false, true)) return
        val exec = Executors.newScheduledThreadPool(2)
        scheduler = exec

        exec.execute {
            val resolved = ServerConfigLoader.loadBlocking(appCtx)
            resolvedRef.set(resolved)
            lastConfigRefreshMs.set(System.currentTimeMillis())
            listener.onServerResolved(resolved)
            syncPlayerConfigOnce()
            sendHeartbeatOnce()
            startSseThread()
        }

        exec.scheduleWithFixedDelay(
            { pollTick() },
            POLL_INTERVAL_SEC,
            POLL_INTERVAL_SEC,
            TimeUnit.SECONDS
        )

        exec.scheduleWithFixedDelay(
            { sendHeartbeatOnce() },
            HEARTBEAT_INTERVAL_SEC,
            HEARTBEAT_INTERVAL_SEC,
            TimeUnit.SECONDS
        )
    }

    fun restart() {
        stop()
        lastRevisionRef.set("")
        lastSettingsRevRef.set(-1L)
        unreachableRef.set(false)
        start()
    }

    fun notifyRegistrationState(registered: Boolean) {
        val prev = registeredRef.getAndSet(registered)
        if (!registered) {
            lastRevisionRef.set("")
            lastSettingsRevRef.set(-1L)
        } else if (!prev) {
            triggerImmediateSync()
        }
    }

    fun triggerImmediateSync() {
        if (!running.get()) return
        try {
            scheduler?.execute { syncPlayerConfigOnce() }
        } catch (_: RejectedExecutionException) {
        }
    }

    fun stop() {
        running.set(false)
        try {
            activeSseConn?.disconnect()
        } catch (_: Exception) {
        }
        activeSseConn = null
        sseThread?.interrupt()
        sseThread = null
        scheduler?.shutdownNow()
        scheduler = null
    }

    private fun pollTick() {
        if (!running.get()) return
        val now = System.currentTimeMillis()
        if (now - lastConfigRefreshMs.get() >= CONFIG_REFRESH_MS && !registeredRef.get()) {
            val resolved = ServerConfigLoader.loadBlocking(appCtx)
            if (resolved != resolvedRef.get()) {
                resolvedRef.set(resolved)
                listener.onServerResolved(resolved)
            }
            lastConfigRefreshMs.set(now)
        }

        if (!registeredRef.get()) {
            syncPlayerConfigOnce()
            return
        }

        val resolved = resolvedRef.get()
        val deviceId = encodedDeviceId()
        val url = UrlNormalizer.buildApiUrl(resolved.url, "/api/player/$deviceId/revision")
        var conn: HttpURLConnection? = null
        try {
            conn = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 5_000
                readTimeout = 5_000
                useCaches = false
            }
            val code = conn.responseCode
            if (code !in 200..299) {
                if (code >= 500) {
                    handleSyncFailure("Server error HTTP $code")
                } else {
                    syncPlayerConfigOnce()
                }
                return
            }
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            val rev = PlayerConfigParser.parseRevision(body)
            if (rev == null) {
                syncPlayerConfigOnce()
                return
            }

            val revChanged = rev.revision.isNotEmpty() && rev.revision != lastRevisionRef.get()
            val settingsRevChanged = rev.settingsRevision > 0L && rev.settingsRevision != lastSettingsRevRef.get()
            val regChanged = rev.registered != null && rev.registered != registeredRef.get()
            val recovering = unreachableRef.get()

            if (revChanged || settingsRevChanged || regChanged || recovering) {
                syncPlayerConfigOnce(fallbackSettingsRev = rev.settingsRevision)
            } else {
                listener.onRevisionUpdate(rev)
            }
        } catch (e: Exception) {
            handleSyncFailure(e.message ?: "Connection failed")
        } finally {
            conn?.disconnect()
        }
    }

    private fun syncPlayerConfigOnce(fallbackSettingsRev: Long? = null) {
        if (!running.get()) return
        val resolved = resolvedRef.get()
        val deviceId = encodedDeviceId()
        val url = UrlNormalizer.buildApiUrl(resolved.url, "/api/player/$deviceId")
        var conn: HttpURLConnection? = null
        try {
            conn = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 6_000
                readTimeout = 6_000
                useCaches = false
                setRequestProperty("Accept", "application/json")
            }
            val code = conn.responseCode
            if (code !in 200..299) {
                handleSyncFailure("Server returned HTTP $code")
                return
            }
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            val snapshot = PlayerConfigParser.parsePlayerConfig(body)
            if (snapshot == null) {
                handleSyncFailure("Invalid player config response")
                return
            }
            unreachableRef.set(false)
            registeredRef.set(snapshot.registered)
            lastRevisionRef.set(snapshot.playlistRevision)
            val effectiveSettingsRev = when {
                snapshot.settingsRevision > 0L -> snapshot.settingsRevision
                fallbackSettingsRev != null && fallbackSettingsRev > 0L -> fallbackSettingsRev
                else -> snapshot.settingsRevision
            }
            lastSettingsRevRef.set(effectiveSettingsRev)
            listener.onPlayerConfig(snapshot, resolved)
        } catch (e: Exception) {
            handleSyncFailure(e.message ?: "Unable to reach server")
        } finally {
            conn?.disconnect()
        }
    }

    private fun handleSyncFailure(reason: String) {
        unreachableRef.set(true)
        val now = System.currentTimeMillis()
        if (now - lastConfigRefreshMs.get() >= CONFIG_REFRESH_MS) {
            val refreshed = ServerConfigLoader.loadBlocking(appCtx)
            if (refreshed != resolvedRef.get()) {
                resolvedRef.set(refreshed)
                listener.onServerResolved(refreshed)
            }
            lastConfigRefreshMs.set(now)
        }
        listener.onServerUnreachable(immediate = false, reason = reason)
    }

    private fun sendHeartbeatOnce() {
        if (!running.get()) return
        val resolved = resolvedRef.get()
        val deviceId = encodedDeviceId()
        val url = UrlNormalizer.buildApiUrl(resolved.url, "/api/devices/$deviceId/heartbeat")
        val telemetry = DeviceTelemetry.collect(appCtx, activityProvider())
        val payload = TelemetryFormatter.toHeartbeatPayload(
            snapshot = telemetry,
            versionCode = BuildConfig.VERSION_CODE,
            versionName = BuildConfig.VERSION_NAME,
            isDeviceOwner = ApkUpdater.isDeviceOwner(appCtx),
            currentSlide = ""
        )

        var conn: HttpURLConnection? = null
        try {
            conn = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 5_000
                readTimeout = 5_000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
            }
            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                writer.write(payload)
                writer.flush()
            }
            conn.responseCode
        } catch (e: Exception) {
            Log.d(TAG, "Heartbeat failed: ${e.message}")
        } finally {
            conn?.disconnect()
        }
    }

    private fun startSseThread() {
        if (!running.get()) return
        val thread = Thread({
            var backoffMs = 3_000L
            while (running.get() && !Thread.currentThread().isInterrupted) {
                val resolved = resolvedRef.get()
                val deviceId = encodedDeviceId()
                val sseUrl = UrlNormalizer.buildApiUrl(resolved.url, "/api/events?deviceId=$deviceId")
                var conn: HttpURLConnection? = null
                try {
                    conn = (URL(sseUrl).openConnection() as HttpURLConnection).apply {
                        requestMethod = "GET"
                        connectTimeout = 8_000
                        readTimeout = 45_000
                        useCaches = false
                        setRequestProperty("Accept", "text/event-stream")
                        setRequestProperty("Cache-Control", "no-cache")
                    }
                    activeSseConn = conn
                    if (conn.responseCode in 200..299) {
                        backoffMs = 3_000L
                        val parser = SseEventParser()
                        BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { reader ->
                            while (running.get()) {
                                val line = reader.readLine() ?: break
                                val evt = parser.feedLine(line) ?: continue
                                when (evt.event) {
                                    "registered", "config-updated" -> syncPlayerConfigOnce()
                                    "reload" -> listener.onReloadRequested()
                                    "apk-update" -> listener.onApkUpdateRequested()
                                }
                            }
                        }
                    }
                } catch (e: Exception) {
                    Log.d(TAG, "SSE stream ended: ${e.message}")
                } finally {
                    activeSseConn = null
                    conn?.disconnect()
                }
                if (!running.get()) break
                try {
                    Thread.sleep(backoffMs)
                } catch (_: InterruptedException) {
                    break
                }
                backoffMs = (backoffMs * 2).coerceAtMost(15_000L)
            }
        }, "AdTV-SSE")
        thread.isDaemon = true
        sseThread = thread
        thread.start()
    }

    private fun encodedDeviceId(): String {
        val id = KioskPrefs.getDeviceId(appCtx)
        return URLEncoder.encode(id, "UTF-8").replace("+", "%20")
    }
}
