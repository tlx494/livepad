package com.danielodea.livepad.ui

import com.danielodea.livepad.core.Titles
import com.danielodea.livepad.protocol.SessionUpdate
import android.content.Context
import com.danielodea.livepad.R
import com.danielodea.livepad.SessionController
import com.danielodea.livepad.core.DesignMeta
import com.danielodea.livepad.core.Designs
import com.danielodea.livepad.core.Gallery
import com.danielodea.livepad.core.Home
import com.danielodea.livepad.data.DesignLibrary
import com.danielodea.livepad.net.Syncer
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.kit.MenuItem
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** One short line about what just happened, with what can be done about it. */
data class Said(val text: String, val action: String? = null, val run: (() -> Unit)? = null)

/** What the app has just done, for 8 seconds: in the lane on the canvas, at the foot of the gallery and the pages. */
class Sayer(private val scope: CoroutineScope) {
    private val _said = MutableStateFlow<Said?>(null)
    val said: StateFlow<Said?> = _said
    private var gone: Job? = null

    fun say(text: String, action: String? = null, run: (() -> Unit)? = null) {
        _said.value = Said(text, action, run)
        gone?.cancel()
        gone = scope.launch { delay(SHOWN_MS); _said.value = null }
    }

    fun close() { gone?.cancel(); _said.value = null }

    companion object { const val SHOWN_MS = 8000L }
}

/**
 * What can be done to a design and to a page: the same words, in the same order, in every menu (decision 14).
 * An entry that cannot do anything is left out.
 */
class Commands(
    private val context: Context,
    private val scope: CoroutineScope,
    private val library: DesignLibrary,
    private val session: SessionController,
    private val syncer: Syncer,
    private val sayer: Sayer,
) {
    private fun s(id: Int, vararg a: Any) = context.getString(id, *a)

    /** Off the main thread, then everything goes to its computer. */
    private fun work(f: suspend () -> Unit) = scope.launch {
        withContext(Dispatchers.IO) { f() }
        session.syncSoon()
    }

    fun rename(id: String, title: String) { if (title.isNotBlank()) work { library.rename(id, title) } }

    fun move(ids: List<String>, project: String) {
        work { ids.forEach { library.move(it, project) } }
        sayer.say(if (project.isBlank()) s(R.string.design_moved_out) else s(R.string.design_moved_fmt, project.trim()))
    }

    fun duplicate(id: String) = scope.launch {
        val made = withContext(Dispatchers.IO) {
            library.duplicate(id, { s(R.string.design_copy_fmt, it) }, library.design(id)?.home)?.let { library.design(it) }
        } ?: return@launch
        session.syncSoon()
        sayer.say(s(R.string.design_made_fmt, made.state.title), s(R.string.feat_open)) { open(made.id) }
    }

    /** A separate copy that lives on the computer this phone is paired with now. */
    fun copyTo(id: String, home: Home, thenOpen: Boolean) = scope.launch {
        val made = withContext(Dispatchers.IO) { library.duplicate(id, { it }, home) } ?: return@launch
        session.syncSoon()
        if (thenOpen) session.openDesign(made) else sayer.say(s(R.string.design_copied_fmt, nameOf(home)))
    }

    fun nameOf(home: Home?): String = home?.name?.ifBlank { null } ?: s(if (home == null) R.string.home_phone else R.string.home_computer)

    fun open(id: String, then: () -> Unit = {}) = scope.launch {
        if (session.openDesign(id)) then() else sayer.say(s(R.string.design_unreadable))
    }

    /** No question first: to the Trash, and back with Undo. */
    fun delete(ids: Collection<String>) {
        val open = session.id
        val order = Gallery.deleteOrder(ids, open)
        if (order.isEmpty()) return
        val before = library.items.value.orEmpty().mapTo(HashSet()) { it.id }
        work { order.forEach { library.trash(it) } }
        sayer.say(if (order.size == 1) s(R.string.deleted) else context.resources.getQuantityString(R.plurals.designs_deleted, order.size, order.size), s(R.string.undo)) {
            sayer.close()
            scope.launch {
                withContext(Dispatchers.IO) { order.forEach { library.restore(it) } }
                if (open != null && open in order) {
                    val stood = session.id
                    session.openDesign(open)
                    // the blank page that stood in for it has done its work
                    if (stood != null && stood !in before && library.metas().any { it.id == stood && it.empty }) withContext(Dispatchers.IO) { library.forget(stood) }
                }
                session.syncSoon()
            }
        }
    }

    fun closedThere(title: String) = sayer.say(s(R.string.closed_there_fmt, title))
    fun movingOver(m: Syncer.Moving) = sayer.say(context.resources.getQuantityString(R.plurals.moving_over, m.count, m.count, nameOf(m.computer)))

    fun restore(id: String) = work { library.restore(id) }
    fun forget(id: String) = work { library.forget(id) }

    /** The computer a design could be copied to: the paired one, when the design lives elsewhere. */
    fun copyTarget(home: Home?): Home? = syncer.computer.value?.takeIf { it.computerId != null && session.paired.value && (home == null || !home.same(it)) }

    /** [open]: the design on screen, whose menu hangs on its title. */
    fun designMenu(d: DesignMeta, open: Boolean, rename: () -> Unit, move: () -> Unit, newDesign: () -> Unit, export: () -> Unit, pages: () -> Unit, openIt: () -> Unit): List<MenuItem?> {
        val to = copyTarget(d.home)
        return listOf(
            MenuItem(LpIcons.page, s(R.string.feat_open), run = openIt).takeIf { !open },
            MenuItem(LpIcons.edit, s(R.string.feat_rename), run = rename),
            MenuItem(LpIcons.edit, s(R.string.auto_title)) { library.change(d.id, SessionUpdate(autoTitle = true)) }
                .takeIf { open && d.home != null && session.state.value?.let(Titles::follows) == false },
            MenuItem(LpIcons.newDesign, s(R.string.new_design), run = newDesign).takeIf { open },
            MenuItem(LpIcons.page, s(R.string.feat_pages), run = pages).takeIf { open },
            MenuItem(LpIcons.copy, s(R.string.duplicate)) { duplicate(d.id) },
            MenuItem(LpIcons.folder, s(R.string.move_to_project), run = move),
            to?.let { MenuItem(LpIcons.computer, s(R.string.copy_to_fmt, nameOf(it))) { copyTo(d.id, it, thenOpen = open) } },
            MenuItem(LpIcons.download, s(R.string.export), run = export).takeIf { open },
        ).filterNotNull() + null + MenuItem(LpIcons.trash, s(R.string.delete_design), danger = true) { delete(listOf(d.id)) }
    }

    fun pageMenu(st: SessionState, pageId: String, rename: () -> Unit, export: () -> Unit): List<MenuItem?> {
        val i = st.pages.indexOfFirst { it.id == pageId }
        val used = st.strokes.any { it.pageId == pageId } || st.images.orEmpty().any { it.pageId == pageId }
        val order = listOfNotNull(
            MenuItem(LpIcons.arrowLeft, s(R.string.move_earlier)) { session.movePage(pageId, i - 1) }.takeIf { i > 0 },
            MenuItem(LpIcons.arrowRight, s(R.string.move_later)) { session.movePage(pageId, i + 1) }.takeIf { i < st.pages.size - 1 },
        )
        return listOf<MenuItem?>(
            MenuItem(LpIcons.edit, s(R.string.feat_rename), run = rename),
            MenuItem(LpIcons.add, s(R.string.page_add_after)) { session.addPage(pageId) },
            MenuItem(LpIcons.copy, s(R.string.duplicate)) { session.duplicatePage(pageId) },
            null,
        ) + order + (if (order.isEmpty()) emptyList() else listOf(null)) + listOfNotNull(
            MenuItem(LpIcons.download, s(R.string.export), run = export),
            MenuItem(LpIcons.layersClear, s(R.string.feat_clear_page)) { session.clearPage(pageId) }.takeIf { used },
            MenuItem(LpIcons.trash, s(R.string.delete_page), danger = true) { deletePage(pageId) },
        )
    }

    private fun deletePage(id: String) {
        val gone = session.deletePage(id) ?: return
        sayer.say(s(R.string.deleted), s(R.string.undo)) { sayer.close(); session.restorePage(gone) }
    }

    fun pictureMenu(id: String, hand: PictureHand): List<MenuItem?> {
        val st = session.state.value ?: return emptyList()
        val im = st.images?.firstOrNull { it.id == id } ?: return emptyList()
        val pile = com.danielodea.livepad.core.Layers.shownImages(st, im.pageId)
        val at = pile.indexOfFirst { it.id == id }
        return listOfNotNull(
            MenuItem(LpIcons.copy, s(R.string.duplicate)) { hand.put(); session.duplicatePicture(id)?.let { hand.take(it.id) } },
            MenuItem(LpIcons.toFront, s(R.string.bring_forward)) { hand.put(); session.stepPicture(id, 1) }.takeIf { at in 0 until pile.size - 1 },
            MenuItem(LpIcons.toBack, s(R.string.send_back)) { hand.put(); session.stepPicture(id, -1) }.takeIf { at > 0 },
        ) + null + MenuItem(LpIcons.trash, s(R.string.feat_delete), danger = true) { hand.drop(); session.removePicture(id) }
    }

    fun daysLeft(d: DesignMeta): Int = Designs.daysLeft(d.deletedAt ?: 0L, System.currentTimeMillis())
}
