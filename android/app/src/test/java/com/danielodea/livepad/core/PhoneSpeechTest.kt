package com.danielodea.livepad.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneSpeechTest {
    // ----- which side listens -----
    @Test fun theComputerListensOnlyWhileItIsThereAndCan() {
        assertEquals(MicRoute.COMPUTER, MicRoute.of(connected = true, speechAvailable = null))
        assertEquals(MicRoute.COMPUTER, MicRoute.of(connected = true, speechAvailable = true))
        assertEquals(MicRoute.PHONE, MicRoute.of(connected = true, speechAvailable = false))
        assertEquals(MicRoute.PHONE, MicRoute.of(connected = false, speechAvailable = true))
    }

    // ----- language pack -----
    private val wanted = listOf("en-AU", "en-GB", "en-US")

    @Test fun anInstalledPackWinsOverABetterOneToDownload() {
        assertEquals(PackChoice.Ready("en-US"), PackChoice.of(listOf("de-DE", "en-US"), emptyList(), listOf("en-AU"), wanted))
        assertEquals(PackChoice.Ready("en_AU"), PackChoice.of(listOf("en-US", "en_AU"), emptyList(), emptyList(), wanted))
        assertEquals(PackChoice.Ready("en-IN"), PackChoice.of(listOf("en-IN"), emptyList(), listOf("en-AU"), wanted))
    }

    @Test fun thenOneOnItsWayThenOneToDownloadThenNone() {
        assertEquals(PackChoice.Pending("en-AU"), PackChoice.of(listOf("de-DE"), listOf("en-AU"), listOf("en-GB"), wanted))
        assertEquals(PackChoice.Download("en-AU"), PackChoice.of(emptyList(), emptyList(), listOf("en-US", "en-AU"), wanted))
        assertNull(PackChoice.of(listOf("de-DE"), emptyList(), listOf("fr-FR"), wanted))
    }

    // ----- staying on -----
    private fun ladder() = ListenLadder(ListenMode.forSdk(36), "en-AU")

    @Test fun silenceNeverEndsIt() {
        val l = ladder()
        l.onText()
        repeat(50) { assertEquals(ListenStep.Again(0), l.onError(ListenLadder.ERROR_NO_MATCH)) }
        repeat(50) { assertEquals(ListenStep.Again(0), l.onError(ListenLadder.ERROR_SPEECH_TIMEOUT)) }
        assertEquals(ListenMode.FED, l.mode)
        assertEquals(ListenStep.Again(0), l.onEnd())
    }

    @Test fun aWayOfListeningThatFailsGivesWayToTheNext() {
        val l = ladder()
        assertEquals(ListenMode.FED, l.mode)
        l.onError(5); l.onError(5)
        assertEquals(ListenMode.OWN_SEGMENTS, l.mode)
        l.onError(3); l.onError(3)
        assertEquals(ListenMode.OWN_SINGLE, l.mode)
        l.onError(3)
        assertEquals(ListenStep.StopWith(MicNote.Stopped(3)), l.onError(3))
    }

    @Test fun oneThatWorkedRetriesLongerAndWordsResetTheCount() {
        val l = ladder()
        l.onText()
        repeat(4) { assertTrue(l.onError(11) is ListenStep.Again) }
        l.onText()
        repeat(4) { assertTrue(l.onError(11) is ListenStep.Again) }
        assertEquals(ListenMode.FED, l.mode)
        l.onError(11)
        assertEquals(ListenMode.OWN_SEGMENTS, l.mode)
    }

    @Test fun aRecogniserThatDropsOutWhileItStartsIsTriedAgainTheSameWay() {
        // seen on a cold emulator: 11 right after the language check, then the pipe closed 8 s into the first words
        val l = ladder()
        assertTrue(l.onError(11) is ListenStep.Again)
        assertTrue(l.onError(-2) is ListenStep.Again)
        assertEquals(ListenMode.FED, l.mode)
        l.onError(-2); l.onError(-2)
        assertEquals(ListenMode.FED, l.mode)
        l.onError(-2)
        assertEquals("but not for ever", ListenMode.OWN_SEGMENTS, l.mode)
    }

    @Test fun theSameSoundGoesInAgainAFewTimesAndNoMore() {
        val r = Replays(limit = 2)
        assertTrue(r.again(1000)); assertTrue(r.again(1000))
        assertFalse(r.again(1000))
        assertTrue("a line was made since: a new place", r.again(5000))
    }

    @Test fun aBusyRecogniserIsWaitedForSomeTenSecondsInTheSameMode() {
        val l = ladder()
        var waited = 0L
        repeat(ListenLadder.BUSY_RETRIES) { waited += (l.onError(ListenLadder.ERROR_BUSY) as ListenStep.Again).delayMs }
        assertTrue("$waited", waited in 9_000..12_000)
        assertEquals(ListenMode.FED, l.mode)
        assertEquals(ListenStep.StopWith(MicNote.Stopped(8)), l.onError(ListenLadder.ERROR_BUSY))
    }

    @Test fun waitingForABusyRecogniserDoesNotUseUpTheOtherRetries() {
        val l = ladder()
        repeat(5) { l.onError(ListenLadder.ERROR_BUSY) }
        assertTrue(l.onError(ListenLadder.ERROR_NOT_READY) is ListenStep.Again)
        assertEquals(ListenMode.FED, l.mode)
    }

    @Test fun deafWhenFedMeansLetItOpenTheMicItself() {
        val l = ladder()
        assertEquals(ListenStep.Again(0), l.onDeaf())
        assertEquals(ListenMode.OWN_SEGMENTS, l.mode)
        l.onText()
        assertNull("it has given words: a pause in them is not deafness", l.onDeaf())
    }

    @Test fun missingPackAndMissingPermissionStopWithTheReason() {
        assertEquals(ListenStep.StopWith(MicNote.PackMissing("en-AU")), ladder().onError(13))
        assertEquals(ListenStep.StopWith(MicNote.PackMissing("en-AU")), ladder().onError(12))
        assertEquals(ListenStep.StopWith(MicNote.Denied), ladder().onError(9))
    }

    @Test fun beforeAndroid13OnlyTheSimpleWay() {
        assertEquals(listOf(ListenMode.OWN_SINGLE), ListenMode.forSdk(31))
    }

    @Test fun deafAfterEightSecondsOfSpeechNotOfSilence() {
        val w = DeafWatch(8000)
        repeat(200) { assertFalse(w.onAudio(0.001, 100)) }
        repeat(79) { assertFalse(w.onAudio(0.05, 100)) }
        assertTrue(w.onAudio(0.05, 100))
        repeat(40) { w.onAudio(0.05, 100) }
        w.onText()
        repeat(79) { assertFalse(w.onAudio(0.05, 100)) }
    }

    // ----- segments -----
    private var n = 0
    private fun segments() = PhoneSegments { "segp_${++n}" }

    @Test fun aLineKeepsItsIdAndStartFromFirstPartialToFinal() {
        val s = segments()
        s.start(10_000)
        s.loud(12_000); s.loud(12_900)
        val p1 = s.partial("the", 12_600)!!
        val p2 = s.partial("the roof ", 13_000)!!
        val f = s.final("The roof.", emptyList(), 13_400)!!
        assertEquals(listOf("segp_1", "segp_1", "segp_1"), listOf(p1.id, p2.id, f.id))
        assertFalse(p2.final); assertTrue(f.final)
        assertEquals("the roof", p2.text)
        assertEquals(12_000, f.t0)
        assertEquals(12_900, f.t1)
        assertEquals("stt", f.src)
        assertTrue("no times from the OS, so none are made up", f.words.isEmpty())
        assertEquals("segp_2", s.partial("next", 15_000)!!.id)
    }

    @Test fun withNoHeardOnsetTheStartIsTakenFromTheFirstText() {
        val s = segments()
        s.start(0)
        assertEquals(4500, s.partial("hello", 5000)!!.t0)
        s.final("hello", emptyList(), 5600)
        assertEquals("never before the end of the last line", 5600, s.partial("again", 5700)!!.t0)
    }

    @Test fun wordTimesAreOffsetsFromTheSessionStart() {
        val s = segments()
        s.start(100_000)
        val f = s.final("a red door", listOf(SpokenPart("a", 2000), SpokenPart("red ", 2150), SpokenPart("door", 2600)), 103_500)!!
        assertEquals(listOf("a", "red", "door"), f.words.map { it.w })
        assertEquals(listOf(102_000L, 102_150L, 102_600L), f.words.map { it.t0 })
        assertEquals(listOf(102_150L, 102_600L, 103_000L), f.words.map { it.t1 })
        assertEquals(102_000, f.t0)
        assertEquals(103_000, f.t1)
    }

    @Test fun offsetsThatRestartWithEachSegmentAreMovedToWhereSpeechWasHeard() {
        val s = segments()
        s.start(100_000)
        s.final("one two", listOf(SpokenPart("one", 1000), SpokenPart("two", 1500)), 102_500)
        s.loud(110_000)
        val f = s.final("three four", listOf(SpokenPart("three", 100), SpokenPart("four", 600)), 111_500)!!
        assertEquals(listOf(110_000L, 110_500L), f.words.map { it.t0 })
    }

    @Test fun zeroOffsetsMeanNoTimes() {
        val s = segments()
        s.start(100_000)
        s.loud(101_000)
        assertTrue(s.final("one two", listOf(SpokenPart("one", 0), SpokenPart("two", 0)), 102_500)!!.words.isEmpty())
    }

    @Test fun wordsShownWhenASessionBreaksAreKept() {
        val s = segments()
        s.start(0)
        assertNull(s.flush())
        s.partial("half a sent", 2000)
        val f = s.flush()!!
        assertTrue(f.final)
        assertEquals("half a sent", f.text)
        assertNull(s.flush())
        s.partial("more", 4000)
        assertEquals("an empty final does not wipe what was shown", "more", s.final(" ", emptyList(), 4500)!!.text)
    }

    @Test fun blankTextIsNoSegment() {
        val s = segments()
        assertNull(s.partial("  ", 10)); assertNull(s.final("", emptyList(), 10))
    }

    @Test fun theRecognisersLoudnessFillsTheRing() {
        assertEquals(0.0, levelOfRms(-2f), 1e-9)
        assertEquals(0.0, levelOfRms(-30f), 1e-9)
        assertEquals(0.16, levelOfRms(10f), 1e-9) // sqrt(0.16) * 2.5 = a full ring
        assertTrue(levelOfRms(4f) in 0.03..0.06)
    }

    @Test fun aForgottenMicGoesOffUnlessAHandMovedOnThisPhone() {
        assertEquals(MicNote.Doubled, micOffNote(null, 0))
        assertEquals(MicNote.Idle, micOffNote("idle", 10 * 60_000L))
        assertEquals(null, micOffNote("idle", 9 * 60_000L))
    }
}
