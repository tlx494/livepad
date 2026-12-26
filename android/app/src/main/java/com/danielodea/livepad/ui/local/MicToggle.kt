package com.danielodea.livepad.ui.local

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.core.content.ContextCompat
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.Need
import com.danielodea.livepad.R
import com.danielodea.livepad.audio.MicService
import com.danielodea.livepad.audio.PhoneSpeech
import com.danielodea.livepad.core.MicNote
import com.danielodea.livepad.core.MicRoute
import com.danielodea.livepad.ui.kit.ConfirmDialog
import com.danielodea.livepad.ui.kit.OutlineButton
import java.util.Locale

/** Turns the mic on and off, asking for the permission on the first tap. What stops it shows in [MicNotePopover]. */
@Composable
fun rememberMicToggle(graph: AppGraph): () -> Unit {
    val context = LocalContext.current
    val session = graph.session
    fun start() { session.micChanged(true); MicService.start(context) }
    var askMic by remember { mutableStateOf(false) }
    val needsNotify = Build.VERSION.SDK_INT >= 33 &&
        ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    // only once the mic is allowed: its notification is nothing to ask about when it is not
    val notify = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (!ok) { session.micNote(MicNote.Denied); return@rememberLauncherForActivityResult }
        start()
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) notify.launch(Manifest.permission.POST_NOTIFICATIONS)
    }
    if (askMic) ConfirmDialog(
        title = stringResource(R.string.perm_mic_title),
        body = stringResource(if (needsNotify) R.string.perm_mic_body_notify else R.string.perm_mic_body),
        confirm = stringResource(R.string.perm_allow),
        dismiss = stringResource(R.string.perm_not_now),
        onConfirm = { launcher.launch(Manifest.permission.RECORD_AUDIO) },
        onDismiss = { askMic = false },
    )
    return {
        when {
            session.mic.value.on -> { MicService.stop(context); session.micChanged(false) }
            session.micRoute.value == MicRoute.PHONE && !PhoneSpeech.available(context) -> {
                session.needed(Need.SPEECH)
                session.micNote(MicNote.NoRecogniser)
            }
            ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED -> start()
            else -> askMic = true
        }
    }
}

/** False when a tap on the mic can only explain: no computer that listens, and no recogniser on this phone. */
@Composable
fun micUsable(graph: AppGraph): Boolean {
    val context = LocalContext.current
    val route by graph.session.micRoute.collectAsState()
    val phone = remember { PhoneSpeech.available(context) }
    return route == MicRoute.COMPUTER || phone
}

/** Why the mic is not listening, on the control that was tapped, with the way on. Nothing while there is no note. */
@Composable
fun MicNotePopover(graph: AppGraph, onStart: () -> Unit) {
    val context = LocalContext.current
    val session = graph.session
    val mic by session.mic.collectAsState()
    val note = mic.note ?: return
    val close = { session.micNote(null) }
    fun name(tag: String) = Locale.forLanguageTag(tag.replace('_', '-')).getDisplayName(Locale.getDefault())
    fun download(tag: String) = PhoneSpeech.download(context.applicationContext, tag) { session.micNote(it) }
    when (note) {
        MicNote.Denied -> NotePopover(stringResource(R.string.mic_denied), close, alignEnd = true) {
            OutlineButton(stringResource(R.string.mic_open_settings), accent = true) {
                close()
                context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
            }
        }
        MicNote.NoRecogniser ->
            if (LocalPaired.current) NotePopover(stringResource(R.string.mic_no_recogniser_paired), close, alignEnd = true)
            else NeedsComputerPopover(graph, R.string.mic_no_recogniser, alignEnd = true, onDismiss = close)
        is MicNote.PackMissing -> NotePopover(stringResource(R.string.mic_pack_missing, name(note.language)), close, alignEnd = true) {
            OutlineButton(stringResource(R.string.mic_pack_download), accent = true) { download(note.language) }
        }
        is MicNote.PackLoading -> NotePopover(
            note.percent?.let { stringResource(R.string.mic_pack_loading_fmt, name(note.language), it) }
                ?: stringResource(R.string.mic_pack_loading, name(note.language)), close, alignEnd = true,
        )
        is MicNote.PackScheduled -> NotePopover(stringResource(R.string.mic_pack_scheduled, name(note.language)), close, alignEnd = true)
        is MicNote.PackReady -> NotePopover(stringResource(R.string.mic_pack_ready, name(note.language)), close, alignEnd = true) {
            OutlineButton(stringResource(R.string.mic_start), accent = true) { close(); onStart() }
        }
        is MicNote.PackFailed -> NotePopover(stringResource(R.string.mic_pack_failed, name(note.language)), close, alignEnd = true) {
            OutlineButton(stringResource(R.string.feat_retry), accent = true) { download(note.language) }
        }
        MicNote.Doubled -> NotePopover(stringResource(R.string.mic_doubled), close, alignEnd = true) {}
        MicNote.Idle -> NotePopover(stringResource(R.string.mic_idle), close, alignEnd = true) {}
        is MicNote.Stopped -> NotePopover(stringResource(R.string.mic_stopped_fmt, note.code), close, alignEnd = true) {
            OutlineButton(stringResource(R.string.feat_retry), accent = true) { close(); onStart() }
        }
    }
}
