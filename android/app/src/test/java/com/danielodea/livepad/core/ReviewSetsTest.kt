package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.Review
import com.danielodea.livepad.protocol.ReviewMsg
import com.danielodea.livepad.protocol.ReviewSaved
import com.danielodea.livepad.protocol.ReviewVerdict
import com.danielodea.livepad.protocol.Segment
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.Stroke
import com.danielodea.livepad.protocol.StrokeAdd
import com.danielodea.livepad.protocol.Point
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ReviewSetsTest {
    private fun page(id: String, n: Int) = Page(id, 1.0, review = Review("set_1", n))
    private val set = LocalSession.fresh(1.0).copy(pages = listOf(page("pg_a", 1), page("pg_c", 3), page("pg_b", 2), Page("pg_x", 1.0)), currentPageId = "pg_a")
    private fun SessionState.ink(id: String, page: String, t: Long) = SessionReducer.applyOp(this, StrokeAdd(Stroke(id, page, "pen", "#111111", 3.0, listOf(Point(0.0, 0.0, 0.5, t)))))
    private fun SessionState.tap(page: String, v: String?, t: Long) = SessionReducer.applyOp(this, ReviewVerdict(page, v, t))
    private fun SessionState.say(page: String, text: String, final: Boolean = true) = copy(segments = segments + Segment("s${segments.size}", text, final = final, pageId = page, t0 = 1L + segments.size, t1 = 2L))
    private fun SessionState.at(id: String) = pages.first { it.id == id }

    @Test fun aSetHasItsOwnOrder() {
        assertEquals(listOf("pg_a", "pg_b", "pg_c"), ReviewSets.pages(set, "set_1").map { it.id })
        assertEquals("set_1", ReviewSets.current(set))
        assertNull(ReviewSets.current(set.copy(currentPageId = "pg_x")))
    }

    @Test fun hisAnswerIsTheTapUntilHeDrawsAgain() {
        assertNull(ReviewSets.verdict(set, set.at("pg_b")))
        val good = set.tap("pg_b", "good", 100)
        assertEquals(Verdict.GOOD, ReviewSets.verdict(good, good.at("pg_b")))
        val drawn = good.ink("st_1", "pg_b", 200)
        assertEquals(Verdict.CHANGE, ReviewSets.verdict(drawn, drawn.at("pg_b")))
        val again = drawn.tap("pg_b", "good", 300)
        assertEquals(Verdict.GOOD, ReviewSets.verdict(again, again.at("pg_b")))
        val back = again.tap("pg_b", null, 400)
        assertEquals("the marks are still there", Verdict.CHANGE, ReviewSets.verdict(back, back.at("pg_b")))
        assertNull("words decide nothing", ReviewSets.verdict(set.say("pg_b", "fine"), set.at("pg_b")))
    }

    @Test fun itOpensAtTheFirstPictureNotLookedAtAndGoesOnFromThere() {
        assertEquals("pg_a", ReviewSets.openAt(set, "set_1"))
        val some = set.tap("pg_a", "good", 1).say("pg_b", "lower")
        assertEquals("pg_c", ReviewSets.openAt(some, "set_1"))
        assertEquals("the one asked for, unless he has dealt with it", listOf("pg_b", "pg_c"), listOf(ReviewSets.openAt(set, "set_1", "pg_b"), ReviewSets.openAt(some, "set_1", "pg_a")))
        assertEquals("pg_c", ReviewSets.nextOpen(some, "pg_a"))
        val last = set.tap("pg_c", "good", 1)
        assertEquals("round to the start", "pg_a", ReviewSets.nextOpen(last, "pg_c"))
        assertNull(ReviewSets.nextOpen(some.tap("pg_c", "change", 1), "pg_a"))
        assertEquals("all done: the first", "pg_a", ReviewSets.openAt(some.tap("pg_c", "change", 1), "set_1"))
    }

    @Test fun eachPictureHasItsOwnWords() {
        val s = set.say("pg_a", "one").say("pg_b", "two").say("pg_a", "thr", final = false).say("pg_a", " ")
        assertEquals(listOf("one", "thr"), ReviewSets.words(s, "pg_a").map { it.text })
    }

    @Test fun theSignFollowsTheFeedback() {
        fun sign(s: SessionState, on: Boolean = true) = FeedbackSign.of(s, s.at("pg_a"), on)
        assertEquals(FeedbackSign.NOTHING, sign(set))
        assertEquals(FeedbackSign.NOTHING, sign(set, on = false))
        val drawn = set.ink("st_1", "pg_a", 100)
        assertEquals(FeedbackSign.COMING, sign(drawn))
        assertEquals(FeedbackSign.WAITS, sign(drawn, on = false))
        val saved = SessionReducer.apply(drawn, ReviewMsg("pg_a", saved = ReviewSaved(1, 150), pending = false))
        assertEquals(FeedbackSign.ARRIVED, sign(saved))
        assertEquals("away, but nothing is newer", FeedbackSign.ARRIVED, sign(saved, on = false))
        val more = saved.ink("st_2", "pg_a", 200)
        assertEquals(FeedbackSign.COMING, sign(more))
        assertEquals(FeedbackSign.WAITS, sign(more, on = false))
        assertEquals("the computer has heard more words", FeedbackSign.COMING, sign(SessionReducer.apply(saved, ReviewMsg("pg_a", pending = true))))
    }

    @Test fun aPageJoinsASetOnce() {
        val s = SessionReducer.apply(SessionReducer.apply(set, ReviewMsg("pg_x", "set_1", 4)), ReviewMsg("pg_x", "set_2", 1))
        assertEquals(Review("set_1", 4), s.at("pg_x").review)
    }
}

class ShowRuleTest {
    private val idle = PhoneNow(inFront = false, busy = false, inCall = false, locked = false, doNotDisturb = false, hour = 14, mayAppear = true, mayLight = true)
    private fun how(p: PhoneNow) = ShowRule.decide(p)

    @Test fun inUseItOpensOverTheOtherAppWhenAndroidLetsIt() {
        assertEquals(ShowHow.OPEN, how(idle))
        assertEquals(ShowHow.NOTICE, how(idle.copy(mayAppear = false)))
    }

    @Test fun inLivePadItWaitsForHisPenAndHisWords() {
        assertEquals(ShowHow.OPEN, how(idle.copy(inFront = true, mayAppear = false)))
        assertEquals(ShowHow.WAIT, how(idle.copy(inFront = true, busy = true)))
    }

    @Test fun neverDuringACall() {
        for (p in listOf(idle, idle.copy(inFront = true), idle.copy(locked = true))) assertEquals(ShowHow.QUIET, how(p.copy(inCall = true)))
    }

    @Test fun aLockedPhoneLightsByDayOnly() {
        val locked = idle.copy(locked = true)
        assertEquals(ShowHow.LIGHT, how(locked))
        assertEquals(ShowHow.NOTICE, how(locked.copy(mayLight = false)))
        val by = (0..23).associateWith { how(locked.copy(hour = it)) }
        assertEquals((8..22).toSet(), by.filterValues { it == ShowHow.LIGHT }.keys)
        assertEquals(setOf(23) + (0..7), by.filterValues { it == ShowHow.QUIET }.keys)
        assertEquals("locked behind LivePad is still locked", ShowHow.QUIET, how(locked.copy(inFront = true, hour = 2)))
    }

    @Test fun atNightItStillOpensWhileHeUsesThePhone() {
        assertEquals(ShowHow.OPEN, how(idle.copy(hour = 1)))
    }

    @Test fun doNotDisturbIsRespectedOutsideLivePad() {
        assertEquals(ShowHow.QUIET, how(idle.copy(doNotDisturb = true)))
        assertEquals(ShowHow.QUIET, how(idle.copy(doNotDisturb = true, locked = true)))
        assertEquals(ShowHow.OPEN, how(idle.copy(doNotDisturb = true, inFront = true)))
    }
}
