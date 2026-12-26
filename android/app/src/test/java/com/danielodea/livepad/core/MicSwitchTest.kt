package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Segment
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MicSwitchTest {
    private val moves = ArrayList<MicMove>()
    private val switch = MicSwitch(pauseMs = 700)
    private var t = 0L

    private fun note(m: MicMove?) { m?.let { moves += it } }
    private fun talk(ms: Long) = sound(ms, 0.08)
    private fun hush(ms: Long) = sound(ms, 0.001)
    private fun sound(ms: Long, level: Double) {
        repeat((ms / 100).toInt()) { note(switch.onAudio(t, t + 100, level)); t += 100 }
    }
    private fun computer(ready: Boolean) = note(switch.onComputer(ready, t))

    @Test fun neverPairedThePhoneListensThroughout() {
        assertEquals(MicMove(MicRoute.PHONE, 0), switch.start(computerReady = false, now = 0))
        repeat(5) { talk(3000); hush(2000) }
        assertEquals(MicRoute.PHONE, switch.listener)
        assertTrue(moves.isEmpty())
    }

    @Test fun pairedAndConnectedTheComputerListensThroughout() {
        assertEquals(MicMove(MicRoute.COMPUTER, 0), switch.start(computerReady = true, now = 0))
        repeat(5) { talk(3000); hush(2000); switch.onComputerLine(t - 2000) }
        assertEquals(MicRoute.COMPUTER, switch.listener)
        assertTrue(moves.isEmpty())
    }

    @Test fun aDropMidPhraseGivesThePhoneThePhraseFromItsStart() {
        switch.start(true, 0)
        talk(2000); switch.onComputerLine(2000); hush(1000) // 0 to 2 s: a finished line
        talk(1500) // 3.0 s on: a phrase the computer has not finished
        computer(false)
        assertEquals(listOf(MicMove(MicRoute.PHONE, 2700)), moves)
    }

    @Test fun aDropInSilenceGivesThePhoneWhatComesNext() {
        switch.start(true, 0)
        talk(2000); switch.onComputerLine(2000); hush(3000)
        computer(false)
        assertEquals(listOf(MicMove(MicRoute.PHONE, 5000)), moves)
    }

    @Test fun aReturnMidPhraseWaitsForThePause() {
        switch.start(false, 0)
        talk(1000)
        computer(true)
        talk(4000); hush(300); talk(1000) // a breath is no pause
        assertTrue(moves.isEmpty())
        hush(700)
        assertEquals("each side gets its own stretch, with nothing between and nothing twice", listOf(MicMove(MicRoute.COMPUTER, t)), moves)
        hush(2000); talk(1000)
        assertEquals(1, moves.size)
    }

    @Test fun aReturnInAPauseIsAtOnce() {
        switch.start(false, 0)
        talk(1000); hush(2000)
        computer(true)
        assertEquals(listOf(MicMove(MicRoute.COMPUTER, 3000)), moves)
    }

    @Test fun aFlappingConnectionMovesOnceUntilThePause() {
        switch.start(true, 0)
        talk(500)
        repeat(6) { computer(false); talk(400); computer(true); talk(400) }
        assertEquals(listOf(MicMove(MicRoute.PHONE, 0)), moves)
        hush(1000)
        assertEquals(MicRoute.COMPUTER, moves.last().to)
        assertEquals(2, moves.size)
        // gone again before it finished a line: the phone starts where the computer did, not earlier
        val back = moves.last().fromT
        talk(500); computer(false)
        assertTrue(moves.last().to == MicRoute.PHONE && moves.last().fromT >= back)
    }

    @Test fun aDropDuringThePauseThatWasWaitedForKeepsThePhone() {
        switch.start(false, 0)
        talk(1000); computer(true); hush(400); computer(false); hush(2000)
        assertTrue(moves.isEmpty())
    }

    @Test fun aSteadyNoiseIsNotTakenForTalkForever() {
        switch.start(false, 0)
        computer(false)
        sound(30_000, 0.02)
        computer(true)
        assertEquals(MicRoute.COMPUTER, switch.listener)
    }

    @Test fun aPhoneThatCannotListenLeavesTheSoundWaitingForTheComputer() {
        switch.start(true, 0)
        switch.onPhone(false, 0)
        talk(1000)
        computer(false)
        assertTrue(moves.isEmpty())
        talk(1000); computer(true)
        assertEquals("what was said meanwhile goes to the computer", listOf(MicMove(MicRoute.COMPUTER, 0)), moves)
    }

    @Test fun aPhoneFoundAbleAfterTheDropTakesOver() {
        switch.start(true, 0)
        switch.onPhone(false, 0)
        talk(1000); computer(false)
        note(switch.onPhone(true, t))
        assertEquals(listOf(MicMove(MicRoute.PHONE, 0)), moves)
    }

    @Test fun theBacklogHandsOverWholeChunksOnce() {
        val b = AudioBacklog(keepMs = 1000)
        repeat(30) { b.add(AudioChunk(ShortArray(1600), it * 100L, 0.0)) }
        assertEquals("only the last second is kept", 1900L, b.from(0).first().t0)
        assertEquals(listOf(2500L, 2600L, 2700L, 2800L, 2900L), b.from(2500).map { it.t0 })
        assertEquals(2500L, b.from(2540).first().t0)
        assertEquals(2600L, b.from(2560).first().t0)
        assertTrue(b.from(3000).isEmpty())
    }

    @Test fun onlyTheComputersOwnSpokenLinesCountAsFinished() {
        fun line(id: String, t1: Long, final: Boolean = true, src: String? = "stt") = Segment(id, "x", final = final, src = src, t0 = 0, t1 = t1)
        val st = LocalSession.fresh()
        assertNull(MicSwitch.computerLineEnd(st))
        assertNull(MicSwitch.computerLineEnd(null))
        val all = st.copy(segments = listOf(line("a", 500), line("segp_1", 900), line("note", 800, src = "typed"), line("b", 700, final = false)))
        assertEquals(500L, MicSwitch.computerLineEnd(all))
    }

    @Test fun speechStandsOutFromTheRoom() {
        val g = SpeechGate()
        assertFalse(g.isSpeech(0.003))
        assertTrue(g.isSpeech(0.05))
    }
}
