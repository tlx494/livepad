package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.ClientMessage
import com.danielodea.livepad.protocol.STEER_CHANGE
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.Slider
import com.danielodea.livepad.protocol.Steer
import com.danielodea.livepad.protocol.SteerChange
import com.danielodea.livepad.protocol.SteerLock
import com.danielodea.livepad.protocol.SteerMenuItem
import com.danielodea.livepad.protocol.SteerRemove
import com.danielodea.livepad.protocol.SteerReset
import com.danielodea.livepad.protocol.SteerSet
import com.danielodea.livepad.protocol.SteerUse

/** Round 5: the sliders' reducer. Mirror of shared/src/steer.ts; keep the two the same. */
object Steers {
    const val MAX_SLIDERS = 5
    const val MAX_MENU = 8

    /** A page's sliders before the AI has looked. */
    fun fresh(pageId: String) = Steer(pageId, SteerChange(50, false, 50), emptyList(), emptyList())

    fun of(state: SessionState, pageId: String): Steer? = state.steers?.firstOrNull { it.pageId == pageId }

    fun put(state: SessionState, steer: Steer): SessionState =
        if (state.pages.none { it.id == steer.pageId }) state
        else state.copy(steers = state.steers.orEmpty().filter { it.pageId != steer.pageId } + steer)

    fun apply(state: SessionState, op: ClientMessage): SessionState {
        val pageId = when (op) {
            is SteerSet -> op.pageId
            is SteerLock -> op.pageId
            is SteerReset -> op.pageId
            is SteerUse -> op.pageId
            is SteerRemove -> op.pageId
            else -> return state // steer.custom: the server answers with the whole set
        }
        val cur = of(state, pageId)
        val s = cur ?: fresh(pageId)
        val next = after(s, op)
        return if (next == s && !(cur == null && op is SteerSet && op.change != null)) state else put(state, next)
    }

    private fun after(s: Steer, op: ClientMessage): Steer = when (op) {
        is SteerSet -> {
            val slider = op.slider
            if (slider != null) s.slider(slider.id) { it.copy(value = slider.value, touched = true) }
            else s.copy(change = s.change.copy(value = op.change ?: s.change.value))
        }
        is SteerLock ->
            if (op.id == STEER_CHANGE) s.copy(change = s.change.copy(locked = op.locked)) else s.slider(op.id) { it.copy(locked = op.locked) }
        is SteerReset ->
            if (op.id == STEER_CHANGE) s.copy(change = s.change.copy(value = s.change.auto, locked = false))
            else s.slider(op.id) { it.copy(value = it.read, touched = false) }
        is SteerUse -> use(s, op)
        is SteerRemove -> {
            val old = s.sliders.firstOrNull { it.id == op.id }
            if (old == null || old.locked) s else s.copy(sliders = s.sliders - old, menu = toMenu(old, s.menu))
        }
        else -> s
    }

    private fun use(s: Steer, op: SteerUse): Steer {
        val m = s.menu.firstOrNull { it.id == op.menuId } ?: return s
        if (s.sliders.any { it.id == m.id }) return s
        val fresh = Slider(m.id, m.low, m.high, 50, 50, touched = false, locked = false)
        val menu = s.menu.filter { it.id != m.id }
        if (op.replace != null) {
            val old = s.sliders.firstOrNull { it.id == op.replace }
            if (old == null || old.locked) return s
            return s.copy(sliders = s.sliders.map { if (it.id == old.id) fresh else it }, menu = toMenu(old, menu))
        }
        return if (s.sliders.size >= MAX_SLIDERS) s else s.copy(sliders = s.sliders + fresh, menu = menu)
    }

    private fun Steer.slider(id: String, f: (Slider) -> Slider) = copy(sliders = sliders.map { if (it.id == id) f(it) else it })

    private fun toMenu(gone: Slider, menu: List<SteerMenuItem>) =
        (listOf(SteerMenuItem(gone.id, gone.low, gone.high)) + menu.filter { it.id != gone.id }).take(MAX_MENU)
}
