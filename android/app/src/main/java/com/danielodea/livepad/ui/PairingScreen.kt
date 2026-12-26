package com.danielodea.livepad.ui

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.core.PairLink
import com.danielodea.livepad.net.LocalNetwork
import com.danielodea.livepad.net.PairApi
import com.danielodea.livepad.net.PairProblem
import com.danielodea.livepad.net.PairResult
import com.danielodea.livepad.ui.kit.ChoiceTile
import com.danielodea.livepad.ui.kit.ConfirmDialog
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.kit.OutlineButton
import com.danielodea.livepad.ui.kit.PlainScreen
import com.danielodea.livepad.ui.scan.EnterCodeScreen
import com.danielodea.livepad.ui.scan.ScanScreen
import com.danielodea.livepad.ui.theme.LP
import kotlinx.coroutines.launch

private enum class Step { CHOICE, SCAN, CODE }

/**
 * Pairing: scan the computer's code, or type its six digits. A pairing is kept only once the computer has taken
 * it. Each way asks for the local network first (Android 17), since without it no computer can be reached.
 */
@Composable
fun PairingScreen(graph: AppGraph, onClose: () -> Unit = {}) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val api = remember { PairApi(graph.client.http) }
    var step by remember { mutableStateOf(Step.CHOICE) }
    var problem by remember { mutableStateOf<PairResult.Failed?>(null) }

    fun go(to: Step) { problem = null; step = to }
    var wanted by remember { mutableStateOf({}) }
    var askNetworkDialog by remember { mutableStateOf(false) }
    val askNetwork = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (ok) wanted() else problem = PairResult.Failed(PairProblem.NETWORK_DENIED)
    }
    /** On the network, once the phone allows it. */
    fun allowed(then: () -> Unit) {
        wanted = then
        if (LocalNetwork.mustAsk(context)) askNetworkDialog = true else then()
    }
    fun choose(to: Step) = allowed { go(to) }
    if (askNetworkDialog) ConfirmDialog(
        title = stringResource(R.string.perm_network_title),
        body = stringResource(R.string.perm_network_body),
        confirm = stringResource(R.string.perm_allow),
        dismiss = stringResource(R.string.perm_not_now),
        onConfirm = { askNetwork.launch(LocalNetwork.PERMISSION) },
        onDismiss = { askNetworkDialog = false },
    )

    /** Keeps a pairing the computer took, else gives back why not. */
    suspend fun settle(r: PairResult): PairResult.Failed? = when (r) {
        is PairResult.Ok -> { graph.settings.setPairing(r.pairing); onClose(); null }
        is PairResult.Failed -> if (r.why == PairProblem.UNREACHABLE && !LocalNetwork.onWifi(context)) PairResult.Failed(PairProblem.NO_WIFI) else r
    }
    val phone = Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME) ?: android.os.Build.MODEL
    fun scanned(l: PairLink) = scope.launch {
        settle(api.withLink(l, phone))?.let { step = Step.CHOICE; problem = it }
    }

    // a link from outside: any web page can hold one, and its computer would get the designs and the sound
    val link by graph.actions.pairLink.collectAsState()
    link?.let { l ->
        ConfirmDialog(
            title = stringResource(R.string.pair_link_title_fmt, l.called),
            body = stringResource(R.string.pair_link_body_fmt, l.host),
            confirm = stringResource(R.string.set_pair),
            dismiss = stringResource(R.string.feat_cancel),
            onConfirm = { allowed { scanned(l) } },
            onDismiss = { graph.actions.pairLink.value = null },
        )
    }

    when (step) {
        Step.CHOICE -> Choice(problem, onBack = onClose, onScan = { choose(Step.SCAN) }, onCode = { choose(Step.CODE) })
        Step.SCAN -> { BackHandler { go(Step.CHOICE) }; ScanScreen(onBack = { go(Step.CHOICE) }, onEnterCode = { go(Step.CODE) }, onFound = { scanned(it) }) }
        Step.CODE -> {
            BackHandler { go(Step.CHOICE) }
            EnterCodeScreen(onBack = { go(Step.CHOICE) }) { host, code ->
                settle(api.withCode(host, code, phone))
            }
        }
    }
}

@Composable
private fun Choice(problem: PairResult.Failed?, onBack: () -> Unit, onScan: () -> Unit, onCode: () -> Unit) {
    PlainScreen(stringResource(R.string.pair_title), onBack) {
        BoxWithConstraints(Modifier.fillMaxSize().padding(LP.gapL), contentAlignment = Alignment.Center) {
            val (w, h) = maxWidth to maxHeight
            val wide = w > h
            val tiles: @Composable (Dp) -> Unit = { side ->
                ChoiceTile(LpIcons.scan, stringResource(R.string.pair_scan), side, onScan)
                ChoiceTile(LpIcons.dialpad, stringResource(R.string.pair_enter), side, onCode)
            }
            // the line under the tiles has its room from the start, so the tiles never move when it changes
            val below = if (wide) 56.dp else 120.dp
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(LP.gapL)) {
                if (wide) {
                    val side = minOf(h - below - LP.gapL, (w - LP.gapL) / 2, 220.dp)
                    Row(horizontalArrangement = Arrangement.spacedBy(LP.gapL)) { tiles(side) }
                    Row(Modifier.heightIn(min = below), horizontalArrangement = Arrangement.spacedBy(LP.gapL), verticalAlignment = Alignment.CenterVertically) { Below(problem) }
                } else {
                    val side = minOf((h - below - LP.gapL * 2) / 2, w, 220.dp)
                    Column(verticalArrangement = Arrangement.spacedBy(LP.gapL)) { tiles(side) }
                    Column(Modifier.heightIn(min = below), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(LP.gapS)) { Below(problem) }
                }
            }
        }
    }
}

/** Where the code is, or why the last try did not pair. */
@Composable
private fun Below(problem: PairResult.Failed?) {
    val context = LocalContext.current
    if (problem == null) Line(stringResource(R.string.pair_where), warn = false) else Line(problem.text(), warn = true)
    if (problem?.why == PairProblem.NETWORK_DENIED) OutlineButton(stringResource(R.string.pair_open_settings)) { context.startActivity(appSettings(context.packageName)) }
}

@Composable
private fun Line(text: String, warn: Boolean) {
    Box(Modifier.widthIn(max = 320.dp).semantics { liveRegion = LiveRegionMode.Polite }) {
        Text(text, color = if (warn) LP.warn else LP.textDim, style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center)
    }
}

fun appSettings(packageName: String): Intent =
    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null))

@Composable
fun PairResult.Failed.text(): String = when (why) {
    PairProblem.NETWORK_DENIED -> stringResource(R.string.pair_network_denied)
    PairProblem.NO_WIFI -> stringResource(R.string.pair_no_wifi)
    PairProblem.UNREACHABLE -> stringResource(R.string.pair_unreachable)
    PairProblem.NOT_LIVEPAD -> stringResource(R.string.pair_not_livepad)
    PairProblem.OUTDATED -> stringResource(R.string.pair_outdated)
    PairProblem.WRONG_CODE -> stringResource(R.string.pair_wrong_code)
    PairProblem.WAIT -> stringResource(R.string.pair_wait_fmt, waitS)
    PairProblem.REFUSED -> stringResource(R.string.pair_refused)
}
