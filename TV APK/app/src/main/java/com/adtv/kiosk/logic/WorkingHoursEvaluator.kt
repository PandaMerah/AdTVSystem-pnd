package com.adtv.kiosk.logic

import java.util.Calendar
import java.util.TimeZone

object WorkingHoursEvaluator {
    private val TIME_REGEX = Regex("^\\s*(\\d{1,2}):(\\d{2})\\s*$")
    private val AVAILABLE_TZ_IDS: Set<String> by lazy { TimeZone.getAvailableIDs().toHashSet() }

    fun parseTimeToMinutes(hhmm: String?): Int? {
        if (hhmm == null) return null
        val match = TIME_REGEX.matchEntire(hhmm) ?: return null
        val hour = match.groupValues[1].toIntOrNull() ?: return null
        val minute = match.groupValues[2].toIntOrNull() ?: return null
        if (hour !in 0..23 || minute !in 0..59) return null
        return hour * 60 + minute
    }

    fun calendarDayToIsoWeekday(calendarDayOfWeek: Int): Int {
        return when (calendarDayOfWeek) {
            Calendar.MONDAY -> 1
            Calendar.TUESDAY -> 2
            Calendar.WEDNESDAY -> 3
            Calendar.THURSDAY -> 4
            Calendar.FRIDAY -> 5
            Calendar.SATURDAY -> 6
            Calendar.SUNDAY -> 7
            else -> 1
        }
    }

    fun resolveTimeZone(tzId: String?): TimeZone {
        val trimmed = tzId?.trim().orEmpty()
        if (trimmed.isEmpty() || trimmed.equals("UTC", ignoreCase = true) || trimmed.equals("Z", ignoreCase = true)) {
            return TimeZone.getTimeZone("UTC")
        }
        if (trimmed in AVAILABLE_TZ_IDS || trimmed.startsWith("GMT+") || trimmed.startsWith("GMT-")) {
            return TimeZone.getTimeZone(trimmed)
        }
        return TimeZone.getTimeZone("UTC")
    }

    fun isWithinWorkingHours(config: WorkingHoursConfig, nowEpochMs: Long): Boolean {
        if (!config.enabled) return true
        if (config.days.isEmpty()) return false

        val startMin = parseTimeToMinutes(config.start) ?: return true
        val endMin = parseTimeToMinutes(config.end) ?: return true

        val tz = resolveTimeZone(config.timezone)
        val cal = Calendar.getInstance(tz).apply {
            timeInMillis = nowEpochMs
        }
        val nowMin = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE)
        val todayIso = calendarDayToIsoWeekday(cal.get(Calendar.DAY_OF_WEEK))

        if (startMin == endMin) {
            return todayIso in config.days
        }
        if (startMin < endMin) {
            return (todayIso in config.days) && (nowMin in startMin until endMin)
        }
        // Overnight window (e.g., 22:00 to 06:00)
        val yesterdayIso = if (todayIso == 1) 7 else todayIso - 1
        return (nowMin >= startMin && todayIso in config.days) ||
            (nowMin < endMin && yesterdayIso in config.days)
    }
}
