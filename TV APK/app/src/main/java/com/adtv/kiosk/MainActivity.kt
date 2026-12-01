package com.adtv.kiosk

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import com.adtv.kiosk.logic.DeviceSettingsParser
import com.adtv.kiosk.logic.KioskUiState
import com.adtv.kiosk.logic.PairingStateMachine
import com.adtv.kiosk.logic.PlayerSyncSnapshot
import com.adtv.kiosk.logic.ResolvedServerUrl
import com.adtv.kiosk.logic.RevisionSnapshot
import com.adtv.kiosk.logic.ScreenMode
import com.adtv.kiosk.logic.UrlNormalizer

class MainActivity : AppCompatActivity() {

    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private lateinit var unpairedOverlayView: UnpairedOverlayView
    private lateinit var offlineEmergencyView: OfflineEmergencyView
    private lateinit var powerBlackoutView: View
    private lateinit var deviceController: DeviceController
    private lateinit var syncClient: DeviceSyncClient

    private val handler = Handler(Looper.getMainLooper())
    private var tapCount = 0
    private var lastTapMs = 0L

    private var uiState = KioskUiState()
    private var resolvedServerUrl: ResolvedServerUrl = ResolvedServerUrl(
        UrlNormalizer.normalizeBaseUrl(BuildConfig.DEFAULT_SERVER_URL) ?: "https://adtv-system-pnd.vercel.app",
        com.adtv.kiosk.logic.ServerUrlSource.BUILT_IN_DEFAULT
    )
    companion object {
        private const val WEBVIEW_RETRY_COOLDOWN_MS = 30_000L
    }

    private var loadedPlayerUrl: String? = null
    private var lastRenderedMode: ScreenMode? = null
    private var lastReloadAt = 0L
    private var lastApkCheckAt = 0L
    private var lastSnapshotPlaylistRev = ""
    private var lastSnapshotSettingsRev = -1L
    private var webViewErrorActive = false
    private var webViewErrorTimestampMs = 0L
    private var webViewErrorPlaylistRev = ""
    private var webViewErrorSettingsRev = -1L
    private var webViewErrorServerUrl = ""
    private var apiSyncFailedSinceWebViewError = false

    private fun isUiDestroyed(): Boolean = isDestroyed || isFinishing

    private val otaRunnable = object : Runnable {
        override fun run() {
            if (isUiDestroyed()) return
            ApkUpdater.checkAndInstallAsync(this@MainActivity)
            handler.postDelayed(this, 15 * 60 * 1000L)
        }
    }

    private val scheduleTickRunnable = object : Runnable {
        override fun run() {
            if (isUiDestroyed()) return
            uiState = PairingStateMachine.onScheduleTick(uiState, System.currentTimeMillis())
            renderUiState()
            handler.postDelayed(this, 30_000L)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        resolvedServerUrl = KioskPrefs.resolveServerUrl(this)
        uiState = KioskUiState(
            mode = ScreenMode.CONNECTING,
            registered = KioskPrefs.isRegistered(this),
            registrationCode = KioskPrefs.getRegistrationCode(this),
            settings = KioskPrefs.getDeviceSettings(this),
            emergencyContact = KioskPrefs.getEmergencyContact(this)
        )

        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
        }

        webView = WebView(this).apply {
            setBackgroundColor(Color.BLACK)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            settings.useWideViewPort = true
            settings.loadWithOverviewMode = true
            overScrollMode = View.OVER_SCROLL_NEVER
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false

            addJavascriptInterface(KioskJsBridge(), "AndroidKiosk")

            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun onReceivedError(
                    view: WebView,
                    request: WebResourceRequest,
                    error: WebResourceError
                ) {
                    if (request.isForMainFrame && request.url?.toString() != "about:blank") {
                        val desc = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                            error.description?.toString().orEmpty()
                        } else {
                            "Connection error"
                        }
                        handler.post {
                            if (isUiDestroyed()) return@post
                            handleWebViewUnreachable(desc.ifBlank { "Page load failed" })
                        }
                    }
                }

                override fun onReceivedHttpError(
                    view: WebView,
                    request: WebResourceRequest,
                    errorResponse: WebResourceResponse
                ) {
                    if (request.isForMainFrame &&
                        request.url?.toString() != "about:blank" &&
                        errorResponse.statusCode >= 500
                    ) {
                        handler.post {
                            if (isUiDestroyed()) return@post
                            handleWebViewUnreachable("HTTP ${errorResponse.statusCode}")
                        }
                    }
                }
            }
        }

        unpairedOverlayView = UnpairedOverlayView(this)
        offlineEmergencyView = OfflineEmergencyView(this)
        powerBlackoutView = View(this)
        deviceController = DeviceController(this, powerBlackoutView)

        val matchParent = FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT,
            Gravity.CENTER
        )
        rootContainer.addView(webView, matchParent)
        rootContainer.addView(unpairedOverlayView, matchParent)
        rootContainer.addView(offlineEmergencyView, matchParent)
        rootContainer.addView(powerBlackoutView, matchParent)

        setContentView(rootContainer)
        applyImmersiveMode()
        enableKioskLockTaskIfDeviceOwner()
        renderUiState()

        syncClient = DeviceSyncClient(
            context = this,
            activityProvider = { this },
            listener = object : DeviceSyncClient.Listener {
                override fun onServerResolved(resolved: ResolvedServerUrl) {
                    handler.post {
                        if (isUiDestroyed()) return@post
                        resolvedServerUrl = resolved
                        renderUiState()
                    }
                }

                override fun onPlayerConfig(snapshot: PlayerSyncSnapshot, resolved: ResolvedServerUrl) {
                    handler.post {
                        if (isUiDestroyed()) return@post
                        resolvedServerUrl = resolved
                        handlePlayerSnapshot(snapshot)
                    }
                }

                override fun onRevisionUpdate(revision: RevisionSnapshot) {
                    handler.post {
                        if (isUiDestroyed()) return@post
                        handleRevisionUpdate(revision)
                    }
                }

                override fun onServerUnreachable(immediate: Boolean, reason: String) {
                    handler.post {
                        if (isUiDestroyed()) return@post
                        if (webViewErrorActive) {
                            apiSyncFailedSinceWebViewError = true
                        }
                        uiState = PairingStateMachine.onServerUnreachable(
                            state = uiState,
                            immediate = immediate,
                            nowEpochMs = System.currentTimeMillis(),
                            reason = reason
                        )
                        renderUiState()
                    }
                }

                override fun onReloadRequested() {
                    handler.post {
                        if (isUiDestroyed()) return@post
                        webViewErrorActive = false
                        apiSyncFailedSinceWebViewError = false
                        if (uiState.mode == ScreenMode.PLAYING) {
                            webView.reload()
                        } else {
                            loadedPlayerUrl = null
                            syncClient.triggerImmediateSync()
                        }
                    }
                }

                override fun onApkUpdateRequested() {
                    handler.post {
                        if (isUiDestroyed()) return@post
                        ApkUpdater.checkAndInstallAsync(this@MainActivity)
                    }
                }
            }
        )
        syncClient.start()

        handler.postDelayed(otaRunnable, 15_000L)
        handler.postDelayed(scheduleTickRunnable, 30_000L)
    }

    override fun onResume() {
        super.onResume()
        applyImmersiveMode()
        deviceController.apply(
            settings = uiState.settings,
            webView = webView,
            allowWebPlayback = (uiState.mode == ScreenMode.PLAYING)
        )
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        syncClient.stop()
        webView.destroy()
        super.onDestroy()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        // Block back button exit in Kiosk mode
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_MENU || keyCode == KeyEvent.KEYCODE_INFO) {
            showSettingsDialog()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (ev.action == MotionEvent.ACTION_DOWN && ev.x < 180f && ev.y < 180f) {
            val now = System.currentTimeMillis()
            tapCount = if (now - lastTapMs < 800L) tapCount + 1 else 1
            lastTapMs = now
            if (tapCount >= 5) {
                tapCount = 0
                showSettingsDialog()
                return true
            }
        }
        return super.dispatchTouchEvent(ev)
    }

    private fun handlePlayerSnapshot(snapshot: PlayerSyncSnapshot) {
        val now = System.currentTimeMillis()
        val wasOffline = uiState.mode == ScreenMode.OFFLINE_EMERGENCY
        KioskPrefs.setRegistered(this, snapshot.registered)
        if (snapshot.registrationCode.isNotBlank()) {
            KioskPrefs.setRegistrationCode(this, snapshot.registrationCode)
        }
        KioskPrefs.saveEmergencyContact(this, snapshot.emergencyContact)
        KioskPrefs.saveDeviceSettings(this, snapshot.deviceSettings)

        var reloadRequested = false
        if (snapshot.reloadAt > 0L && lastReloadAt > 0L && snapshot.reloadAt > lastReloadAt) {
            lastReloadAt = snapshot.reloadAt
            loadedPlayerUrl = null
            reloadRequested = true
        } else if (snapshot.reloadAt > 0L && lastReloadAt == 0L) {
            lastReloadAt = snapshot.reloadAt
        }

        if (snapshot.apkCheckAt > 0L && lastApkCheckAt > 0L && snapshot.apkCheckAt > lastApkCheckAt) {
            lastApkCheckAt = snapshot.apkCheckAt
            ApkUpdater.checkAndInstallAsync(this)
        } else if (snapshot.apkCheckAt > 0L && lastApkCheckAt == 0L) {
            lastApkCheckAt = snapshot.apkCheckAt
        }

        if (webViewErrorActive) {
            val configChanged = snapshot.playlistRevision != webViewErrorPlaylistRev ||
                snapshot.settingsRevision != webViewErrorSettingsRev ||
                resolvedServerUrl.url != webViewErrorServerUrl
            val cooldownElapsed = now - webViewErrorTimestampMs >= WEBVIEW_RETRY_COOLDOWN_MS
            if (reloadRequested || !snapshot.registered || apiSyncFailedSinceWebViewError || configChanged || cooldownElapsed) {
                webViewErrorActive = false
                apiSyncFailedSinceWebViewError = false
            }
        }

        lastSnapshotPlaylistRev = snapshot.playlistRevision
        lastSnapshotSettingsRev = snapshot.settingsRevision

        val nextState = PairingStateMachine.onPlayerConfigReceived(
            state = uiState,
            snapshot = snapshot,
            nowEpochMs = now
        )
        uiState = if (webViewErrorActive && nextState.mode == ScreenMode.PLAYING) {
            nextState.copy(
                mode = ScreenMode.OFFLINE_EMERGENCY,
                serverReachable = false,
                statusMessage = uiState.statusMessage
            )
        } else {
            nextState
        }
        if (wasOffline && uiState.mode == ScreenMode.PLAYING) {
            loadedPlayerUrl = null
        }
        renderUiState()
    }

    private fun handleRevisionUpdate(rev: RevisionSnapshot) {
        val now = System.currentTimeMillis()
        var shouldTriggerRecovery = false
        if (rev.reloadAt > 0L && lastReloadAt > 0L && rev.reloadAt > lastReloadAt) {
            lastReloadAt = rev.reloadAt
            if (webViewErrorActive || uiState.mode == ScreenMode.OFFLINE_EMERGENCY) {
                webViewErrorActive = false
                apiSyncFailedSinceWebViewError = false
                loadedPlayerUrl = null
                shouldTriggerRecovery = true
            } else if (uiState.mode == ScreenMode.PLAYING) {
                webView.reload()
            }
        } else if (rev.reloadAt > 0L && lastReloadAt == 0L) {
            lastReloadAt = rev.reloadAt
        }

        if (webViewErrorActive &&
            uiState.mode == ScreenMode.OFFLINE_EMERGENCY &&
            now - webViewErrorTimestampMs >= WEBVIEW_RETRY_COOLDOWN_MS
        ) {
            webViewErrorActive = false
            apiSyncFailedSinceWebViewError = false
            loadedPlayerUrl = null
            shouldTriggerRecovery = true
        }

        if (shouldTriggerRecovery) {
            syncClient.triggerImmediateSync()
        }

        if (rev.apkCheckAt > 0L && lastApkCheckAt > 0L && rev.apkCheckAt > lastApkCheckAt) {
            lastApkCheckAt = rev.apkCheckAt
            ApkUpdater.checkAndInstallAsync(this)
        } else if (rev.apkCheckAt > 0L && lastApkCheckAt == 0L) {
            lastApkCheckAt = rev.apkCheckAt
        }

        if (rev.powerOn != null && rev.powerOn != uiState.settings.powerOn) {
            val updated = uiState.settings.copy(powerOn = rev.powerOn)
            uiState = PairingStateMachine.onSettingsUpdated(uiState, updated, now)
            renderUiState()
        }
    }

    private fun handleWebViewUnreachable(reason: String) {
        if (uiState.mode != ScreenMode.PLAYING) return
        val now = System.currentTimeMillis()
        webViewErrorActive = true
        webViewErrorTimestampMs = now
        webViewErrorPlaylistRev = lastSnapshotPlaylistRev
        webViewErrorSettingsRev = lastSnapshotSettingsRev
        webViewErrorServerUrl = resolvedServerUrl.url
        apiSyncFailedSinceWebViewError = false
        uiState = PairingStateMachine.onServerUnreachable(
            state = uiState,
            immediate = true,
            nowEpochMs = now,
            reason = reason
        )
        loadedPlayerUrl = null
        renderUiState()
    }

    private fun renderUiState() {
        val deviceId = KioskPrefs.getDeviceId(this)
        val allowWebPlayback = uiState.mode == ScreenMode.PLAYING
        deviceController.apply(
            settings = uiState.settings,
            webView = webView,
            nowEpochMs = System.currentTimeMillis(),
            allowWebPlayback = allowWebPlayback
        )

        if (uiState.mode == ScreenMode.UNPAIRED && (lastRenderedMode == ScreenMode.PLAYING || loadedPlayerUrl != null)) {
            loadedPlayerUrl = null
            webView.loadUrl("about:blank")
        }

        when (uiState.mode) {
            ScreenMode.POWER_STANDBY -> {
                webView.visibility = View.INVISIBLE
                unpairedOverlayView.visibility = View.GONE
                offlineEmergencyView.visibility = View.GONE
            }
            ScreenMode.OFFLINE_EMERGENCY -> {
                webView.visibility = View.INVISIBLE
                unpairedOverlayView.visibility = View.GONE
                offlineEmergencyView.visibility = View.VISIBLE
                offlineEmergencyView.render(
                    contact = uiState.emergencyContact,
                    deviceId = deviceId,
                    resolvedServer = resolvedServerUrl,
                    networkSummary = deviceController.getNetworkSummary(this),
                    reason = uiState.statusMessage
                )
            }
            ScreenMode.CONNECTING, ScreenMode.UNPAIRED -> {
                webView.visibility = View.INVISIBLE
                offlineEmergencyView.visibility = View.GONE
                unpairedOverlayView.visibility = View.VISIBLE
                unpairedOverlayView.render(uiState, deviceId, resolvedServerUrl)
            }
            ScreenMode.PLAYING -> {
                unpairedOverlayView.visibility = View.GONE
                offlineEmergencyView.visibility = View.GONE
                webView.visibility = View.VISIBLE
                ensurePlayerLoaded(deviceId)
            }
        }
        lastRenderedMode = uiState.mode
    }

    private fun ensurePlayerLoaded(deviceId: String) {
        val targetUrl = UrlNormalizer.buildPlayerUrl(resolvedServerUrl.url, deviceId)
        if (loadedPlayerUrl != targetUrl) {
            loadedPlayerUrl = targetUrl
            webView.loadUrl(targetUrl)
        }
    }

    private fun applyImmersiveMode() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false)
            window.insetsController?.let { controller ->
                controller.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
                controller.systemBarsBehavior =
                    WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = (
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    or View.SYSTEM_UI_FLAG_FULLSCREEN
                    or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                )
        }
    }

    private fun enableKioskLockTaskIfDeviceOwner() {
        val dpm = getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
        if (dpm.isDeviceOwnerApp(packageName)) {
            val admin = KioskDeviceAdminReceiver.getComponentName(this)
            dpm.setLockTaskPackages(admin, arrayOf(packageName))
            startLockTask()
        }
    }

    private fun showSettingsDialog() {
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 24, 48, 12)
        }
        val infoView = TextView(this).apply {
            val ownerStatus = if (ApkUpdater.isDeviceOwner(this@MainActivity)) "ACTIVE" else "NOT SET"
            val regStatus = if (uiState.registered) "REGISTERED" else "UNPAIRED (${uiState.registrationCode.ifBlank { "pending" }})"
            text = "Device Owner: $ownerStatus\n" +
                "Pairing: $regStatus\n" +
                "Active Server: ${resolvedServerUrl.url} (${resolvedServerUrl.source.name})\n" +
                "Config URL: ${BuildConfig.CONFIG_URL}"
            setPadding(0, 0, 0, 16)
        }
        val urlInput = EditText(this).apply {
            hint = "Manual Server URL override (blank = use GitHub Pages config)"
            setText(if (KioskPrefs.isUsingManualServerUrl(this@MainActivity)) KioskPrefs.getServerUrl(this@MainActivity) else "")
        }
        val idInput = EditText(this).apply {
            hint = "Device ID (e.g. tv-lobby-01)"
            setText(KioskPrefs.getDeviceId(this@MainActivity))
        }
        val updateBtn = Button(this).apply {
            text = "Check APK Update Now"
            setOnClickListener {
                ApkUpdater.checkAndInstallAsync(this@MainActivity)
            }
        }
        container.addView(infoView)
        container.addView(urlInput)
        container.addView(idInput)
        container.addView(updateBtn)

        AlertDialog.Builder(this)
            .setTitle("AdTV Kiosk Settings (v${BuildConfig.VERSION_NAME} / ${BuildConfig.VERSION_CODE})")
            .setView(container)
            .setPositiveButton("Save & Reload") { _, _ ->
                val rawUrl = urlInput.text.toString().trim()
                if (rawUrl.isEmpty()) {
                    KioskPrefs.clearManualServerUrl(this)
                } else {
                    KioskPrefs.setServerUrl(this, rawUrl)
                }
                KioskPrefs.setDeviceId(this, idInput.text.toString())
                webViewErrorActive = false
                apiSyncFailedSinceWebViewError = false
                loadedPlayerUrl = null
                resolvedServerUrl = KioskPrefs.resolveServerUrl(this)
                renderUiState()
                syncClient.restart()
            }
            .setNeutralButton("Use Auto Config (GitHub Pages)") { _, _ ->
                KioskPrefs.clearManualServerUrl(this)
                webViewErrorActive = false
                apiSyncFailedSinceWebViewError = false
                loadedPlayerUrl = null
                resolvedServerUrl = KioskPrefs.resolveServerUrl(this)
                renderUiState()
                syncClient.restart()
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    inner class KioskJsBridge {
        @JavascriptInterface
        fun getVersionCode(): Int = BuildConfig.VERSION_CODE

        @JavascriptInterface
        fun getVersionName(): String = BuildConfig.VERSION_NAME

        @JavascriptInterface
        fun getDeviceId(): String = KioskPrefs.getDeviceId(this@MainActivity)

        @JavascriptInterface
        fun isDeviceOwner(): Boolean = ApkUpdater.isDeviceOwner(this@MainActivity)

        @JavascriptInterface
        fun checkForUpdate() {
            ApkUpdater.checkAndInstallAsync(this@MainActivity)
        }

        @JavascriptInterface
        fun reloadPage() {
            handler.post {
                if (isUiDestroyed()) return@post
                webViewErrorActive = false
                apiSyncFailedSinceWebViewError = false
                webView.reload()
            }
        }

        @JavascriptInterface
        fun openSettings() {
            handler.post {
                if (isUiDestroyed()) return@post
                showSettingsDialog()
            }
        }

        @JavascriptInterface
        fun getTelemetryJson(): String = DeviceTelemetry.collectJson(this@MainActivity, this@MainActivity)

        @JavascriptInterface
        fun saveEmergencyContact(json: String) {
            val saved = KioskPrefs.saveEmergencyContactJson(this@MainActivity, json) ?: return
            handler.post {
                if (isUiDestroyed()) return@post
                uiState = uiState.copy(emergencyContact = saved)
                if (uiState.mode == ScreenMode.OFFLINE_EMERGENCY) {
                    renderUiState()
                }
            }
        }

        @JavascriptInterface
        fun applyDeviceSettings(json: String) {
            val parsed = KioskPrefs.saveDeviceSettingsJson(this@MainActivity, json)
                ?: DeviceSettingsParser.parse(json)
                ?: return
            handler.post {
                if (isUiDestroyed()) return@post
                uiState = PairingStateMachine.onSettingsUpdated(
                    state = uiState,
                    settings = parsed,
                    nowEpochMs = System.currentTimeMillis()
                )
                renderUiState()
            }
        }

        @JavascriptInterface
        fun onRegistrationStateChanged(registered: Boolean, registrationCode: String) {
            KioskPrefs.setRegistered(this@MainActivity, registered)
            if (registrationCode.isNotBlank()) {
                KioskPrefs.setRegistrationCode(this@MainActivity, registrationCode)
            }
            syncClient.notifyRegistrationState(registered)
            handler.post {
                if (isUiDestroyed()) return@post
                if (!registered) {
                    webViewErrorActive = false
                    apiSyncFailedSinceWebViewError = false
                }
                uiState = PairingStateMachine.onRegistrationBridgeUpdate(
                    state = uiState,
                    registered = registered,
                    registrationCode = registrationCode,
                    nowEpochMs = System.currentTimeMillis()
                )
                renderUiState()
            }
        }
    }
}
