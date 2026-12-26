package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.DeletedSession
import com.danielodea.livepad.protocol.ImageAdd
import com.danielodea.livepad.protocol.LayerShow
import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.PlacedImage
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.SessionSummary
import com.danielodea.livepad.protocol.SyncOp

/** What has to happen between this phone and a design's home (docs/protocol.md, "Sync"). No network, no disk. */
object SyncRules {
    enum class Step {
        /** The same on both sides. */
        NONE,
        /** The computer does not have it: send it whole. */
        CREATE,
        /** Changes of ours to send; the answer brings theirs. */
        PUSH,
        /** Only they changed it. */
        PULL,
        /** Deleted here: tell the computer. */
        DELETE,
        /** Deleted there: into this phone's Trash, with any changes of ours kept in theirs. */
        TO_TRASH,
        /** Out of the Trash there. */
        BACK,
        /** Taken out of the Trash here. */
        RESTORE,
        /** In the Trash on both sides, or gone there. */
        SETTLED,
    }

    /** [remote]: the computer has it now. [gone]: it was deleted there. */
    fun step(d: DesignMeta, remote: SessionSummary?, gone: DeletedSession?): Step = when {
        d.deletedAt != null -> when {
            remote == null -> if (d.deleteTold) Step.NONE else Step.SETTLED
            d.deleteTold -> Step.BACK
            else -> Step.DELETE
        }
        remote == null && d.deleteTold -> Step.RESTORE
        remote == null && d.there && gone != null -> if (d.pending > 0) Step.PUSH else Step.TO_TRASH
        remote == null -> Step.CREATE
        !d.there -> Step.CREATE
        d.pending > 0 -> Step.PUSH
        (remote.rev ?: -1L) != d.baseRev -> Step.PULL
        else -> Step.NONE
    }

    /** What a whole design sends after its `create`, which carries no placed pictures and nothing hidden. */
    fun creation(s: SessionState, t: Long): List<SyncOp> {
        val out = s.images.orEmpty().map { SyncOp(Designs.newId("op"), it.t, ImageAdd(it.copy(hidden = null))) }.toMutableList()
        for (p in s.pages) {
            val off = s.images.orEmpty().filter { it.pageId == p.id && it.hidden == true }.map { it.id }
            if (off.isNotEmpty()) out += SyncOp(Designs.newId("op"), t, LayerShow(p.id, off, false))
        }
        return out
    }

    /** The design gets a home: from here on its changes are kept for that computer. */
    fun settleAt(d: Design, home: Home): Design =
        d.copy(home = home, there = false, baseRev = 0, deleteTold = false, pending = creation(d.state, d.changedAt))

    /**
     * The computer's whole state of the open design, on joining it and whenever something about the computer changes
     * (keys, an AI session): the newest options and the spend come from there, what is still on its way stays on top.
     */
    fun joined(mine: Design, state: SessionState): SessionState {
        var st = state.copy(pages = state.pages.map { p ->
            val own = mine.state.pages.firstOrNull { it.id == p.id }?.refImage
            if (p.refImage == null && LocalSession.isLocalPicture(own)) p.copy(refImage = own) else p
        })
        for (op in mine.pending) op.message()?.let { st = SessionReducer.applyOp(st, it) }
        return st
    }

    /**
     * The computer answered with [state] after taking the ops in [taken]. What this phone changed since stays on
     * top of it, and so does what only the live link tells (the newest options, the spend).
     */
    fun met(d: Design, state: SessionState, rev: Long, taken: Set<String>): Design {
        val left = d.pending.filter { it.id !in taken }
        val mine = d.state
        val rounds = mine.rounds + state.rounds.filter { r -> mine.rounds.none { it.id == r.id } }
        var st = state.copy(
            rounds = rounds.sortedBy { it.t }, intents = mine.intents, live = state.live, gpu = mine.gpu, claude = mine.claude,
            settings = mine.settings, speechAvailable = mine.speechAvailable, picturesAvailable = mine.picturesAvailable,
            agentConnected = mine.agentConnected, ownGpu = mine.ownGpu,
            // a reference still on its way up
            pages = state.pages.map { p ->
                val own = mine.pages.firstOrNull { it.id == p.id }?.refImage
                if (p.refImage == null && LocalSession.isLocalPicture(own)) p.copy(refImage = own) else p
            },
        )
        for (op in left) op.message()?.let { st = SessionReducer.applyOp(st, it) }
        return d.copy(state = st, there = true, baseRev = rev, pending = left)
    }

    /** A picture got the path the computer gives it, in the design and in what still has to go. */
    fun uploaded(d: Design, from: String, to: String): Design = d.copy(
        state = d.state.copy(
            images = d.state.images?.map { if (it.image == from) it.copy(image = to) else it },
            pages = d.state.pages.map { if (it.refImage == from) it.copy(refImage = to) else it },
        ),
        pending = d.pending.map { o ->
            val m = o.message()
            if (m is ImageAdd && m.image.image == from) SyncOp(o.id, o.t, ImageAdd(m.image.copy(image = to))) else o
        },
    )

    /** Ops that can go before any picture is uploaded: nothing after a picture that needs one. */
    fun beforePictures(ops: List<SyncOp>): List<SyncOp> = ops.takeWhile { o -> o.message()?.let { Outbox.localPicture(it) } == null }

    /** Pictures on this phone that the computer must have before the rest can go. */
    fun toUpload(d: Design): List<String> = d.pending.mapNotNull { o -> o.message()?.let { Outbox.localPicture(it) } }.distinct()

    /** The picked option's picture, the placed pictures and references: what the design needs to show whole. */
    fun paths(s: SessionState): Set<String> {
        val out = LinkedHashSet<String>()
        for (p in s.pages) {
            p.refImage?.let { out += it }
            p.underlay?.let { u -> (u.image ?: SessionReducer.findOption(s, u.optionId)?.image)?.let { out += it } }
        }
        s.images.orEmpty().forEach { out += it.image }
        return out.filterTo(LinkedHashSet()) { Designs.safePath(it) }
    }

    /**
     * A separate copy: new ids all through, no home. The picked picture becomes a placed one, since options
     * stay with the original. [copied] gives the copy's path of a picture, or null when the phone lacks the file.
     */
    fun copyOf(d: Design, title: String, now: Long, copied: (String) -> String?): Design {
        val s = d.state
        val pageId = s.pages.associate { it.id to Designs.newId("pg") }
        val images = ArrayList<PlacedImage>()
        for (p in s.pages) {
            val to = pageId.getValue(p.id)
            val u = p.underlay ?: continue
            val path = (u.image ?: SessionReducer.findOption(s, u.optionId)?.image)?.let(copied) ?: continue
            if (u.hidden == true) continue
            images += PlacedImage(Designs.newId("im"), to, path, 500.0, 500 / p.aspect, 1000.0, 1000 / p.aspect, 0.0, -1, now)
        }
        s.images.orEmpty().forEach { i ->
            val to = pageId[i.pageId] ?: return@forEach
            copied(i.image)?.let { images += i.copy(id = Designs.newId("im"), pageId = to, image = it) }
        }
        val hidden = s.pages.flatMapTo(HashSet()) { p -> Layers.of(s, p.id).filter { it.hidden == true }.map { it.id } }
        val state = SessionState(
            id = Designs.newId("ses"), title = title, project = s.project,
            pages = s.pages.map { Page(pageId.getValue(it.id), it.aspect, it.title, it.refImage?.let(copied)) },
            currentPageId = pageId[s.currentPageId] ?: pageId.values.first(),
            strokes = s.strokes.mapNotNull { k ->
                val to = pageId[k.pageId] ?: return@mapNotNull null
                if (Layers.layerIdOf(Layers.of(s, k.pageId), k) in hidden) null else k.copy(id = Designs.newId("st"), pageId = to, layerId = null)
            },
            segments = s.segments.filter { it.final && it.text.isNotBlank() }.map { it.copy(id = LocalSession.newSegmentId()) },
            images = images.ifEmpty { null },
        )
        return Design(state, now, now)
    }
}
