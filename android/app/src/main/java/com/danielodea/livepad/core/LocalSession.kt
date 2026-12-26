package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.ImportedSession
import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.SessionState
import java.util.UUID

/**
 * Round 2 (P): a session that lives on the phone (no computer paired, or the computer was forgotten).
 * It is the same [SessionState] a server sends, so the reducer, the canvas and the pages sheet need no
 * second code path. Pure Kotlin: no Android types.
 */
object LocalSession {
    /** Pictures brought in while unpaired live in the app's files under this prefix ("local/pic_x.jpg"). */
    const val PICTURE_PREFIX = "local/"

    /** A session id the computer accepts in `session.import` (`ses_` and 12 lowercase hex digits). */
    fun newId(): String = "ses_" + UUID.randomUUID().toString().replace("-", "").take(12)

    fun newPageId(): String = "pg_" + UUID.randomUUID().toString().replace("-", "").take(12)

    /** An empty local session with one page. Live is off: there is nothing to make options. */
    fun fresh(aspect: Double = 0.75, id: String = newId(), pageId: String = newPageId()): SessionState {
        val page = Page(pageId, aspect)
        return SessionState(id = id, title = "", pages = listOf(page), currentPageId = page.id, live = false)
    }

    /** Transcript lines made on this phone (words it transcribed itself, notes typed with no computer). */
    const val PHONE_SEGMENT_PREFIX = "segp_"

    fun newSegmentId(): String = PHONE_SEGMENT_PREFIX + UUID.randomUUID().toString().replace("-", "").take(12)

    fun isLocalPicture(path: String?): Boolean = path != null && path.startsWith(PICTURE_PREFIX)

    /** What `session.import` carries: pages without pictures or options (the server drops them anyway). */
    fun toImport(state: SessionState): ImportedSession = ImportedSession(
        id = state.id,
        title = state.title.takeIf { it.isNotBlank() },
        project = state.project,
        pages = state.pages.map { Page(it.id, it.aspect, it.title) },
        currentPageId = state.currentPageId,
        strokes = state.strokes.filter { s -> state.pages.any { it.id == s.pageId } },
        segments = state.segments.filter { it.final && it.text.isNotBlank() }.ifEmpty { null },
    )
}
