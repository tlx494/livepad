package com.danielodea.livepad.core

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.sqrt

/** Binary audio frames per docs/protocol.md: `LPA1`, int64 session t, uint32 seq, PCM16 LE mono 16 kHz. */
object AudioFrame {
    const val SAMPLE_RATE = 16000
    const val SAMPLES_PER_FRAME = 1600 // ~100 ms
    const val HEADER_BYTES = 16
    private val MAGIC = byteArrayOf('L'.code.toByte(), 'P'.code.toByte(), 'A'.code.toByte(), '1'.code.toByte())

    data class Header(val sessionT: Long, val seq: Long, val samples: Int)

    fun encode(sessionT: Long, seq: Long, pcm: ShortArray, count: Int): ByteArray {
        val bb = ByteBuffer.allocate(HEADER_BYTES + count * 2).order(ByteOrder.LITTLE_ENDIAN)
        bb.put(MAGIC)
        bb.putLong(sessionT)
        bb.putInt((seq and 0xFFFFFFFFL).toInt())
        for (i in 0 until count) bb.putShort(pcm[i])
        return bb.array()
    }

    fun decodeHeader(frame: ByteArray): Header {
        require(frame.size >= HEADER_BYTES && frame.copyOfRange(0, 4).contentEquals(MAGIC)) { "not an LPA1 frame" }
        val bb = ByteBuffer.wrap(frame).order(ByteOrder.LITTLE_ENDIAN)
        return Header(bb.getLong(4), bb.getInt(12).toLong() and 0xFFFFFFFFL, (frame.size - HEADER_BYTES) / 2)
    }

    /**
     * Monotonic ms (CLOCK_MONOTONIC, same base as System.nanoTime and SystemClock.uptimeMillis) of the
     * first sample of a chunk, from an AudioRecord.getTimestamp(TIMEBASE_MONOTONIC) reading.
     */
    fun firstSampleMonoMs(chunkStartFrame: Long, tsFramePosition: Long, tsNanoTime: Long): Long {
        val deltaNs = (chunkStartFrame - tsFramePosition) * 1_000_000_000L / SAMPLE_RATE
        return (tsNanoTime + deltaNs) / 1_000_000L
    }

    /** RMS level 0..1. */
    fun level(pcm: ShortArray, count: Int): Double {
        if (count <= 0) return 0.0
        var sum = 0.0
        for (i in 0 until count) {
            val v = pcm[i] / 32768.0
            sum += v * v
        }
        return sqrt(sum / count).coerceIn(0.0, 1.0)
    }
}
