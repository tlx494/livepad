package com.danielodea.livepad.core

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

class AudioFrameTest {
    @Test fun headerIsLittleEndianMagicTimeSeq() {
        val pcm = shortArrayOf(1, -2, 300)
        val frame = AudioFrame.encode(sessionT = 0x0102030405060708L, seq = 0xA1B2C3D4L, pcm = pcm, count = 3)
        assertEquals(16 + 6, frame.size)
        assertArrayEquals("LPA1".toByteArray(Charsets.US_ASCII), frame.copyOfRange(0, 4))
        val bb = ByteBuffer.wrap(frame).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(0x0102030405060708L, bb.getLong(4))
        assertEquals(0xA1B2C3D4L, bb.getInt(12).toLong() and 0xFFFFFFFFL)
        assertEquals(1.toShort(), bb.getShort(16))
        assertEquals((-2).toShort(), bb.getShort(18))
        assertEquals(300.toShort(), bb.getShort(20))
        assertEquals(0x08.toByte(), frame[4])
    }

    @Test fun countLimitsSamples() {
        val frame = AudioFrame.encode(1, 1, shortArrayOf(5, 6, 7, 8), count = 2)
        assertEquals(20, frame.size)
    }

    @Test fun decodeRoundTrip() {
        val frame = AudioFrame.encode(123456, 42, shortArrayOf(9, 10), 2)
        val h = AudioFrame.decodeHeader(frame)
        assertEquals(123456L, h.sessionT)
        assertEquals(42L, h.seq)
        assertEquals(2, h.samples)
    }

    @Test fun frameSizeIsAboutHundredMs() {
        assertEquals(1600, AudioFrame.SAMPLES_PER_FRAME)
        assertEquals(16000, AudioFrame.SAMPLE_RATE)
    }

    @Test fun firstSampleTimeFromTimestamp() {
        // Timestamp says frame 16000 was presented at monotonic 5_000_000_000 ns.
        // The chunk we just read starts at frame 17600 (100 ms later).
        val ms = AudioFrame.firstSampleMonoMs(
            chunkStartFrame = 17600, tsFramePosition = 16000, tsNanoTime = 5_000_000_000L,
        )
        assertEquals(5100L, ms)
    }

    @Test fun firstSampleTimeBeforeTimestampFrame() {
        val ms = AudioFrame.firstSampleMonoMs(chunkStartFrame = 0, tsFramePosition = 1600, tsNanoTime = 2_000_000_000L)
        assertEquals(1900L, ms)
    }

    @Test fun rmsLevelNormalised() {
        assertEquals(0.0, AudioFrame.level(ShortArray(10), 10), 1e-9)
        val loud = ShortArray(10) { Short.MAX_VALUE }
        assertEquals(1.0, AudioFrame.level(loud, 10), 1e-3)
    }
}
