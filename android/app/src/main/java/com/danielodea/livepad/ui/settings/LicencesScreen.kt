package com.danielodea.livepad.ui.settings

import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import com.danielodea.livepad.R
import com.danielodea.livepad.core.Licences
import com.danielodea.livepad.ui.kit.LpIconButton
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.theme.LP
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** What the app is made of, as on the computer's About page: a list, and a tap on a part shows its licence. */
@Composable
internal fun LicencesScreen(onBack: () -> Unit) {
    val context = LocalContext.current
    // null until read; a failure is an answer too
    val read by produceState<Result<Licences>?>(null) {
        value = withContext(Dispatchers.IO) { runCatching { context.assets.open(Licences.ASSET).bufferedReader().use { Licences.parse(it.readText())!! } } }
    }
    val place = rememberLazyListState()
    var at by rememberSaveable { mutableIntStateOf(-1) }
    val list = read?.getOrNull()
    val part = list?.parts?.getOrNull(at)
    BackHandler { if (at >= 0) at = -1 else onBack() }
    if (part != null) {
        Page(part.name, rememberLazyListState(), { at = -1 }) { licence(part, list.textOf(part)) }
    } else {
        Page(stringResource(R.string.set_licences), place, onBack) {
            if (list != null) parts(list) { at = it }
            else if (read != null) item { Dim(stringResource(R.string.set_licences_failed)) }
        }
    }
}

@Composable
private fun Page(title: String, state: LazyListState, onBack: () -> Unit, content: LazyListScope.() -> Unit) {
    Column(Modifier.fillMaxSize().background(LP.surface).safeDrawingPadding()) {
        // grows with the text: a library's name can take two lines
        Row(Modifier.fillMaxWidth().heightIn(min = LP.topBarHeight).padding(horizontal = LP.gapXs), verticalAlignment = Alignment.CenterVertically) {
            LpIconButton(LpIcons.back, stringResource(R.string.feat_back), onClick = onBack)
            Text(title, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f).padding(horizontal = LP.gapXs).semantics { heading() })
        }
        HorizontalDivider(color = LP.line)
        LazyColumn(Modifier.fillMaxSize(), state, PaddingValues(horizontal = LP.gapL, vertical = LP.gapS), horizontalAlignment = Alignment.CenterHorizontally, content = content)
    }
}

/** The width of the groups in Settings. */
@Composable
private fun Wide(content: @Composable () -> Unit) = Box(Modifier.widthIn(max = 560.dp).fillMaxWidth()) { content() }

@Composable
private fun Dim(text: String) = Wide { Text(text, style = MaterialTheme.typography.bodySmall, color = LP.textDim, modifier = Modifier.padding(vertical = LP.gapS)) }

private fun LazyListScope.parts(list: Licences, onOpen: (Int) -> Unit) {
    item { Dim(stringResource(R.string.set_licences_of_fmt, list.openSource)) }
    for ((where, parts) in list.groups) {
        item {
            val title = when (where) { "google" -> R.string.set_licences_google; "inside" -> R.string.set_licences_inside; else -> R.string.set_licences_app }
            Wide { Text(stringResource(title), style = MaterialTheme.typography.titleMedium, color = LP.text, modifier = Modifier.padding(top = LP.gapL, bottom = LP.gapS).semantics { heading() }) }
        }
        items(parts) { p ->
            Wide { Column { Line(p.name, p.about.ifEmpty { null }, modifier = Modifier.clickable(role = Role.Button) { onOpen(list.parts.indexOf(p)) }) {} } }
        }
    }
}

private fun LazyListScope.licence(part: Licences.Part, text: String?) {
    if (part.about.isNotEmpty()) item { Dim(part.about) }
    val url = part.url
    if (url != null) item {
        val context = LocalContext.current
        Wide {
            Column {
                Text(stringResource(R.string.set_licences_terms), style = MaterialTheme.typography.bodyLarge, color = LP.text, modifier = Modifier.padding(vertical = LP.gapS))
                Line(url, modifier = Modifier.clickable(role = Role.Button) { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, url.toUri())) } }) {}
            }
        }
    }
    if (text != null) items(Licences.pieces(text)) { piece ->
        Wide { Text(piece, style = MaterialTheme.typography.bodySmall, color = LP.text, modifier = Modifier.padding(bottom = LP.gapM)) }
    }
}
