package com.orbit.feedback

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.util.Base64
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * 面向 Android 12+（API 31+）的反馈截图脱敏压缩器：
 * 1. 通过原生 ImageDecoder 统一处理相册 Uri（含 HEIF / UltraHDR / AVIF 及 EXIF 方向）；
 * 2. 限制单边 <= 1600px 且重绘到全新 Bitmap，彻底剥离 GPS / 相机型号等 EXIF 元数据；
 * 3. 自动择优压缩至中转限制以内（<= 512 KiB PNG/WebP/JPEG）。
 */
object FeedbackImageSanitizer {
    const val MAX_IMAGES = 3
    const val MAX_ENCODED_BYTES = 512 * 1024
    const val PNG_PREFER_BYTES = 320 * 1024
    const val MAX_DIMENSION = 16384
    const val MAX_INPUT_PIXELS = 64_000_000L
    const val MAX_LONG_EDGE = 1600

    sealed class Result {
        data class Success(val image: FeedbackImagePayload, val byteLength: Int, val width: Int, val height: Int) : Result()
        data class Failure(val message: String) : Result()
    }

    fun sanitizeUri(context: Context, uri: Uri): Result {
        val source = ImageDecoder.createSource(context.contentResolver, uri)
        return try {
            val decoded = ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
                val srcW = info.size.width
                val srcH = info.size.height
                if (srcW <= 0 || srcH <= 0 || srcW > MAX_DIMENSION || srcH > MAX_DIMENSION ||
                    srcW.toLong() * srcH.toLong() > MAX_INPUT_PIXELS
                ) {
                    throw IllegalArgumentException("图片尺寸过大或无效")
                }
                val (targetW, targetH) = computeTargetSize(srcW, srcH)
                decoder.setTargetSize(targetW, targetH)
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                decoder.isMutableRequired = false
            }
            try {
                sanitizeBitmap(decoded)
            } finally {
                decoded.recycle()
            }
        } catch (ex: ImageDecoder.DecodeException) {
            Result.Failure("无法解析所选图片文件，请换用常见 PNG/JPG/WebP 图片。")
        } catch (ex: IllegalArgumentException) {
            Result.Failure(ex.message ?: "图片尺寸不符合要求。")
        } catch (_: OutOfMemoryError) {
            Result.Failure("图片分辨率过大，请裁剪或换用更小图片。")
        } catch (_: Exception) {
            Result.Failure("读取图片失败，请确认文件可访问后重试。")
        }
    }

    /** 适用于 Orbit 前台“摇一摇截屏反馈”直接生成的内存 Bitmap。 */
    fun sanitizeBitmap(input: Bitmap): Result {
        if (input.isRecycled || input.width <= 0 || input.height <= 0) {
            return Result.Failure("截图数据无效。")
        }
        if (input.width > MAX_DIMENSION || input.height > MAX_DIMENSION ||
            input.width.toLong() * input.height.toLong() > MAX_INPUT_PIXELS
        ) {
            return Result.Failure("图片分辨率过大，请缩小后重试。")
        }

        val (initialW, initialH) = computeTargetSize(input.width, input.height)
        var current = redrawWithoutMetadata(input, initialW, initialH)
        try {
            // 优先尝试无损 PNG，适合高文字密度的终端、日志或设置页截图。
            val pngBytes = compress(current, Bitmap.CompressFormat.PNG, 100)
            if (pngBytes.size <= PNG_PREFER_BYTES) {
                return success("image/png", pngBytes, current.width, current.height)
            }

            // 否则按质量递减压缩 WebP（API 30+ 原生有损编码）与 JPEG。
            val lossyFormat = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Bitmap.CompressFormat.WEBP_LOSSY to "image/webp"
            } else {
                @Suppress("DEPRECATION")
                Bitmap.CompressFormat.WEBP to "image/webp"
            }

            var smallestResult: Result.Success? = null
            for (scaleAttempt in 0 until 4) {
                for (quality in intArrayOf(88, 78, 68, 56)) {
                    val webpBytes = compress(current, lossyFormat.first, quality)
                    if (webpBytes.size <= MAX_ENCODED_BYTES) {
                        return success(lossyFormat.second, webpBytes, current.width, current.height)
                    }
                    val jpegBytes = compress(current, Bitmap.CompressFormat.JPEG, quality)
                    if (jpegBytes.size <= MAX_ENCODED_BYTES) {
                        return success("image/jpeg", jpegBytes, current.width, current.height)
                    }
                }
                if (pngBytes.size <= MAX_ENCODED_BYTES && smallestResult == null) {
                    smallestResult = success("image/png", pngBytes, current.width, current.height)
                }
                if (current.width <= 320 && current.height <= 320) break
                val nextW = max(1, (current.width * 0.8f).roundToInt())
                val nextH = max(1, (current.height * 0.8f).roundToInt())
                val scaled = redrawWithoutMetadata(current, nextW, nextH)
                current.recycle()
                current = scaled
            }
            return smallestResult ?: Result.Failure("图片内容过于复杂，无法压缩到 512 KiB 以内。")
        } finally {
            if (!current.isRecycled) current.recycle()
        }
    }

    private fun computeTargetSize(width: Int, height: Int): Pair<Int, Int> {
        val longEdge = max(width, height)
        if (longEdge <= MAX_LONG_EDGE) return width to height
        val ratio = MAX_LONG_EDGE.toDouble() / longEdge.toDouble()
        return max(1, (width * ratio).roundToInt()) to max(1, (height * ratio).roundToInt())
    }

    private fun redrawWithoutMetadata(source: Bitmap, targetWidth: Int, targetHeight: Int): Bitmap {
        val clean = Bitmap.createBitmap(targetWidth, targetHeight, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(clean)
        val scaled = if (source.width == targetWidth && source.height == targetHeight) {
            source
        } else {
            Bitmap.createScaledBitmap(source, targetWidth, targetHeight, true)
        }
        try {
            canvas.drawBitmap(scaled, 0f, 0f, null)
        } finally {
            if (scaled !== source && !scaled.isRecycled) {
                scaled.recycle()
            }
        }
        return clean
    }

    private fun compress(bitmap: Bitmap, format: Bitmap.CompressFormat, quality: Int): ByteArray {
        val out = ByteArrayOutputStream()
        check(bitmap.compress(format, quality, out)) { "Bitmap 编码失败: $format" }
        return out.toByteArray()
    }

    private fun success(mime: String, bytes: ByteArray, width: Int, height: Int): Result.Success =
        Result.Success(
            image = FeedbackImagePayload(
                mime = mime,
                data = Base64.encodeToString(bytes, Base64.NO_WRAP),
            ),
            byteLength = bytes.size,
            width = width,
            height = height,
        )
}
