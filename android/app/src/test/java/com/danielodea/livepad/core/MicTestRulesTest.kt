package com.danielodea.livepad.core

import org.junit.Assert.assertEquals
import org.junit.Test

class MicTestRulesTest {
    @Test fun theWholeLineStays() {
        var w = TestWords()
        w = w.heard("make the", false).heard("make the roof red", false)
        assertEquals("make the roof red", w.text)
        w = w.heard("Make the roof red.", true).heard("and a", false)
        assertEquals("Make the roof red. and a", w.text)
        assertEquals("Make the roof red. and a", w.end().text)
        assertEquals("", w.end().saying)
    }

    @Test fun anEmptyLastLineTakesTheHalfSentenceAway() {
        assertEquals("One.", TestWords(listOf("One.")).heard("uh", false).heard("", true).text)
    }

    @Test fun saysWhatItHears() {
        assertEquals(TestSay.STARTING, TestSay.of(null, null, silentMic = false, words = false))
        assertEquals(TestSay.SAY_SOMETHING, TestSay.of(900, null, silentMic = false, words = false))
        assertEquals(TestSay.NOTHING_HEARD, TestSay.of(6000, null, silentMic = true, words = false))
        assertEquals(TestSay.HEARING, TestSay.of(3000, 400, silentMic = false, words = false))
        assertEquals("he stopped talking", TestSay.HEARING, TestSay.of(20_000, 15_000, silentMic = true, words = true))
        assertEquals(TestSay.NO_WORDS, TestSay.of(9000, 5200, silentMic = false, words = false))
        assertEquals(TestSay.HEARING, TestSay.of(9000, 5200, silentMic = false, words = true))
    }
}
