package com.adtv.kiosk.logic

import org.json.JSONObject

data class EmergencyContact(
    val enabled: Boolean = false,
    val name: String = "",
    val phone: String = "",
    val email: String = "",
    val message: String = ""
)

object EmergencyContactCodec {
    fun fromJson(json: String?): EmergencyContact? {
        if (json.isNullOrBlank()) return null
        return try {
            val obj = JSONObject(json.trim())
            fromJsonObject(obj)
        } catch (_: Exception) {
            null
        }
    }

    fun fromJsonObject(obj: JSONObject?): EmergencyContact {
        if (obj == null) return EmergencyContact()
        val enabled = parseBoolean(obj, "enabled", false)
        val name = optSafeString(obj, "name")
        val phone = optSafeString(obj, "phone")
        val email = optSafeString(obj, "email")
        val message = optSafeString(obj, "message")
        return EmergencyContact(
            enabled = enabled,
            name = name,
            phone = phone,
            email = email,
            message = message
        )
    }

    fun toJson(contact: EmergencyContact): String {
        return JSONObject().apply {
            put("enabled", contact.enabled)
            put("name", contact.name)
            put("phone", contact.phone)
            put("email", contact.email)
            put("message", contact.message)
        }.toString()
    }

    fun hasDisplayableDetails(contact: EmergencyContact): Boolean {
        if (!contact.enabled) return false
        return contact.name.isNotBlank() ||
            contact.phone.isNotBlank() ||
            contact.email.isNotBlank() ||
            contact.message.isNotBlank()
    }

    private fun optSafeString(obj: JSONObject, key: String): String {
        if (!obj.has(key) || obj.isNull(key)) return ""
        return obj.optString(key, "").trim()
    }

    private fun parseBoolean(obj: JSONObject, key: String, default: Boolean): Boolean {
        if (!obj.has(key) || obj.isNull(key)) return default
        val raw = obj.opt(key)
        return when (raw) {
            is Boolean -> raw
            is Number -> raw.toInt() != 0
            is String -> when (raw.trim().lowercase()) {
                "true", "1", "yes", "on" -> true
                "false", "0", "no", "off" -> false
                else -> default
            }
            else -> default
        }
    }
}
