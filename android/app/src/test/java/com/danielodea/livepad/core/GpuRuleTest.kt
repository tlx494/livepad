package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.SessionState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GpuRuleTest {
    private val s = SessionState(id = "s", pages = listOf(Page("p1", 0.7)), currentPageId = "p1")

    @Test fun onlyAComputerWithAGpuOfItsOwnHasGpuSettings() {
        assertTrue(GpuRule.settings(s.copy(ownGpu = true)))
        assertFalse(GpuRule.settings(s.copy(ownGpu = false)))
        assertFalse(GpuRule.settings(s))
        assertFalse(GpuRule.settings(null))
    }

    @Test fun whatTheComputerSaidLastStaysWhenItsAnswerToASyncComes() {
        val mine = Design(s.copy(ownGpu = true), 1, 1, null, there = true, pending = emptyList())
        assertEquals(true, SyncRules.met(mine, s, 2, emptySet()).state.ownGpu)
    }
}
