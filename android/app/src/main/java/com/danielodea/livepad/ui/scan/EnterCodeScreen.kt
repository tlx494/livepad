package com.danielodea.livepad.ui.scan

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.danielodea.livepad.R
import com.danielodea.livepad.core.Pairing
import com.danielodea.livepad.net.Discovery
import com.danielodea.livepad.net.FoundComputer
import com.danielodea.livepad.net.LocalNetwork
import com.danielodea.livepad.net.PairResult
import com.danielodea.livepad.ui.kit.ListRow
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.kit.PlainScreen
import com.danielodea.livepad.ui.kit.Tabular
import com.danielodea.livepad.ui.text
import com.danielodea.livepad.ui.theme.LP
import kotlinx.coroutines.delay

private const val DIGITS = 6
/** Digits that were typed before any computer showed up wait this long, in case a second one is there. */
private const val SETTLE_MS = 700L
private const val SEARCH_MS = 6_000L

/**
 * Six digits for the computer found on this Wi-Fi; it goes by itself at the sixth. With several computers he taps
 * his, before or after typing. [pair] gets `ip:port` and the digits and gives back why it did not work.
 */
@Composable
fun EnterCodeScreen(onBack: () -> Unit, pair: suspend (host: String, code: String) -> PairResult.Failed?) {
    val context = LocalContext.current
    var digits by remember { mutableStateOf("") }
    var picked by remember { mutableStateOf<String?>(null) }
    var byAddress by remember { mutableStateOf(false) }
    var address by remember { mutableStateOf("") }
    var badAddress by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<PairResult.Failed?>(null) }
    var searched by remember { mutableStateOf(false) }
    val computers by remember { Discovery.computers(context.applicationContext) }.collectAsState(emptyList<FoundComputer>())
    val codeFocus = remember { FocusRequester() }

    LaunchedEffect(Unit) { codeFocus.requestFocus(); delay(SEARCH_MS); searched = true }

    val chosen = computers.firstOrNull { it.id == picked } ?: computers.singleOrNull()
    var go by remember { mutableStateOf<String?>(null) } // a typed address he confirmed
    val host = if (byAddress) go else chosen?.host
    LaunchedEffect(digits, host) {
        if (digits.length < DIGITS || host == null || busy) return@LaunchedEffect
        if (!byAddress && picked == null && !searched) delay(SETTLE_MS)
        busy = true
        problem = try { pair(host, digits) } finally { busy = false }
        if (problem != null) { digits = ""; go = null; codeFocus.requestFocus() }
    }
    fun confirmAddress() {
        val h = Pairing.address(address)
        badAddress = h == null
        go = h
        if (h != null && digits.length < DIGITS) codeFocus.requestFocus()
    }

    PlainScreen(stringResource(R.string.pair_enter), onBack) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = LP.gapL, vertical = LP.gapM),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            CodeBoxes(digits, !busy, codeFocus) {
                if (busy) return@CodeBoxes
                digits = it
                if (it.isNotEmpty()) problem = null
                if (it.length == DIGITS && byAddress) confirmAddress()
            }
            val failed = problem
            val (line, warn) = when {
                busy -> stringResource(R.string.pair_checking) to false
                failed != null -> failed.text() to true
                byAddress && badAddress -> stringResource(R.string.code_address_bad) to true
                !byAddress && computers.size == 1 -> stringResource(R.string.code_type_on_fmt, computers[0].name) to false
                digits.length == DIGITS && !byAddress && computers.size > 1 -> stringResource(R.string.code_pick) to false
                else -> stringResource(R.string.code_type) to false
            }
            // two lines of room, so nothing below moves when the words change
            Box(Modifier.heightIn(min = 48.dp).padding(top = LP.gapM).widthIn(max = 340.dp).semantics { liveRegion = LiveRegionMode.Polite }) {
                Text(line, color = if (warn) LP.warn else LP.textDim, style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center)
            }
            Spacer(Modifier.height(LP.gapL))
            Column(Modifier.widthIn(max = 400.dp).fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                if (byAddress) {
                    AddressField(address, { address = it; badAddress = false; go = null }) { confirmAddress() }
                } else if (computers.isEmpty()) {
                    val none = if (LocalNetwork.onWifi(context)) R.string.code_none else R.string.pair_no_wifi
                    Text(stringResource(if (searched) none else R.string.code_searching), Modifier.padding(vertical = LP.gapL),
                        color = if (searched) LP.text else LP.textDim, style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.Center)
                } else if (computers.size > 1) {
                    for (c in computers) ListRow(c.name, trailing = {
                        if (c.id == picked) Icon(painterResource(LpIcons.check), null, tint = LP.accent, modifier = Modifier.size(LP.icon))
                    }, onClick = { picked = c.id })
                }
                TextButton(onClick = { byAddress = !byAddress; go = null; problem = null; badAddress = false; if (!byAddress) codeFocus.requestFocus() }, Modifier.heightIn(min = LP.target)) {
                    Text(stringResource(if (byAddress) R.string.code_list else R.string.code_address), color = LP.textDim, style = MaterialTheme.typography.labelLarge)
                }
            }
        }
    }
}

/** Six boxes, two groups of three as on the computer, over one field, so paste and delete work as everywhere. */
@Composable
private fun CodeBoxes(digits: String, enabled: Boolean, focus: FocusRequester, onChange: (String) -> Unit) {
    var focused by remember { mutableStateOf(false) }
    val label = stringResource(R.string.code_field)
    BasicTextField(
        value = TextFieldValue(digits, TextRange(digits.length)),
        onValueChange = { v -> v.text.filter { it in '0'..'9' }.take(DIGITS).let { if (it != digits) onChange(it) } },
        // stays enabled while the computer is asked, or the keyboard would leave and come back
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Done),
        modifier = Modifier.widthIn(max = 360.dp).fillMaxWidth().focusRequester(focus).onFocusChanged { focused = it.isFocused }.semantics { contentDescription = label },
        decorationBox = {
            Row(horizontalArrangement = Arrangement.spacedBy(LP.gapS), verticalAlignment = Alignment.CenterVertically) {
                for (i in 0 until DIGITS) {
                    if (i == DIGITS / 2) Spacer(Modifier.width(LP.gapXs))
                    val here = focused && enabled && i == digits.length
                    Box(
                        Modifier.weight(1f).height(60.dp).background(LP.surface2, RoundedCornerShape(LP.thumbCorner))
                            .then(if (here) Modifier.border(2.dp, LP.accent, RoundedCornerShape(LP.thumbCorner)) else Modifier),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(digits.getOrNull(i)?.toString().orEmpty(), color = if (enabled) LP.text else LP.textDim, style = MaterialTheme.typography.headlineSmall.merge(Tabular))
                    }
                }
            }
        },
    )
}

@Composable
private fun AddressField(value: String, onChange: (String) -> Unit, onDone: () -> Unit) {
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    OutlinedTextField(
        value, onChange, singleLine = true, modifier = Modifier.fillMaxWidth().focusRequester(focus), shape = MaterialTheme.shapes.medium,
        label = { Text(stringResource(R.string.code_address_label), color = LP.textDim) },
        // an address is not words: no capital first letter, no correction
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Uri, imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { onDone() }),
        colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = LP.accent, unfocusedBorderColor = LP.line, cursorColor = LP.accent,
            focusedLabelColor = LP.textDim, unfocusedLabelColor = LP.textDim, focusedTextColor = LP.text, unfocusedTextColor = LP.text),
    )
}
