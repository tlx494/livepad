package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Option
import com.danielodea.livepad.protocol.Round
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class HistoryTest {
    private fun o(id: String, slot: Int, status: String = "ready") = Option(id = id, roundId = "r", slot = slot, status = status, image = "gens/$id.png", source = "gen")
    private fun r(id: String, t: Long, mode: String, vararg opts: Option) = Round(id, "p1", mode, t, opts.toList())

    @Test fun newestFirstReadyOnlyBySlotAndPickedMarked() {
        val rounds = listOf(
            r("r1", 100, "live", o("a", 1), o("b", 0)),
            r("r3", 300, "refine", o("e", 0)),
            r("r2", 200, "live", o("c", 0), o("d", 1, "failed")),
            r("r4", 400, "live", o("f", 0, "pending")),
        )
        val h = History.build(rounds, pickedOptionId = "c")
        assertEquals(listOf("r3", "r2", "r1"), h.map { it.roundId })
        assertEquals(listOf("b", "a"), h[2].options.map { it.option.id })
        assertEquals(listOf("c"), h[1].options.map { it.option.id })
        assertTrue(h[1].options[0].picked)
        assertEquals("refine", h[0].mode)
        assertEquals(300L, h[0].t)
    }

    @Test fun mergeKeepsNewestCopyOfARound() {
        val older = listOf(r("r1", 100, "live", o("a", 0)))
        val newer = listOf(r("r1", 100, "live", o("a", 0), o("b", 1)), r("r2", 200, "live", o("c", 0)))
        val m = History.merge(older, newer)
        assertEquals(listOf("r2", "r1"), m.map { it.id })
        assertEquals(2, m.first { it.id == "r1" }.options.size)
    }
}
