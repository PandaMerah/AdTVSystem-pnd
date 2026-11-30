package com.adtv.kiosk

import com.adtv.kiosk.logic.WorkingHoursConfig
import com.adtv.kiosk.logic.WorkingHoursEvaluator
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Calendar
import java.util.TimeZone

class WorkingHoursEvaluatorTest {

    private fun utcMillis(year: Int, monthZeroBased: Int, day: Int, hour: Int, minute: Int): Long {
        return Calendar.getInstance(TimeZone.getTimeZone("UTC")).apply {
            set(year, monthZeroBased, day, hour, minute, 0)
            set(Calendar.MILLISECOND, 0)
        }.timeInMillis
    }

    @Test
    fun `parseTimeToMinutes validates bounds`() {
        assertEquals(0, WorkingHoursEvaluator.parseTimeToMinutes("00:00"))
        assertEquals(480, WorkingHoursEvaluator.parseTimeToMinutes("08:00"))
        assertEquals(1439, WorkingHoursEvaluator.parseTimeToMinutes("23:59"))
        assertNull(WorkingHoursEvaluator.parseTimeToMinutes("24:00"))
        assertNull(WorkingHoursEvaluator.parseTimeToMinutes("12:60"))
        assertNull(WorkingHoursEvaluator.parseTimeToMinutes("invalid"))
    }

    @Test
    fun `disabled working hours always returns true`() {
        val cfg = WorkingHoursConfig(enabled = false, start = "09:00", end = "17:00", days = emptySet())
        // 2026-11-30 is Monday (ISO 1), 03:00 UTC
        val ts = utcMillis(2026, Calendar.NOVEMBER, 30, 3, 0)
        assertTrue(WorkingHoursEvaluator.isWithinWorkingHours(cfg, ts))
    }

    @Test
    fun `same day schedule enforces exact start inclusive and end exclusive boundaries`() {
        // 2026-11-30 is Monday (ISO 1)
        val cfg = WorkingHoursConfig(enabled = true, start = "08:00", end = "22:00", days = setOf(1), timezone = "UTC")

        assertFalse(WorkingHoursEvaluator.isWithinWorkingHours(cfg, utcMillis(2026, Calendar.NOVEMBER, 30, 7, 59)))
        assertTrue(WorkingHoursEvaluator.isWithinWorkingHours(cfg, utcMillis(2026, Calendar.NOVEMBER, 30, 8, 0)))
        assertTrue(WorkingHoursEvaluator.isWithinWorkingHours(cfg, utcMillis(2026, Calendar.NOVEMBER, 30, 21, 59)))
        assertFalse(WorkingHoursEvaluator.isWithinWorkingHours(cfg, utcMillis(2026, Calendar.NOVEMBER, 30, 22, 0)))
    }

    @Test
    fun `weekday filter blocks non-scheduled days`() {
        // 2026-11-29 is Sunday (ISO 7), 2026-11-30 is Monday (ISO 1)
        val cfg = WorkingHoursConfig(enabled = true, start = "08:00", end = "22:00", days = setOf(1, 2, 3, 4, 5), timezone = "UTC")

        assertFalse(WorkingHoursEvaluator.isWithinWorkingHours(cfg, utcMillis(2026, Calendar.NOVEMBER, 29, 12, 0)))
        assertTrue(WorkingHoursEvaluator.isWithinWorkingHours(cfg, utcMillis(2026, Calendar.NOVEMBER, 30, 12, 0)))
    }

    @Test
    fun `overnight schedule handles midnight crossover and previous day check`() {
        // Active Monday 22:00 through Tuesday 06:00 (days = Monday only)
        val cfg = WorkingHoursConfig(enabled = true, start = "22:00", end = "06:00", days = setOf(1), timezone = "UTC")

        assertFalse(WorkingHoursEvaluator.isWithinWorkingHours(cfg, utcMillis(2026, Calendar.NOVEMBER, 30, 21, 59)))
        assertTrue(WorkingHoursEvaluator.isWithinWorkingHours(cfg, utcMillis(2026, Calendar.NOVEMBER, 30, 22, 0)))
        // Tuesday 05:59 belongs to Monday night's overnight window
        assertTrue(WorkingHoursEvaluator.isWithinWorkingHours(cfg, utcMillis(2026, Calendar.DECEMBER, 1, 5, 59)))
        assertFalse(WorkingHoursEvaluator.isWithinWorkingHours(cfg, utcMillis(2026, Calendar.DECEMBER, 1, 6, 0)))
        // Tuesday 23:00 is outside because Tuesday (ISO 2) is not in days
        assertFalse(WorkingHoursEvaluator.isWithinWorkingHours(cfg, utcMillis(2026, Calendar.DECEMBER, 1, 23, 0)))
    }

    @Test
    fun `empty days returns false and invalid timezone falls back to UTC`() {
        val emptyDays = WorkingHoursConfig(enabled = true, start = "08:00", end = "22:00", days = emptySet())
        assertFalse(WorkingHoursEvaluator.isWithinWorkingHours(emptyDays, utcMillis(2026, Calendar.NOVEMBER, 30, 12, 0)))

        val badTz = WorkingHoursConfig(enabled = true, start = "08:00", end = "22:00", days = setOf(1), timezone = "Mars/Olympus")
        assertTrue(WorkingHoursEvaluator.isWithinWorkingHours(badTz, utcMillis(2026, Calendar.NOVEMBER, 30, 12, 0)))
        assertFalse(WorkingHoursEvaluator.isWithinWorkingHours(badTz, utcMillis(2026, Calendar.NOVEMBER, 30, 23, 0)))
    }
}
