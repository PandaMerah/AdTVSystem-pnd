package com.adtv.kiosk

import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import com.adtv.kiosk.logic.PlayerSyncSnapshot
import com.adtv.kiosk.logic.ResolvedServerUrl
import com.adtv.kiosk.logic.RevisionSnapshot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class DeviceSyncClientTest {

    private class InMemorySharedPreferences : SharedPreferences {
        private val data = LinkedHashMap<String, Any?>()

        override fun getAll(): MutableMap<String, *> = LinkedHashMap(data)
        override fun getString(key: String?, defValue: String?): String? = (data[key] as? String) ?: defValue
        @Suppress("UNCHECKED_CAST")
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? =
            (data[key] as? MutableSet<String>) ?: defValues
        override fun getInt(key: String?, defValue: Int): Int = (data[key] as? Int) ?: defValue
        override fun getLong(key: String?, defValue: Long): Long = (data[key] as? Long) ?: defValue
        override fun getFloat(key: String?, defValue: Float): Float = (data[key] as? Float) ?: defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean = (data[key] as? Boolean) ?: defValue
        override fun contains(key: String?): Boolean = data.containsKey(key)
        override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}

        override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor {
            private val pending = LinkedHashMap<String, Any?>()
            private var clearAll = false

            override fun putString(key: String?, value: String?): SharedPreferences.Editor = apply {
                if (key != null) pending[key] = value
            }
            override fun putStringSet(key: String?, values: MutableSet<String>?): SharedPreferences.Editor = apply {
                if (key != null) pending[key] = values
            }
            override fun putInt(key: String?, value: Int): SharedPreferences.Editor = apply {
                if (key != null) pending[key] = value
            }
            override fun putLong(key: String?, value: Long): SharedPreferences.Editor = apply {
                if (key != null) pending[key] = value
            }
            override fun putFloat(key: String?, value: Float): SharedPreferences.Editor = apply {
                if (key != null) pending[key] = value
            }
            override fun putBoolean(key: String?, value: Boolean): SharedPreferences.Editor = apply {
                if (key != null) pending[key] = value
            }
            override fun remove(key: String?): SharedPreferences.Editor = apply {
                if (key != null) pending[key] = null
            }
            override fun clear(): SharedPreferences.Editor = apply {
                clearAll = true
                pending.clear()
            }
            override fun commit(): Boolean {
                apply()
                return true
            }
            override fun apply() {
                if (clearAll) data.clear()
                for ((k, v) in pending) {
                    if (v == null) data.remove(k) else data[k] = v
                }
            }
        }
    }

    private fun fakeContext(): Context {
        val prefs = InMemorySharedPreferences()
        return object : ContextWrapper(null) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String?, mode: Int): SharedPreferences = prefs
        }
    }

    private fun noopListener(): DeviceSyncClient.Listener = object : DeviceSyncClient.Listener {
        override fun onServerResolved(resolved: ResolvedServerUrl) {}
        override fun onPlayerConfig(snapshot: PlayerSyncSnapshot, resolved: ResolvedServerUrl) {}
        override fun onRevisionUpdate(revision: RevisionSnapshot) {}
        override fun onServerUnreachable(immediate: Boolean, reason: String) {}
        override fun onReloadRequested() {}
        override fun onApkUpdateRequested() {}
    }

    @Test
    fun `triggerImmediateSync and notifyRegistrationState are safe before start and after stop`() {
        val client = DeviceSyncClient(fakeContext(), { null }, noopListener())
        assertTrue(client.getResolvedServerUrl().url.startsWith("https://"))

        // Before start(): must not throw
        client.triggerImmediateSync()
        client.notifyRegistrationState(true)

        // After stop(): must not throw RejectedExecutionException
        client.stop()
        client.triggerImmediateSync()
        client.notifyRegistrationState(false)
        client.notifyRegistrationState(true)

        // Even if running is true and scheduler is already shutdownNow(), RejectedExecutionException is caught
        val runningField = DeviceSyncClient::class.java.getDeclaredField("running").apply { isAccessible = true }
        val schedulerField = DeviceSyncClient::class.java.getDeclaredField("scheduler").apply { isAccessible = true }
        val deadExec = Executors.newSingleThreadScheduledExecutor().apply { shutdownNow() }
        (runningField.get(client) as AtomicBoolean).set(true)
        schedulerField.set(client, deadExec)
        client.triggerImmediateSync()
        client.stop()
        assertEquals(false, (runningField.get(client) as AtomicBoolean).get())
    }
}
