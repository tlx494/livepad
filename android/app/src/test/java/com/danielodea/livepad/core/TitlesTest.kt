package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.SessionUpdate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TitlesTest {
    @Test fun aDateFollowsAndATypedTitleStays() {
        assertTrue(Titles.follows(SessionState("s", "16 Dec, 1:02 am")))
        assertFalse(Titles.follows(SessionState("s", "Wolf")))
    }

    @Test fun typingATitleEndsItAndHandingItBackStartsItAgain() {
        val typed = SessionReducer.applyOp(SessionState("s", "16 Dec, 1:02 am"), SessionUpdate(title = "Wolf"))
        assertFalse(Titles.follows(typed))
        val back = SessionReducer.applyOp(typed, SessionUpdate(autoTitle = true))
        assertEquals("Wolf", back.title)
        assertTrue(Titles.follows(back))
    }
}
