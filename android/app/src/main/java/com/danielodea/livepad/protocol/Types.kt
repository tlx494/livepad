package com.danielodea.livepad.protocol

import kotlinx.serialization.Serializable

/** Mirror of the core types in docs/protocol.md (shared/src/protocol.ts). */

object Tools {
    const val PEN = "pen"
    const val HIGHLIGHTER = "highlighter"
}

@Serializable
data class Point(val x: Double, val y: Double, val p: Double, val t: Long)

@Serializable
data class Stroke(
    val id: String,
    val pageId: String,
    val tool: String,
    val color: String,
    val width: Double,
    val points: List<Point>,
    /** Round 5: the ink layer it is in, stamped by the server; null = by time ([com.danielodea.livepad.core.Layers.layerIdOf]). */
    val layerId: String? = null,
)

/** Round 5: ink drawn between two picks. The newest layer of a page has no t1. `n` counts from 1 on a page. */
@Serializable
data class InkLayer(
    val id: String,
    val pageId: String,
    val n: Int,
    val t0: Long,
    val t1: Long? = null,
    val hidden: Boolean? = null,
    /** the round whose picked option opened this layer; null on the first */
    val roundId: String? = null,
)

/** Round 5: a picture put on the page, above the picked option and below the ink. x, y = centre; rot in degrees. */
@Serializable
data class PlacedImage(
    val id: String,
    val pageId: String,
    val image: String,
    val x: Double,
    val y: Double,
    val w: Double,
    val h: Double,
    val rot: Double,
    val z: Int,
    val t: Long,
    val hidden: Boolean? = null,
)

/** Round 5: one mood slider, 0 = all the way to [low], 100 = all the way to [high]. */
@Serializable
data class Slider(
    val id: String,
    val low: String,
    val high: String,
    val value: Int,
    val read: Int,
    val touched: Boolean,
    val locked: Boolean,
    val custom: Boolean? = null,
)

@Serializable data class SteerChange(val value: Int, val locked: Boolean, val auto: Int)
@Serializable data class SteerMenuItem(val id: String, val low: String, val high: String)

/** Round 5: a page's sliders. */
@Serializable
data class Steer(
    val pageId: String,
    val change: SteerChange,
    val sliders: List<Slider>,
    val menu: List<SteerMenuItem>,
    val mood: String? = null,
    val reading: Boolean? = null,
)

/** Round 5: the sliders an option was made with. */
@Serializable data class OptionSteer(val change: Int, val sliders: List<OptionSlider>)
@Serializable data class OptionSlider(val low: String, val high: String, val value: Int)

/** Round 5: a whole page, as `page.restore` and `page.duplicate` carry it. */
@Serializable
data class PageContent(
    val page: Page,
    val index: Int,
    val strokes: List<Stroke>,
    val layers: List<InkLayer>? = null,
    val images: List<PlacedImage>? = null,
    val steer: Steer? = null,
)

@Serializable
data class XY(val x: Double, val y: Double)

@Serializable
data class Selection(
    val id: String,
    val pageId: String,
    val polygon: List<XY>,
    val t0: Long,
    val t1: Long,
)

@Serializable
data class Word(val w: String, val t0: Long, val t1: Long, val conf: Double? = null)

@Serializable
data class Segment(
    val id: String,
    val text: String,
    val words: List<Word> = emptyList(),
    val final: Boolean,
    val edited: Boolean? = null,
    val src: String? = null,
    /** round 7: the page that was open when it was said */
    val pageId: String? = null,
    val t0: Long,
    val t1: Long,
)

/** `image` (v1.1): the picked option's image path, filled in by the server on option.pick. */
@Serializable
data class Underlay(val optionId: String, val opacity: Double, val image: String? = null, val hidden: Boolean? = null)

@Serializable
data class Page(
    val id: String,
    val aspect: Double,
    val title: String? = null,
    val refImage: String? = null,
    val underlay: Underlay? = null,
    /** round 7: this page is a picture put up for him to look at */
    val review: Review? = null,
)

/** Round 7: one picture of a set the AI put up; [n] is its place, from 1. core/ReviewSets.kt says what counts as his answer. */
@Serializable
data class Review(
    val setId: String,
    val n: Int,
    /** "good" or "change", and when he tapped it */
    val verdict: String? = null,
    val verdictT: Long? = null,
    /** the newest feedback the computer has written down */
    val saved: ReviewSaved? = null,
    /** something is newer than that, and follows when he pauses */
    val pending: Boolean? = null,
    val ai: ReviewAi? = null,
)

@Serializable data class ReviewSaved(val version: Int, val t: Long)
/** [state]: seen, working or done. */
@Serializable data class ReviewAi(val text: String, val state: String, val t: Long)

@Serializable
data class Option(
    val id: String,
    val roundId: String,
    val slot: Int = 0,
    val status: String,
    val image: String? = null,
    val prompt: String? = null,
    val source: String = "gen",
    val steer: OptionSteer? = null,
)

@Serializable
data class Round(
    val id: String,
    val pageId: String,
    val mode: String,
    val t: Long,
    val options: List<Option>,
)

@Serializable
data class Intent(
    val id: String,
    val kind: String,
    val strokeIds: List<String> = emptyList(),
    val selectionId: String? = null,
    val segmentIds: List<String> = emptyList(),
    val bbox: List<Double>? = null,
    val summary: String? = null,
)

@Serializable
data class Budget(
    val sessionAud: Double = 0.0,
    val capSessionAud: Double = 0.0,
    val dayAud: Double = 0.0,
    val capDayAud: Double = 0.0,
    val paused: Boolean = false,
)

@Serializable
data class SessionState(
    val id: String,
    val title: String = "",
    /** Round 6: the title follows what the design shows. Null: it does while it is only a date. */
    val autoTitle: Boolean? = null,
    val project: String? = null,
    val rev: Long = 0,
    val pages: List<Page> = emptyList(),
    val currentPageId: String = "",
    val strokes: List<Stroke> = emptyList(),
    val selections: List<Selection> = emptyList(),
    val segments: List<Segment> = emptyList(),
    val rounds: List<Round> = emptyList(),
    val intents: List<Intent> = emptyList(),
    val live: Boolean = false,
    val budget: Budget = Budget(),
    val gpu: String = "cold",
    val claude: ClaudeStatus? = null,
    /** v1.1: while gpu is "warming", the server's estimate of the ms left. */
    val gpuEtaMs: Long? = null,
    /** v1.1: server-wide settings. */
    val settings: ServerSettings? = null,
    /** Round 2 (P): false when the computer has no speech-to-text; null (left out) when it has. */
    val speechAvailable: Boolean? = null,
    /** Round 5: one per page that has one. */
    val steers: List<Steer>? = null,
    /** Round 5: pictures placed on pages. */
    val images: List<PlacedImage>? = null,
    /** Round 5: ink layers; a page with no entry has one ([com.danielodea.livepad.core.Layers.of]). */
    val layers: List<InkLayer>? = null,
    /** Round 5: false when the computer has no image generator set up; null when it has. */
    val picturesAvailable: Boolean? = null,
    /** Round 8: whether an AI session is connected to the computer, so Send has somebody to go to; null from an older computer. */
    val agentConnected: Boolean? = null,
    /** Round 8: whether the pictures come from a GPU of the computer's own, which warms up; null from an older computer. */
    val ownGpu: Boolean? = null,
)

/**
 * Round 2 (P): a session drawn on this phone before it was paired, carried to the computer by
 * `session.import`. [id] is made on the phone ([com.danielodea.livepad.core.LocalSession.newId]).
 */
@Serializable
data class ImportedSession(
    val id: String,
    val title: String? = null,
    val project: String? = null,
    val pages: List<Page>,
    val currentPageId: String,
    val strokes: List<Stroke>,
    /** Round 4 (U): finished transcript lines made on the phone; null when there are none. */
    val segments: List<Segment>? = null,
)

/** Last Send and Claude's last line. state: sent | received | done. */
@Serializable
data class ClaudeStatus(val state: String, val text: String? = null, val t: Long)

/** v1.1: global server settings (GET/PUT /api/settings, `settings` message). Defaults match the server's. */
@Serializable
data class ServerSettings(
    /** live options per round: 2, 3 or 4 */
    val options: Int = 3,
    val warmOnOpen: Boolean = true,
    val capSessionAud: Double = 3.0,
    /** at most 20 */
    val capDayAud: Double = 8.0,
    /** 600..2500 */
    val penIdleMs: Long = 1000,
    val secondGpu: Boolean = false,
    /** round 3 (C): clean each final transcript line with Claude Haiku; null (absent) = on */
    val speechCleanup: Boolean? = null,
)

/** v1.1: one row of GET /api/sessions (newest first). `thumb` is fetched like any image path. */
@Serializable
data class SessionSummary(
    val id: String,
    val title: String = "",
    val project: String? = null,
    val changedAt: Long = 0,
    val createdAt: Long = 0,
    val pageCount: Int = 1,
    val thumb: String? = null,
    /** Round 5: SessionState.rev. */
    val rev: Long? = null,
)

/** Round 5: one row of GET /api/trash; its picture is GET /api/trash/<id>/thumb.jpg. Gone for good at [until]. */
@Serializable
data class TrashItem(
    val id: String,
    val title: String = "",
    val project: String? = null,
    val pageCount: Int = 1,
    val t: Long,
    val until: Long,
)

/** v1.1: a project name the image model should draw a certain way. */
@Serializable
data class NameEntry(val name: String, val looks: String? = null, val image: String? = null)
