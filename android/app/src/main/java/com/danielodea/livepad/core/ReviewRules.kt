package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Budget
import com.danielodea.livepad.protocol.ClaudeStatus
import com.danielodea.livepad.protocol.Option
import com.danielodea.livepad.protocol.Round
import com.danielodea.livepad.protocol.SessionState

/** One strip position: the newest option for the slot, plus the picture to show (kept from older rounds). [failed]: the newest did not come. */
data class SlotView(val option: Option, val image: String?, val imageOptionId: String?, val updating: Boolean, val failed: Boolean = false)

/** Options laid out by slot; a pending or failed option never blanks a slot that already has a picture. */
object StripSlots {
    /** The newest round on the page brought nothing. */
    fun roundFailed(state: SessionState): Boolean =
        state.rounds.lastOrNull { it.pageId == state.currentPageId }?.let(::allFailed) == true

    /** The newest round on the page was a refine, and it failed. */
    fun refineFailed(state: SessionState): Boolean =
        roundFailed(state) && state.rounds.last { it.pageId == state.currentPageId }.mode == "refine"

    /** "One more" can be asked for: the newest round is done, has something to show, and has room. */
    fun canAddOne(state: SessionState): Boolean {
        val newest = state.rounds.lastOrNull { it.pageId == state.currentPageId } ?: return false
        return state.picturesAvailable != false && state.budget?.paused != true && newest.options.size < MAX_OPTIONS &&
            newest.options.none { it.status == "pending" } && newest.options.any { it.status == "ready" }
    }

    /** MORE_MAX in server/src/live/rounds.ts. */
    private const val MAX_OPTIONS = 8

    private fun allFailed(r: Round) = r.options.isNotEmpty() && r.options.all { it.status == "failed" }

    fun compute(state: SessionState): List<SlotView> {
        val rounds = state.rounds.filter { it.pageId == state.currentPageId }
        // a refine that failed has nothing to show: the options it was made from stay
        val newest = rounds.lastOrNull { it.mode == "live" || !allFailed(it) } ?: rounds.lastOrNull() ?: return emptyList()
        return newest.options.sortedBy { it.slot }.map { o ->
            if (o.status == "ready" && o.image != null) {
                SlotView(o, o.image, o.id, updating = false)
            } else {
                val prev = rounds.asReversed().asSequence()
                    .flatMap { it.options.asSequence() }
                    .firstOrNull { it.slot == o.slot && it.status == "ready" && it.image != null }
                SlotView(o, prev?.image, prev?.id, updating = o.status == "pending", failed = o.status == "failed")
            }
        }
    }
}

/** What stands where the options go: the options, or the one line that says why there are none. */
enum class StripSay {
    OPTIONS, FIRST, WARMING, LIVE_OFF, OFFLINE, NO_GENERATOR;

    companion object {
        /** [any]: there are options. [seen]: at least one of their pictures can be shown without the computer. */
        fun of(state: SessionState?, connected: Boolean, any: Boolean, seen: Boolean): StripSay = when {
            state?.picturesAvailable == false -> NO_GENERATOR
            !connected -> if (any && seen) OPTIONS else OFFLINE
            any -> OPTIONS
            state?.live != true -> LIVE_OFF
            state.gpu == "warming" -> WARMING
            else -> FIRST
        }
    }
}

/** Which cap paused Live. The day's cap is hard: adding to the session does not lift it. */
enum class PauseRule {
    NONE, SESSION, DAY;

    companion object {
        fun of(b: Budget?): PauseRule = when {
            b?.paused != true -> NONE
            b.capDayAud > 0 && b.dayAud >= b.capDayAud -> DAY
            else -> SESSION
        }
    }
}

/** What to show next to Send. */
data class ClaudeLabel(val kind: Kind, val text: String? = null) {
    enum class Kind { NONE, SENT, NOT_LISTENING, RECEIVED, DONE, REPLY }

    companion object {
        const val NOT_LISTENING_MS = 20_000L
        /** "No answer" and a wordless "done" are news for this long; the AI's words stay until the next Send. */
        const val STALE_MS = 5 * 60_000L

        /** [nowSessionMs] on the session clock (same as [ClaudeStatus.t]). */
        fun of(status: ClaudeStatus?, nowSessionMs: Long): ClaudeLabel = when {
            status == null -> ClaudeLabel(Kind.NONE)
            !status.text.isNullOrBlank() -> ClaudeLabel(Kind.REPLY, status.text)
            status.state in setOf("sent", "done") && nowSessionMs - status.t >= STALE_MS -> ClaudeLabel(Kind.NONE)
            status.state == "sent" ->
                if (nowSessionMs - status.t >= NOT_LISTENING_MS) ClaudeLabel(Kind.NOT_LISTENING) else ClaudeLabel(Kind.SENT)
            status.state == "received" -> ClaudeLabel(Kind.RECEIVED)
            status.state == "done" -> ClaudeLabel(Kind.DONE)
            else -> ClaudeLabel(Kind.NONE)
        }
    }
}

/** A page Claude pushed is switched to only when the pen has been idle for 3 s. */
object RefSwitch {
    const val IDLE_MS = 3000L
    fun canSwitch(penDown: Boolean, lastStrokeEndMs: Long?, nowMs: Long): Boolean =
        !penDown && (lastStrokeEndMs == null || nowMs - lastStrokeEndMs >= IDLE_MS)
}
