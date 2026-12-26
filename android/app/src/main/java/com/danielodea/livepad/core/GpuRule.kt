package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.SessionState

object GpuRule {
    /** Keeping a GPU warm, or a second one, means something only on a computer that says it has a GPU of its own. */
    fun settings(state: SessionState?): Boolean = state?.ownGpu == true
}
