package com.adtv.kiosk

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.widget.LinearLayout
import android.widget.TextView
import com.adtv.kiosk.logic.EmergencyContact
import com.adtv.kiosk.logic.EmergencyContactCodec
import com.adtv.kiosk.logic.ResolvedServerUrl

class OfflineEmergencyView(context: Context) : LinearLayout(context) {
    private val badgeView: TextView
    private val titleView: TextView
    private val subtitleView: TextView
    private val contactCard: LinearLayout
    private val contactHeaderView: TextView
    private val contactNameView: TextView
    private val contactPhoneView: TextView
    private val contactEmailView: TextView
    private val contactMessageView: TextView
    private val contactEmptyView: TextView
    private val metaView: TextView

    init {
        orientation = VERTICAL
        gravity = Gravity.CENTER
        setBackgroundColor(Color.parseColor("#0B0F19"))
        setPadding(dp(48), dp(36), dp(48), dp(36))

        badgeView = TextView(context).apply {
            text = "OFFLINE STANDBY"
            textSize = 13f
            letterSpacing = 0.12f
            setTypeface(Typeface.DEFAULT_BOLD)
            setTextColor(Color.parseColor("#FBBF24"))
            setPadding(dp(16), dp(6), dp(16), dp(6))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#1FF59E0B"))
                setStroke(dp(1), Color.parseColor("#55F59E0B"))
                cornerRadius = dp(999).toFloat()
            }
        }
        addView(badgeView, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
            bottomMargin = dp(14)
        })

        titleView = TextView(context).apply {
            text = context.getString(R.string.offline_title)
            textSize = 30f
            setTypeface(Typeface.DEFAULT_BOLD)
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
        }
        addView(titleView, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
            bottomMargin = dp(8)
        })

        subtitleView = TextView(context).apply {
            text = context.getString(R.string.offline_reconnecting)
            textSize = 16f
            setTextColor(Color.parseColor("#94A3B8"))
            gravity = Gravity.CENTER
        }
        addView(subtitleView, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
            bottomMargin = dp(28)
        })

        contactCard = LinearLayout(context).apply {
            orientation = VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(36), dp(26), dp(36), dp(26))
            minimumWidth = dp(520)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#111827"))
                setStroke(dp(2), Color.parseColor("#334155"))
                cornerRadius = dp(18).toFloat()
            }
        }

        contactHeaderView = TextView(context).apply {
            text = context.getString(R.string.emergency_contact_header).uppercase()
            textSize = 13f
            letterSpacing = 0.14f
            setTypeface(Typeface.DEFAULT_BOLD)
            setTextColor(Color.parseColor("#38BDF8"))
            gravity = Gravity.CENTER
        }
        contactCard.addView(contactHeaderView, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
            bottomMargin = dp(12)
        })

        contactNameView = TextView(context).apply {
            textSize = 26f
            setTypeface(Typeface.DEFAULT_BOLD)
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
        }
        contactCard.addView(contactNameView)

        contactPhoneView = TextView(context).apply {
            textSize = 22f
            setTypeface(Typeface.MONOSPACE, Typeface.BOLD)
            setTextColor(Color.parseColor("#A7F3D0"))
            gravity = Gravity.CENTER
            setPadding(0, dp(6), 0, 0)
        }
        contactCard.addView(contactPhoneView)

        contactEmailView = TextView(context).apply {
            textSize = 18f
            setTextColor(Color.parseColor("#CBD5E1"))
            gravity = Gravity.CENTER
            setPadding(0, dp(4), 0, 0)
        }
        contactCard.addView(contactEmailView)

        contactMessageView = TextView(context).apply {
            textSize = 17f
            setTextColor(Color.parseColor("#E2E8F0"))
            gravity = Gravity.CENTER
            maxWidth = dp(640)
            setPadding(0, dp(12), 0, 0)
        }
        contactCard.addView(contactMessageView)

        contactEmptyView = TextView(context).apply {
            text = "No emergency contact configured yet. Please contact your system administrator."
            textSize = 16f
            setTextColor(Color.parseColor("#94A3B8"))
            gravity = Gravity.CENTER
        }
        contactCard.addView(contactEmptyView)

        addView(contactCard, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
            bottomMargin = dp(24)
        })

        metaView = TextView(context).apply {
            textSize = 13f
            setTextColor(Color.parseColor("#64748B"))
            gravity = Gravity.CENTER
        }
        addView(metaView)
    }

    fun render(
        contact: EmergencyContact,
        deviceId: String,
        resolvedServer: ResolvedServerUrl,
        networkSummary: String,
        reason: String
    ) {
        subtitleView.text = "${context.getString(R.string.offline_reconnecting)} ($reason)"
        if (EmergencyContactCodec.hasDisplayableDetails(contact)) {
            contactEmptyView.visibility = GONE
            bindField(contactNameView, contact.name)
            bindField(contactPhoneView, if (contact.phone.isNotBlank()) "Phone: ${contact.phone}" else "")
            bindField(contactEmailView, if (contact.email.isNotBlank()) "Email: ${contact.email}" else "")
            bindField(contactMessageView, contact.message)
        } else {
            contactNameView.visibility = GONE
            contactPhoneView.visibility = GONE
            contactEmailView.visibility = GONE
            contactMessageView.visibility = GONE
            contactEmptyView.visibility = VISIBLE
        }
        metaView.text = "Screen ID: $deviceId  •  $networkSummary  •  Target: ${resolvedServer.url}"
    }

    private fun bindField(view: TextView, value: String) {
        if (value.isBlank()) {
            view.visibility = GONE
        } else {
            view.visibility = VISIBLE
            view.text = value
        }
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()
}
