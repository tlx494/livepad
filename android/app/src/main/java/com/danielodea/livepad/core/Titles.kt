package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.SessionState

/** Mirror of shared/src/title.ts: a title nobody typed (blank, or when it was made) follows what the design shows. */
object Titles {
    private val MADE = Regex("^(|untitled|(?=.*\\d{1,2}[:.]\\d{2}).{0,30})$", RegexOption.IGNORE_CASE)

    fun follows(s: SessionState): Boolean = s.autoTitle ?: MADE.matches(s.title.trim())
}
