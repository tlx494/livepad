package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.Segment
import com.danielodea.livepad.protocol.SessionState

/** His answer to a picture, as it goes over the wire. */
enum class Verdict(val wire: String) { GOOD("good"), CHANGE("change");
    companion object { fun of(s: String?) = entries.firstOrNull { it.wire == s } }
}

/** Round 7: pictures the AI put up for him to look at. The Kotlin mirror of shared/src/review.ts. */
object ReviewSets {
    /** The set the open page is in, or null on an ordinary page. */
    fun current(state: SessionState): String? = page(state, state.currentPageId)?.review?.setId

    fun page(state: SessionState, id: String): Page? = state.pages.firstOrNull { it.id == id }

    /** The pages of a set, in the order they were put up. */
    fun pages(state: SessionState, setId: String): List<Page> = state.pages.filter { it.review?.setId == setId }.sortedBy { it.review!!.n }

    /** Session time of the newest mark on the page: ink that shows, or a picture he placed. 0 for none. */
    fun lastMark(state: SessionState, pageId: String): Long = maxOf(
        Layers.shownInk(state, pageId).fresh.maxOfOrNull { it.points.lastOrNull()?.t ?: 0L } ?: 0L,
        Layers.shownImages(state, pageId).maxOfOrNull { it.t } ?: 0L,
    )

    /**
     * The tap counts, but marks made after "Good as is" mean it is not, and marks with no tap mean change.
     * Words alone decide nothing: he may be saying that it is fine.
     */
    fun verdict(state: SessionState, page: Page): Verdict? {
        val r = page.review ?: return null
        val tapped = Verdict.of(r.verdict)
        val mark = lastMark(state, page.id)
        if (tapped == Verdict.GOOD && mark > (r.verdictT ?: 0)) return Verdict.CHANGE
        return tapped ?: Verdict.CHANGE.takeIf { mark > 0 }
    }

    /** What he said or typed while the page was open, with the words still coming. */
    fun words(state: SessionState, pageId: String): List<Segment> = state.segments.filter { it.pageId == pageId && it.text.isNotBlank() }.sortedBy { it.t0 }

    /** Where to open a set: at [wanted] or else the first picture, of those he has said nothing about; the first when there are none. */
    fun openAt(state: SessionState, setId: String, wanted: String? = null): String? {
        val all = pages(state, setId)
        val left = all.filter { untouched(state, it) }
        return (left.firstOrNull { it.id == wanted } ?: left.firstOrNull() ?: all.firstOrNull())?.id
    }

    /** The next picture he has said nothing about, looking on from [pageId] and then from the start. */
    fun nextOpen(state: SessionState, pageId: String): String? {
        val setId = page(state, pageId)?.review?.setId ?: return null
        val all = pages(state, setId)
        val at = all.indexOfFirst { it.id == pageId }
        return (all.drop(at + 1) + all.take(at)).firstOrNull { untouched(state, it) }?.id
    }

    private fun untouched(state: SessionState, page: Page) = verdict(state, page) == null && words(state, page.id).isEmpty()
}

/** Where the feedback on the open picture is. */
enum class FeedbackSign {
    /** nothing to send yet */
    NOTHING,
    /** made with the computer away: it goes over when the computer is there */
    WAITS,
    /** he is still at it, or has just paused */
    COMING,
    /** the computer has written it down for the AI */
    ARRIVED;

    companion object {
        fun of(state: SessionState, page: Page, connected: Boolean): FeedbackSign {
            val r = page.review ?: return NOTHING
            val something = ReviewSets.verdict(state, page) != null || ReviewSets.words(state, page.id).isNotEmpty()
            return when {
                r.saved == null && !something -> NOTHING
                !connected -> if (r.saved != null && r.pending != true && !newer(state, page)) ARRIVED else WAITS
                r.saved == null || r.pending == true || newer(state, page) -> COMING
                else -> ARRIVED
            }
        }

        /** Something on this phone is newer than what the computer wrote down (it may not have heard of it yet). */
        private fun newer(state: SessionState, page: Page): Boolean {
            val saved = page.review?.saved ?: return false
            return maxOf(ReviewSets.lastMark(state, page.id), page.review.verdictT ?: 0) > saved.t
        }
    }
}

/** What the phone is doing when pictures come. */
data class PhoneNow(
    /** LivePad is on the screen */
    val inFront: Boolean,
    /** the pen is down or just was, or the mic is on */
    val busy: Boolean,
    val inCall: Boolean,
    /** the lock is on, or the screen is off */
    val locked: Boolean,
    val doNotDisturb: Boolean,
    /** 0 to 23 */
    val hour: Int,
    /** Android lets LivePad open over another app ("Appear on top") */
    val mayAppear: Boolean,
    /** Android lets LivePad light a locked phone (full-screen notifications) */
    val mayLight: Boolean,
)

/** What to do with pictures that came. [answer] is what the computer is told (docs/protocol.md "Round 7"). */
enum class ShowHow(val answer: String?) {
    /** on screen now; "opened" is said once they are */
    OPEN(null),
    /** a chip in LivePad, and they open when he has been still for a while */
    WAIT("waiting"),
    /** light the locked phone; they open when he unlocks it */
    LIGHT("locked"),
    /** a notification that shows itself */
    NOTICE("notice"),
    /** a notification that makes no sound and does not show itself */
    QUIET("quiet"),
}

object ShowRule {
    /** On a locked phone in these hours nothing lights up. */
    const val NIGHT_FROM = 23
    const val NIGHT_TO = 8
    /** The pen counts as in use for this long after a line. */
    const val PEN_REST_MS = 3000L
    /** Pictures that waited for him open after this long with no pen and no mic. */
    const val STILL_MS = 10_000L

    fun night(hour: Int) = hour >= NIGHT_FROM || hour < NIGHT_TO

    fun decide(p: PhoneNow): ShowHow = when {
        p.inCall -> ShowHow.QUIET
        p.locked -> when {
            night(p.hour) || p.doNotDisturb -> ShowHow.QUIET
            p.mayLight -> ShowHow.LIGHT
            else -> ShowHow.NOTICE
        }
        p.inFront -> if (p.busy) ShowHow.WAIT else ShowHow.OPEN
        p.doNotDisturb -> ShowHow.QUIET
        p.mayAppear -> ShowHow.OPEN
        else -> ShowHow.NOTICE
    }
}
