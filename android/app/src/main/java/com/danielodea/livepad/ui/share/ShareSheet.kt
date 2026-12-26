package com.danielodea.livepad.ui.share

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.MediaStore
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.ui.ToolChip
import com.danielodea.livepad.core.ExportName
import com.danielodea.livepad.net.Api
import com.danielodea.livepad.ui.theme.LP
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.time.LocalDateTime

/** Export the current page as PNG (everything, ink only, picture only): share it or save it to Pictures/LivePad. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ShareSheet(graph: AppGraph, onClose: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val state by graph.session.state.collectAsState()
    var layers by remember { mutableStateOf("all") }
    var status by remember { mutableStateOf<Int?>(null) }
    var busy by remember { mutableStateOf(false) }
    val chooserTitle = stringResource(R.string.share_chooser)

    fun run(save: Boolean) {
        val st = state ?: return
        val pageNo = st.pages.indexOfFirst { it.id == st.currentPageId } + 1
        val name = ExportName.of(st.title, pageNo, layers, LocalDateTime.now())
        busy = true; status = R.string.share_working
        scope.launch {
            when (val r = graph.api.exportPng(st.id, st.currentPageId, layers)) {
                is Api.Result.Ok -> {
                    if (save) {
                        val ok = withContext(Dispatchers.IO) { saveToPictures(context, name, r.value) }
                        status = if (ok) R.string.share_saved else R.string.share_save_failed
                    } else {
                        val uri = withContext(Dispatchers.IO) { cacheFile(context, name, r.value) }
                        status = null
                        val send = Intent(Intent.ACTION_SEND).setType("image/png").putExtra(Intent.EXTRA_STREAM, uri)
                            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        context.startActivity(Intent.createChooser(send, chooserTitle))
                    }
                }
                else -> status = R.string.share_failed
            }
            busy = false
        }
    }

    ModalBottomSheet(onDismissRequest = onClose, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = LP.surface2, shape = com.danielodea.livepad.ui.share.SheetShape) {
        Column(Modifier.navigationBarsPadding().padding(horizontal = 16.dp).padding(bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(LP.gapM)) {
            Text(stringResource(R.string.feat_share), style = MaterialTheme.typography.titleMedium, color = LP.ink)
            Row(horizontalArrangement = Arrangement.spacedBy(LP.gapS)) {
                for ((key, label) in listOf("all" to R.string.share_all, "ink" to R.string.share_ink, "image" to R.string.share_image)) {
                    ToolChip(stringResource(label), selected = layers == key, onClick = { layers = key })
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(LP.gapM)) {
                OutlinedButton(onClick = { run(save = false) }, enabled = !busy && state != null) { Text(stringResource(R.string.share_send), color = LP.ink) }
                OutlinedButton(onClick = { run(save = true) }, enabled = !busy && state != null) { Text(stringResource(R.string.share_save), color = LP.ink) }
            }
            // One line kept for the status, so the buttons never move.
            Text(status?.let { stringResource(it) } ?: "", style = MaterialTheme.typography.bodySmall,
                color = if (status == R.string.share_failed || status == R.string.share_save_failed) LP.warn else LP.inkDim, modifier = Modifier.fillMaxWidth().heightIn(min = 20.dp))
        }
    }
}

/** Writes the PNG to the app cache and returns a content URI the share sheet can read. */
fun cacheFile(context: Context, name: String, bytes: ByteArray): Uri {
    val dir = File(context.cacheDir, "exports").apply { mkdirs() }
    dir.listFiles()?.forEach { it.delete() }
    val f = File(dir, name).apply { writeBytes(bytes) }
    return FileProvider.getUriForFile(context, context.packageName + ".files", f)
}

/** Saves the PNG to Pictures/LivePad through MediaStore (no permission needed). */
fun saveToPictures(context: Context, name: String, bytes: ByteArray): Boolean {
    val values = ContentValues().apply {
        put(MediaStore.Images.Media.DISPLAY_NAME, name)
        put(MediaStore.Images.Media.MIME_TYPE, "image/png")
        put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/LivePad")
        put(MediaStore.Images.Media.IS_PENDING, 1)
    }
    val resolver = context.contentResolver
    val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return false
    return try {
        resolver.openOutputStream(uri)?.use { it.write(bytes) } ?: return false
        values.clear(); values.put(MediaStore.Images.Media.IS_PENDING, 0)
        resolver.update(uri, values, null, null)
        true
    } catch (e: Exception) {
        resolver.delete(uri, null, null)
        false
    }
}
