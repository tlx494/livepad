package com.danielodea.livepad.ui.steer

import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.tween
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.core.SteerRow
import com.danielodea.livepad.core.Steers
import com.danielodea.livepad.protocol.STEER_CHANGE
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.Slider
import com.danielodea.livepad.protocol.Steer
import com.danielodea.livepad.ui.kit.LpIconButton
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.kit.OutlineButton
import com.danielodea.livepad.ui.kit.SheetFrame
import com.danielodea.livepad.ui.theme.LP
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/*
 * Round 5 (Q), round 8 (U): the sliders under the options, at the top place of the panel (ui/sheet/PageSheet.kt).
 */

/** Whether his finger is on any slider. */
@Stable
class SteerUi(private val scope: CoroutineScope) {
    var busy by mutableStateOf(false)
        private set
    private var rest: Job? = null

    fun touch(down: Boolean) {
        rest?.cancel()
        if (down) busy = true else rest = scope.launch { delay(REST_MS); busy = false }
    }

    private companion object {
        /** He goes from one slider to the next: the names wait until he is done. */
        const val REST_MS = 1500L
    }
}

@Composable
fun rememberSteerUi(): SteerUi {
    val scope = rememberCoroutineScope()
    return remember { SteerUi(scope) }
}

/** The open page's sliders as they show now: new names wait while his finger is on them. */
@Composable
fun shownSteer(state: SessionState, ui: SteerUi): Steer {
    val now = Steers.of(state, state.currentPageId) ?: Steers.fresh(state.currentPageId)
    val was = remember { arrayOfNulls<Steer>(1) }
    return SteerRow.shown(was[0], now, ui.busy).also { was[0] = it }
}

/** Notes a finger anywhere on the sliders. */
private fun Modifier.watched(ui: SteerUi) = pointerInput(ui) {
    awaitEachGesture {
        awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        ui.touch(true)
        try {
            do { val e = awaitPointerEvent(PointerEventPass.Final) } while (e.changes.any { it.pressed })
        } finally { ui.touch(false) }
    }
}

/** Locked, the name says what the lock does. */
@Composable
private fun changeName(steer: Steer) =
    if (steer.change.locked) stringResource(R.string.steer_stays_fmt, steer.change.value) else stringResource(R.string.steer_change)

@Composable
private fun ChangeTrack(graph: AppGraph, steer: Steer, modifier: Modifier) {
    val title = changeName(steer)
    SteerTrack(
        stringResource(R.string.steer_low), stringResource(R.string.steer_high), title,
        steer.change.value, steer.change.auto, steer.change.locked,
        onSet = { graph.session.steerChange(it) }, onReset = { graph.session.steerReset(STEER_CHANGE) },
        modifier = modifier, title = title,
    )
}

@Composable
private fun LockButton(graph: AppGraph, id: String, name: String, locked: Boolean) {
    val context = androidx.compose.ui.platform.LocalContext.current
    LpIconButton(if (locked) LpIcons.lock else LpIcons.lockOpen, stringResource(if (locked) R.string.steer_unlock_fmt else R.string.steer_lock_fmt, name),
        tint = if (locked) LP.text else LP.textDim, small = true) {
        if (!locked) android.widget.Toast.makeText(context, R.string.steer_kept, android.widget.Toast.LENGTH_SHORT).show()
        graph.session.steerLock(id, !locked)
    }
}

/** "How much to change", then the mood sliders: what the panel's top place adds to the options. */
@Composable
fun SteerSliders(graph: AppGraph, steer: Steer, ui: SteerUi) {
    var more by remember { mutableStateOf(false) }
    // the words and the lines of the sliders start on the screen's 16 dp edge; their rings reach past it
    Column(Modifier.fillMaxWidth().watched(ui).animateContentSize(tween(LP.SHEET_MS, easing = LP.ease)).padding(start = 6.dp, end = LP.gapXs, top = LP.gapS, bottom = LP.gapS)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            ChangeTrack(graph, steer, Modifier.weight(1f))
            LockButton(graph, STEER_CHANGE, stringResource(R.string.steer_change), steer.change.locked)
        }
        if (steer.sliders.isEmpty()) Text(stringResource(R.string.steer_empty), style = MaterialTheme.typography.bodyMedium, color = LP.textDim,
            modifier = Modifier.padding(start = 10.dp, end = LP.gapM, top = LP.gapS))
        // by place, so that a slider that gives way fades into the next one where it stands
        steer.sliders.forEachIndexed { i, s -> key(i) { MoodRow(graph, s) } }
        Box(
            Modifier.clip(CircleShape).clickable(role = Role.Button) { more = true }.heightIn(min = LP.target).padding(start = 10.dp, end = LP.gapL),
            contentAlignment = Alignment.CenterStart,
        ) { Text(stringResource(R.string.steer_more), style = MaterialTheme.typography.labelLarge, color = LP.text) }
    }
    if (more) MoreSliders(graph, steer) { more = false }
}

@Composable
private fun MoodRow(graph: AppGraph, s: Slider) {
    val name = pair(s.low, s.high)
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        SteerTrack(SteerRow.word(s.low), SteerRow.word(s.high), name, s.value, s.read, s.locked, onSet = { graph.session.steerSlider(s.id, it) },
            onReset = { graph.session.steerReset(s.id) }, modifier = Modifier.weight(1f))
        LockButton(graph, s.id, name, s.locked)
    }
}

@Composable
private fun pair(low: String, high: String) = stringResource(R.string.steer_name_fmt, SteerRow.word(low), high.lowercase())

/** Which sliders show, and one in his own words. */
@Composable
private fun MoreSliders(graph: AppGraph, steer: Steer, onDismiss: () -> Unit) {
    var own by remember { mutableStateOf("") }
    val room = SteerRow.room(steer.sliders)
    fun add() {
        if (own.isBlank()) return
        graph.session.steerCustom(own.trim())
        own = ""
        onDismiss()
    }
    SheetFrame(stringResource(R.string.steer_title), onDismiss) {
        Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
            for (s in steer.sliders) Choice(pair(s.low, s.high), on = true, enabled = !s.locked) { graph.session.steerRemove(s.id) }
            for (m in steer.menu) Choice(pair(m.low, m.high), on = false, enabled = !room.full || room.replace != null) {
                graph.session.steerUse(m.id, room.replace)
            }
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = LP.gapL, vertical = LP.gapM), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(LP.gapS)) {
            val hint = stringResource(R.string.steer_own_label)
            OutlinedTextField(
                own, { own = it.take(OWN_MAX) }, singleLine = true, shape = RoundedCornerShape(LP.corner),
                placeholder = { Text(stringResource(R.string.steer_own), color = LP.textDim, maxLines = 1) },
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { add() }),
                modifier = Modifier.weight(1f).semantics { contentDescription = hint },
            )
            OutlineButton(stringResource(R.string.steer_add), enabled = own.isNotBlank()) { add() }
        }
    }
}

private const val OWN_MAX = 80

@Composable
private fun Choice(name: String, on: Boolean, enabled: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = LP.target).clickable(enabled = enabled, role = Role.Checkbox, onClick = onClick)
            .semantics { toggleableState = if (on) ToggleableState.On else ToggleableState.Off }.padding(horizontal = LP.gapL),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(LP.gapM),
    ) {
        Box(Modifier.size(20.dp)) { if (on) Icon(painterResource(LpIcons.check), null, tint = if (enabled) LP.text else LP.textDim, modifier = Modifier.size(20.dp)) }
        Text(name, style = MaterialTheme.typography.bodyLarge, color = if (enabled) LP.text else LP.textDim)
    }
}
