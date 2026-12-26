package com.danielodea.livepad.ui.settings

import android.text.format.Formatter
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.core.Edge
import com.danielodea.livepad.core.PenButton
import com.danielodea.livepad.core.Pressure
import com.danielodea.livepad.core.ServerPrefs
import com.danielodea.livepad.data.AppSettings
import com.danielodea.livepad.data.ThemeMode
import com.danielodea.livepad.net.Api
import com.danielodea.livepad.net.ConnState
import com.danielodea.livepad.ui.kit.ConfirmDialog
import com.danielodea.livepad.ui.kit.LpIconButton
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.kit.LpMenu
import com.danielodea.livepad.ui.kit.MenuItem
import com.danielodea.livepad.ui.kit.OutlineButton
import com.danielodea.livepad.ui.kit.Readout
import com.danielodea.livepad.ui.theme.LP
import androidx.compose.runtime.mutableIntStateOf
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.danielodea.livepad.review.ReviewDesk
import com.danielodea.livepad.ui.review.rememberAllowOpening
import android.content.Intent
import androidx.compose.foundation.clickable
import androidx.compose.ui.semantics.Role
import androidx.core.net.toUri
import com.danielodea.livepad.BuildConfig
import com.danielodea.livepad.core.GpuRule
import com.danielodea.livepad.core.UpdateRule
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.Locale

/** Settings, in the same five groups as on the computer: Drawing, Pictures, Speech, Computers, App. */
@Composable
fun SettingsScreen(graph: AppGraph, settings: AppSettings, onClose: () -> Unit) {
    val paired = settings.pairing != null
    val computer = if (paired) rememberComputerPrefs(graph) else null
    val place = rememberScrollState()
    var licences by rememberSaveable { mutableStateOf(false) }
    if (licences) return LicencesScreen { licences = false }
    Column(Modifier.fillMaxSize().background(LP.surface).safeDrawingPadding()) {
        Row(Modifier.fillMaxWidth().height(LP.topBarHeight).padding(horizontal = LP.gapXs), verticalAlignment = Alignment.CenterVertically) {
            LpIconButton(LpIcons.back, stringResource(R.string.feat_back), onClick = onClose)
            Text(stringResource(R.string.feat_settings), style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(start = LP.gapXs))
        }
        HorizontalDivider(color = LP.line)
        Column(Modifier.fillMaxSize().verticalScroll(place).padding(horizontal = LP.gapL, vertical = LP.gapS), horizontalAlignment = Alignment.CenterHorizontally) {
            Group(R.string.set_drawing) { Drawing(graph, settings, computer) }
            if (computer != null) Group(R.string.set_pictures) { Pictures(graph, computer) }
            Group(R.string.set_speech) { Speech(graph, settings, computer) }
            Group(R.string.set_computers) { Computers(graph, settings, onClose) }
            Group(R.string.set_app) { App(graph, settings) { licences = true } }
        }
    }
}

@Composable
private fun Drawing(graph: AppGraph, settings: AppSettings, computer: ComputerPrefs?) {
    val scope = rememberCoroutineScope()
    ChoiceLine(stringResource(R.string.set_finger), listOf(true to stringResource(R.string.set_finger_draws), false to stringResource(R.string.set_finger_moves)), settings.fingerDraw) {
        scope.launch { graph.settings.setFingerDraw(it) }
    }
    ChoiceLine(
        stringResource(R.string.set_pen_button),
        listOf(PenButton.ERASE to stringResource(R.string.set_pen_erase), PenButton.EXAMINE to stringResource(R.string.tool_examine), PenButton.NOTHING to stringResource(R.string.set_pen_nothing)),
        settings.penButton,
    ) { scope.launch { graph.settings.setPenButton(it) } }
    ChoiceLine(
        stringResource(R.string.set_pressure),
        listOf(Pressure.LIGHT to stringResource(R.string.set_pressure_light), Pressure.NORMAL to stringResource(R.string.set_pressure_normal), Pressure.FIRM to stringResource(R.string.set_pressure_firm)),
        settings.pressure,
    ) { scope.launch { graph.settings.setPressure(it) } }
    if (computer != null) PenPause(computer)
    ChoiceLine(stringResource(R.string.set_strip_portrait), listOf(Edge.TOP to stringResource(R.string.set_top), Edge.BOTTOM to stringResource(R.string.set_bottom)), settings.strip.portrait) {
        scope.launch { graph.settings.setStrip(settings.strip.copy(portrait = it)) }
    }
    ChoiceLine(stringResource(R.string.set_strip_landscape), listOf(Edge.LEFT to stringResource(R.string.set_left), Edge.RIGHT to stringResource(R.string.set_right)), settings.strip.landscape) {
        scope.launch { graph.settings.setStrip(settings.strip.copy(landscape = it)) }
    }
    SwitchLine(stringResource(R.string.set_keep_on), null, settings.keepOn) { scope.launch { graph.settings.setKeepOn(it) } }
}

/** The computer's own settings (`GET`/`PUT /api/settings`). Dimmed until they are here, so the page keeps its shape. */
internal class ComputerPrefs(val prefs: ServerPrefs?, val missing: Boolean, val put: (ServerPrefs.() -> ServerPrefs) -> Unit) {
    val on get() = prefs != null
    val shown get() = prefs ?: ServerPrefs()
}

@Composable
private fun rememberComputerPrefs(graph: AppGraph): ComputerPrefs {
    val scope = rememberCoroutineScope()
    var prefs by remember { mutableStateOf<ServerPrefs?>(null) }
    var asked by remember { mutableStateOf(false) }
    // again when the computer comes back while this is open
    val conn by graph.client.conn.collectAsState()
    LaunchedEffect(conn) {
        if (prefs == null) (graph.api.settings() as? Api.Result.Ok)?.let { prefs = ServerPrefs.from(it.value) }
        asked = true
    }
    return ComputerPrefs(prefs, asked && prefs == null) { change ->
        prefs?.let { p ->
            prefs = p.change()
            scope.launch { prefs = (graph.api.putSettings(p.change().diff(p)) as? Api.Result.Ok)?.let { ServerPrefs.from(it.value) } ?: p }
        }
    }
}

/** A number of the computer's on a slider: follows the finger here, and goes to the computer when he lets go. */
@Composable
private fun NumberLine(label: String, hint: String?, value: Float, range: ClosedFloatingPointRange<Float>, steps: Int, enabled: Boolean, shown: @Composable (Float) -> String, onSet: (Float) -> Unit) {
    var at by remember(value) { mutableFloatStateOf(value) }
    SliderLine(label, hint, shown(at), at, range, steps, enabled, { at = it }, { onSet(at) })
}

@Composable
private fun PenPause(c: ComputerPrefs) =
    NumberLine(stringResource(R.string.set_pen_pause), null, c.shown.penIdleMs.toFloat(), 600f..2500f, 18, c.on, { stringResource(R.string.set_seconds_fmt, it / 1000f) }) {
        c.put { copy(penIdleMs = Math.round(it / 100) * 100) }
    }

@Composable
private fun Pictures(graph: AppGraph, c: ComputerPrefs) {
    val state by graph.session.state.collectAsState()
    val budget = state?.budget
    if (c.missing) Text(stringResource(R.string.set_server_offline), style = MaterialTheme.typography.bodySmall, color = LP.textDim, modifier = Modifier.padding(bottom = LP.gapS))
    ChoiceLine(stringResource(R.string.set_options), listOf(2 to "2", 3 to "3", 4 to "4"), c.shown.options, c.on) { n -> c.put { copy(options = n) } }
    val aud: @Composable (Float) -> String = { Readout.aud(Math.round(it).toDouble()) }
    @Composable fun spent(x: Double?) = x?.takeIf { it >= 0.005 }?.let { stringResource(R.string.set_spent_fmt, Readout.aud(it)) }
    NumberLine(stringResource(R.string.set_cap_session), spent(budget?.sessionAud), c.shown.capSessionAud.toFloat(), 1f..20f, 18, c.on, aud) { c.put { copy(capSessionAud = Math.round(it).toDouble()) } }
    NumberLine(stringResource(R.string.set_cap_day), spent(budget?.dayAud), c.shown.capDayAud.toFloat(), 1f..20f, 18, c.on, aud) { c.put { copy(capDayAud = Math.round(it).toDouble()) } }
    if (GpuRule.settings(state)) {
        SwitchLine(stringResource(R.string.set_warm), null, c.shown.warmOnOpen, c.on) { v -> c.put { copy(warmOnOpen = v) } }
        SwitchLine(stringResource(R.string.set_second_gpu), stringResource(R.string.set_second_gpu_hint), c.shown.secondGpu, c.on) { v -> c.put { copy(secondGpu = v) } }
    }
}

@Composable
private fun Speech(graph: AppGraph, settings: AppSettings, c: ComputerPrefs?) {
    val scope = rememberCoroutineScope()
    MicTestLine(graph)
    var open by remember { mutableStateOf(false) }
    val own = stringResource(R.string.set_language_own)
    fun name(tag: String?) = tag?.let { Locale.forLanguageTag(it).getDisplayName(Locale.getDefault()) } ?: own
    Box {
        OpenLine(stringResource(R.string.set_language), name(settings.speechLanguage)) { open = true }
        Box(Modifier.align(Alignment.BottomEnd)) {
            LpMenu(LANGUAGES.map { tag -> MenuItem(if (tag == settings.speechLanguage) LpIcons.check else null, name(tag)) { scope.launch { graph.settings.setSpeechLanguage(tag) } } }, { open = false }, open)
        }
    }
    if (c != null) SwitchLine(stringResource(R.string.set_speech_cleanup), stringResource(R.string.set_speech_cleanup_hint), c.shown.speechCleanup, c.on) { v -> c.put { copy(speechCleanup = v) } }
}

/** What the phone listens for by itself; null follows the phone. */
private val LANGUAGES = listOf(null, "en-AU", "en-GB", "en-US")

@Composable
private fun Computers(graph: AppGraph, settings: AppSettings, onClose: () -> Unit) {
    var forget by remember { mutableStateOf(false) }
    val conn by graph.client.conn.collectAsState()
    val p = settings.pairing
    if (p == null) Line(stringResource(R.string.set_none_paired)) { OutlineButton(stringResource(R.string.set_pair)) { graph.actions.openPairing() } }
    else Line(p.name ?: p.host, stringResource(if (conn == ConnState.CONNECTED) R.string.set_connected else R.string.set_not_connected)) {
        OutlineButton(stringResource(R.string.set_forget)) { forget = true }
    }
    if (forget) ConfirmDialog(
        title = stringResource(R.string.set_forget_title), body = stringResource(R.string.local_forget_body), confirm = stringResource(R.string.set_forget), dismiss = stringResource(R.string.feat_cancel), destructive = true,
        // the app scope: this screen's scope is cancelled when onClose removes it, which dropped the forget
        onConfirm = { graph.scope.launch { graph.settings.setPairing(null) }; onClose() },
        onDismiss = { forget = false },
    )
}

/** Whether pictures from the AI may open LivePad (round 7), with the way to Android's own switches for it. */
@Composable
private fun OpensByItself() {
    val context = LocalContext.current
    // he comes back from the system's page: look again
    var looked by remember { mutableIntStateOf(0) }
    LifecycleResumeEffect(Unit) { looked++; onPauseOrDispose { } }
    val ready = remember(looked) { ReviewDesk.mayNotify(context) && ReviewDesk.nextSetting(context) == null }
    val allow = rememberAllowOpening { looked++ }
    Line(stringResource(R.string.set_opens), stringResource(if (ready) R.string.set_opens_on else R.string.set_opens_off)) {
        if (ready) Value(stringResource(R.string.set_opens_ready)) else OutlineButton(stringResource(R.string.scan_allow_short)) { allow() }
    }
}

/** Whether he asked for the newest version himself, and what came of it. */
private enum class Asked { NOT, NOW, ANSWERED }

@Composable
private fun App(graph: AppGraph, settings: AppSettings, onLicences: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    ChoiceLine(
        stringResource(R.string.set_theme),
        listOf(ThemeMode.SYSTEM to stringResource(R.string.set_theme_system), ThemeMode.LIGHT to stringResource(R.string.set_theme_light), ThemeMode.DARK to stringResource(R.string.set_theme_dark)),
        settings.theme,
    ) { scope.launch { graph.settings.setTheme(it) } }
    if (ReviewDesk.supportsAutoOpen()) OpensByItself()
    val used by produceState<Long?>(null) { value = withContext(Dispatchers.IO) { graph.store.used() } }
    Line(stringResource(R.string.set_storage)) { Value(used?.let { Formatter.formatShortFileSize(context, it) }.orEmpty()) }
    val trashed = graph.library.items.collectAsState().value.orEmpty().count { it.deletedAt != null }
    if (trashed > 0) OpenLine(stringResource(R.string.gallery_trash), pluralStringResource(R.plurals.set_trash, trashed, trashed)) { graph.actions.openTrash() }
    val app = remember { runCatching { context.packageManager.getPackageInfo(context.packageName, 0).versionName }.getOrNull().orEmpty() }
    val server by produceState<String?>(null) { value = (graph.api.serverVersion() as? Api.Result.Ok)?.value?.takeIf { it != "?" } }
    // looked at once a day while Settings is open, or by a tap; a page that does not answer is not his concern
    var asked by remember { mutableStateOf(Asked.NOT) }
    suspend fun look() { graph.settings.setLatest(graph.updates.newest().also { if (it != null && asked == Asked.NOW) asked = Asked.ANSWERED }, System.currentTimeMillis()); if (asked == Asked.NOW) asked = Asked.NOT }
    LaunchedEffect(Unit) { if (UpdateRule.due(System.currentTimeMillis(), settings.latestAt)) look() }
    val newer = UpdateRule.newer(settings.latest, BuildConfig.VERSION_CODE)
    val hint = when {
        asked == Asked.NOW -> stringResource(R.string.set_version_looking)
        asked == Asked.ANSWERED && newer == null -> stringResource(R.string.set_version_newest)
        else -> server?.let { stringResource(R.string.set_server_version_fmt, it) }
    }
    Line(stringResource(R.string.set_version), hint, modifier = Modifier.clickable(onClickLabel = stringResource(R.string.set_version_look), role = Role.Button) {
        if (asked != Asked.NOW) { asked = Asked.NOW; scope.launch { look() } }
    }) { Value(app) }
    if (newer != null) Line(stringResource(R.string.set_version_newer_fmt, newer.versionName), modifier = Modifier.clickable(role = Role.Button) {
        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, UpdateRule.page(newer).toUri())) }
    }) { Value(stringResource(R.string.set_version_open)) }
    OpenLine(stringResource(R.string.set_licences), "", onLicences)
}
