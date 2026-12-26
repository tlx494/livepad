package com.danielodea.livepad.ui.settings

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.audio.MicService
import com.danielodea.livepad.core.MicNote
import com.danielodea.livepad.core.MicRoute
import com.danielodea.livepad.core.TestSay
import com.danielodea.livepad.ui.kit.ConfirmDialog
import com.danielodea.livepad.ui.kit.LevelMeter
import com.danielodea.livepad.ui.kit.OutlineButton
import com.danielodea.livepad.ui.local.MicNotePopover
import com.danielodea.livepad.ui.theme.LP

/**
 * The mic and its test: start it and talk. The level moves, the line under the name says who listens and what it
 * hears, and the words appear as they come; the whole line stays when it is over.
 */
@Composable
internal fun MicTestLine(graph: AppGraph) {
    val context = LocalContext.current
    val test = graph.micTest
    val ui by test.ui.collectAsState()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    // a mic that was on for the design pauses for the test, and goes on after it
    var paused by remember { mutableStateOf(false) }
    fun resume() {
        if (!paused || !lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) return
        paused = false
        graph.session.micChanged(true)
        MicService.start(context)
    }
    fun start() {
        if (graph.session.mic.value.on) { paused = true; MicService.stop(context); graph.session.micChanged(false) }
        test.start()
    }
    var askMic by remember { mutableStateOf(false) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok -> if (ok) start() else graph.session.micNote(MicNote.Denied) }
    if (askMic) ConfirmDialog(
        title = stringResource(R.string.perm_mic_title),
        body = stringResource(R.string.perm_mic_body),
        confirm = stringResource(R.string.perm_allow),
        dismiss = stringResource(R.string.perm_not_now),
        onConfirm = { ask.launch(Manifest.permission.RECORD_AUDIO) },
        onDismiss = { askMic = false },
    )
    LaunchedEffect(ui.on) { if (!ui.on) resume() }
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { test.stop() }
    DisposableEffect(Unit) { onDispose { test.stop(); resume() } }

    val status = if (!ui.on) null else listOfNotNull(
        ui.by?.let { stringResource(if (it == MicRoute.COMPUTER) R.string.mic_test_computer else R.string.mic_test_phone) },
        stringResource(when (ui.say) {
            TestSay.STARTING -> R.string.mic_test_starting
            TestSay.SAY_SOMETHING -> R.string.mic_test_say
            TestSay.NOTHING_HEARD -> R.string.mic_test_nothing
            TestSay.HEARING -> R.string.mic_test_hearing
            TestSay.NO_WORDS -> R.string.mic_test_no_words
        }),
    ).joinToString(" ")
    Line(stringResource(R.string.set_mic), status) {
        Box {
            OutlineButton(stringResource(if (ui.on) R.string.set_mic_stop else R.string.set_mic_test)) {
                when {
                    ui.on -> test.stop()
                    ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED -> start()
                    else -> askMic = true
                }
            }
            MicNotePopover(graph, onStart = ::start)
        }
    }
    val words = ui.words.text
    if (ui.on || words.isNotEmpty()) Column(Modifier.fillMaxWidth().padding(bottom = LP.gapM)) {
        if (ui.on) LevelMeter(level(ui.level), LP.text, Modifier.fillMaxWidth().padding(bottom = LP.gapM))
        if (words.isNotEmpty()) Text(words, style = MaterialTheme.typography.bodyLarge, color = LP.text, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
    }
}

/** Speech lies low on the scale of a recording: the square root fills the line. */
private fun level(rms: Double) = kotlin.math.sqrt(rms.coerceIn(0.0, 1.0) * 2).toFloat()
