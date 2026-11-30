package com.adtv.kiosk

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.util.AttributeSet
import android.view.View
import android.view.animation.LinearInterpolator

class WorkingStatusGraphicView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null
) : View(context, attrs) {

    private var pulsePhase = 0f

    private val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = dp(2.5f)
        color = Color.parseColor("#34D399")
    }

    private val glowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.parseColor("#1834D399")
    }

    private val tvFramePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = dp(4f)
        color = Color.parseColor("#E2E8F0")
    }

    private val tvScreenPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.parseColor("#0F172A")
    }

    private val checkCirclePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.parseColor("#10B981")
    }

    private val checkPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = dp(4f)
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
        color = Color.WHITE
    }

    private val standPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = dp(4f)
        strokeCap = Paint.Cap.ROUND
        color = Color.parseColor("#94A3B8")
    }

    private val screenRect = RectF()
    private val checkPath = Path()

    private val animator = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 2200L
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()
        addUpdateListener {
            pulsePhase = it.animatedValue as Float
            invalidate()
        }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (visibility == VISIBLE && !animator.isStarted) {
            animator.start()
        }
    }

    override fun onDetachedFromWindow() {
        animator.cancel()
        super.onDetachedFromWindow()
    }

    override fun onVisibilityChanged(changedView: View, visibility: Int) {
        super.onVisibilityChanged(changedView, visibility)
        if (visibility == VISIBLE && isAttachedToWindow) {
            if (!animator.isStarted) animator.start()
        } else {
            animator.cancel()
        }
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val desiredW = dp(220f).toInt()
        val desiredH = dp(170f).toInt()
        setMeasuredDimension(
            resolveSize(desiredW, widthMeasureSpec),
            resolveSize(desiredH, heightMeasureSpec)
        )
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val cx = width / 2f
        val cy = height * 0.45f
        val minDim = minOf(width, height).toFloat()

        // Outer pulsing readiness rings
        for (i in 0..1) {
            val phase = (pulsePhase + i * 0.5f) % 1f
            val radius = minDim * (0.28f + phase * 0.24f)
            val alpha = ((1f - phase) * 180f).toInt().coerceIn(0, 255)
            ringPaint.alpha = alpha
            canvas.drawCircle(cx, cy, radius, ringPaint)
        }

        // Soft inner glow
        canvas.drawCircle(cx, cy, minDim * 0.30f, glowPaint)

        // TV bezel + screen
        val tvW = minDim * 0.64f
        val tvH = minDim * 0.40f
        screenRect.set(cx - tvW / 2f, cy - tvH / 2f, cx + tvW / 2f, cy + tvH / 2f)
        val corner = dp(10f)
        canvas.drawRoundRect(screenRect, corner, corner, tvScreenPaint)
        canvas.drawRoundRect(screenRect, corner, corner, tvFramePaint)

        // TV stand neck + base
        val neckTop = screenRect.bottom + dp(2f)
        val neckBottom = screenRect.bottom + dp(14f)
        canvas.drawLine(cx, neckTop, cx, neckBottom, standPaint)
        canvas.drawLine(cx - tvW * 0.22f, neckBottom, cx + tvW * 0.22f, neckBottom, standPaint)

        // Emerald check badge inside TV screen
        val badgeRadius = minDim * 0.12f
        canvas.drawCircle(cx, cy, badgeRadius, checkCirclePaint)

        checkPath.reset()
        checkPath.moveTo(cx - badgeRadius * 0.42f, cy + badgeRadius * 0.02f)
        checkPath.lineTo(cx - badgeRadius * 0.10f, cy + badgeRadius * 0.34f)
        checkPath.lineTo(cx + badgeRadius * 0.46f, cy - badgeRadius * 0.28f)
        canvas.drawPath(checkPath, checkPaint)
    }

    private fun dp(value: Float): Float = value * resources.displayMetrics.density
}
