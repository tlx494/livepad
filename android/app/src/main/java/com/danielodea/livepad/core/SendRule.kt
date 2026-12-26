package com.danielodea.livepad.core

/** Whether "Send page to AI" is there: only with somebody to send to. */
object SendRule {
    /**
     * [agent]: `SessionState.agentConnected`, null from a computer that does not say (before round 8), where Send
     * stays as it was. A yes counts only while the computer answers: the phone cannot know what became of it since.
     */
    fun shown(home: Boolean, review: Boolean, connected: Boolean, agent: Boolean?): Boolean =
        home && !review && (agent == null || agent && connected)
}
