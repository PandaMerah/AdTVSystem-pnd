package com.adtv.kiosk.logic

data class SseEvent(
    val event: String,
    val data: String,
    val id: String? = null
)

class SseEventParser {
    private var currentEvent: String? = null
    private var currentId: String? = null
    private val dataLines = mutableListOf<String>()

    fun feedLine(rawLine: String): SseEvent? {
        val line = rawLine.trimEnd('\r')
        if (line.isEmpty()) {
            if (currentEvent == null && dataLines.isEmpty()) {
                return null
            }
            val emitted = SseEvent(
                event = currentEvent?.ifBlank { "message" } ?: "message",
                data = dataLines.joinToString("\n"),
                id = currentId
            )
            reset()
            return emitted
        }
        if (line.startsWith(":")) {
            return null
        }
        when {
            line.startsWith("event:") -> {
                currentEvent = line.substringAfter("event:").trimStart()
            }
            line.startsWith("data:") -> {
                dataLines.add(line.substringAfter("data:").trimStart())
            }
            line.startsWith("id:") -> {
                currentId = line.substringAfter("id:").trimStart()
            }
        }
        return null
    }

    fun reset() {
        currentEvent = null
        currentId = null
        dataLines.clear()
    }
}
