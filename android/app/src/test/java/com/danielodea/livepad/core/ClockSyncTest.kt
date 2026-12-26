package com.danielodea.livepad.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ClockSyncTest {
    @Test fun noSamplesNoOffset() = assertNull(ClockSync().offset)

    @Test fun offsetFromSingleSampleUsesMidpoint() {
        val c = ClockSync()
        // sent at 100, server stamped 1050, received at 120: midpoint 110, offset 940
        c.addSample(clientSend = 100, serverT = 1050, clientRecv = 120)
        assertEquals(940L, c.offset)
        assertEquals(20L, c.bestRtt)
    }

    @Test fun lowestRttSampleWins() {
        val c = ClockSync()
        c.addSample(100, 1050, 160) // rtt 60 -> offset 920
        c.addSample(200, 1145, 210) // rtt 10 -> offset 940
        c.addSample(300, 1300, 380) // rtt 80 -> offset 960
        assertEquals(940L, c.offset)
        assertEquals(10L, c.bestRtt)
    }

    @Test fun initialClockMessageUsedOnlyUntilAPongArrives() {
        val c = ClockSync()
        c.setRough(serverT = 5000, clientNow = 1000)
        assertEquals(4000L, c.offset)
        c.addSample(1100, 6150, 1140) // rtt 40 -> offset 5030
        assertEquals(5030L, c.offset)
    }

    @Test fun oldSamplesExpireSoDriftIsFollowed() {
        val c = ClockSync(window = 3)
        c.addSample(0, 1000, 2)       // rtt 2, offset 999
        c.addSample(10, 1020, 30)     // rtt 20
        c.addSample(20, 1030, 40)     // rtt 20
        c.addSample(30, 1045, 50)     // rtt 20; first sample now evicted
        assertEquals(20L, c.bestRtt)
    }

    @Test fun toSessionAndBack() {
        val c = ClockSync()
        c.addSample(100, 1050, 120)
        assertEquals(1440L, c.toSession(500))
        assertEquals(500L, c.toClient(1440))
    }

    @Test fun negativeRttIgnored() {
        val c = ClockSync()
        c.addSample(100, 1000, 90)
        assertNull(c.offset)
    }

    /** A pong arriving while a line was being drawn stopped the app (22 Dec 2026). */
    @Test fun aPongMayComeWhileThePenReadsTheTime() {
        val c = ClockSync()
        c.addSample(0, 0, 1)
        val pongs = Thread { for (i in 0 until 200_000L) c.addSample(i, i, i + i % 7) }
        pongs.start()
        while (pongs.isAlive) c.offset
        pongs.join()
        assertEquals(0L, c.bestRtt)
    }
}
