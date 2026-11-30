package com.adtv.kiosk

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.widget.LinearLayout
import android.widget.TextView
import com.adtv.kiosk.logic.KioskUiState
import com.adtv.kiosk.logic.PairingStateMachine
import com.adtv.kiosk.logic.ResolvedServerUrl
import com.adtv.kiosk.logic.ScreenMode

class UnpairedOverlayView(context: Context) : LinearLayout(context) {
    private val graphicView: WorkingStatusGraphicView
    private val workingBadge: TextView
    private val titleView: TextView
    private val instructionsView: TextView
    private val codeLabel: TextView
    private val codeTextView: TextView
    private val statusTextView: TextView
    private val metaTextView: TextView
    private val hintTextView: TextView

    init {
        orientation = VERTICAL
        gravity = Gravity.CENTER
        setBackgroundColor(Color.parseColor("#070B19"))
        val padH = dp(48)
        val padV = dp(32)
        setPadding(padH, padV, padH, padV)

        graphicView = WorkingStatusGraphicView(context)
        addView(graphicView, LayoutParams(dp(220), dp(170)).apply {
            bottomMargin = dp(12)
        })

        workingBadge = TextView(context).apply {
            text = context.getString(R.string.status_working_ready)
            textSize = 15f
            setTypeface(Typeface.DEFAULT_BOLD)
            setTextColor(Color.parseColor("#34D399"))
            gravity = Gravity.CENTER
            setPadding(dp(18), dp(8), dp(18), dp(8))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#1634D399"))
                setStroke(dp(1), Color.parseColor("#4034D399"))
                cornerRadius = dp(999).toFloat()
            }
        }
        addView(workingBadge, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
            bottomMargin = dp(16)
        })

        titleView = TextView(context).apply {
            text = context.getString(R.string.unpaired_subtitle)
            textSize = 28f
            setTypeface(Typeface.DEFAULT_BOLD)
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
        }
        addView(titleView, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
            bottomMargin = dp(8)
        })

        instructionsView = TextView(context).apply {
            text = context.getString(R.string.unpaired_instructions)
            textSize = 16f
            setTextColor(Color.parseColor("#94A3B8"))
            gravity = Gravity.CENTER
            maxWidth = dp(680)
        }
        addView(instructionsView, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
            bottomMargin = dp(24)
        })

        val codeCard = LinearLayout(context).apply {
            orientation = VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(44), dp(22), dp(44), dp(22))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#0F172A"))
                setStroke(dp(2), Color.parseColor("#4F46E5"))
                cornerRadius = dp(18).toFloat()
            }
        }

        codeLabel = TextView(context).apply {
            text = "REGISTRATION CODE"
            textSize = 13f
            letterSpacing = 0.16f
            setTypeface(Typeface.DEFAULT_BOLD)
            setTextColor(Color.parseColor("#A5B4FC"))
            gravity = Gravity.CENTER
        }
        codeCard.addView(codeLabel)

        codeTextView = TextView(context).apply {
            text = "------"
            textSize = 52f
            letterSpacing = 0.18f
            setTypeface(Typeface.MONOSPACE, Typeface.BOLD)
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            setPadding(0, dp(6), 0, 0)
        }
        codeCard.addView(codeTextView)
        addView(codeCard, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
            bottomMargin = dp(20)
        })

        statusTextView = TextView(context).apply {
            text = "Connecting to server..."
            textSize = 15f
            setTextColor(Color.parseColor("#CBD5E1"))
            gravity = Gravity.CENTER
        }
        addView(statusTextView, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
            bottomMargin = dp(8)
        })

        metaTextView = TextView(context).apply {
            textSize = 13f
            setTextColor(Color.parseColor("#64748B"))
            gravity = Gravity.CENTER
        }
        addView(metaTextView, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
            bottomMargin = dp(12)
        })

        hintTextView = TextView(context).apply {
            text = context.getString(R.string.settings_hint)
            textSize = 12f
            setTextColor(Color.parseColor("#475569"))
            gravity = Gravity.CENTER
        }
        addView(hintTextView)
    }

    fun render(
        state: KioskUiState,
        deviceId: String,
        resolvedServer: ResolvedServerUrl
    ) {
        val codeText = if (state.mode == ScreenMode.CONNECTING && state.registrationCode.isBlank()) {
            "......"
        } else {
            PairingStateMachine.formatCodeForDisplay(state.registrationCode)
        }
        codeTextView.text = codeText
        statusTextView.text = state.statusMessage
        metaTextView.text = "Screen ID: $deviceId  •  Server: ${resolvedServer.url} (${resolvedServer.source.name})"
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()
}
