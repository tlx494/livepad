package com.danielodea.livepad.ui.share

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.view.DragEvent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.core.ImportSize
import com.danielodea.livepad.ui.kit.ChoiceTile
import com.danielodea.livepad.ui.kit.ConfirmDialog
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.kit.SheetFrame
import com.danielodea.livepad.ui.theme.LP
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File

/**
 * Pictures on their way onto a page: from the phone's photos, the camera, the clipboard, a drag or another
 * app's Share. They are read at once, as the right to read them can end with the gesture that gave it.
 */
class Incoming(private val graph: AppGraph, private val context: Context, private val scope: CoroutineScope) {
    /** Shared to LivePad: waiting for "new design" or "this page". */
    val shared = MutableStateFlow<List<ByteArray>>(emptyList())

    private suspend fun read(uris: List<Uri>): List<ByteArray> = withContext(Dispatchers.IO) {
        uris.mapNotNull { runCatching { readPicture(context, it) }.getOrNull() }
    }.also { if (it.size < uris.size) graph.sayer.say(context.getString(R.string.picture_unreadable)) }

    fun share(uris: List<Uri>) = scope.launch { shared.value = read(uris) }

    fun onPage(uris: List<Uri>, at: Pair<Double, Double>? = null, then: () -> Unit = {}) = scope.launch {
        val list = read(uris)
        then()
        place(list, at)
    }

    fun newDesign(uris: List<Uri>) = scope.launch { newDesignOf(read(uris)) }

    /** The last one stays in hand; the others lie where they landed, a step apart. */
    suspend fun place(list: List<ByteArray>, at: Pair<Double, Double>? = null) {
        graph.hand.put()
        list.forEachIndexed { i, bytes ->
            val im = graph.session.newPicture(bytes, at, i) ?: return@forEachIndexed graph.sayer.say(context.getString(R.string.picture_unreadable))
            if (i < list.lastIndex) graph.session.placePicture(im) else graph.hand.bring(im)
        }
    }

    suspend fun newDesignOf(list: List<ByteArray>) {
        if (list.isEmpty()) return
        if (graph.session.newDesign(list.first()) && list.size > 1) place(list.drop(1))
    }

    /** Something copied that is a picture. Looking at its kind does not read it. */
    fun canPaste(): Boolean = clipboard()?.primaryClipDescription?.let { d -> (0 until d.mimeTypeCount).any { d.getMimeType(it).startsWith("image/") } } == true

    fun paste(at: Pair<Double, Double>?) {
        val uris = uris(clipboard()?.primaryClip)
        if (uris.isEmpty()) graph.sayer.say(context.getString(R.string.nothing_to_paste)) else onPage(uris, at)
    }

    private fun clipboard() = context.getSystemService(ClipboardManager::class.java)

    fun drop(event: DragEvent, from: Context, at: Pair<Double, Double>): Boolean {
        val uris = uris(event.clipData)
        if (uris.isEmpty()) return false
        val grant = activity(from)?.requestDragAndDropPermissions(event)
        onPage(uris, at) { grant?.release() }
        return true
    }

    private fun uris(clip: ClipData?): List<Uri> = clip?.let { c -> (0 until c.itemCount).mapNotNull { c.getItemAt(it).uri } }.orEmpty()

    private fun activity(c: Context): Activity? = generateSequence(c) { (it as? ContextWrapper)?.baseContext }.filterIsInstance<Activity>().firstOrNull()
}

/** Opens the phone's photos, or the camera, and hands over what came back. */
class PictureSource(val photos: () -> Unit, val camera: () -> Unit)

@Composable
fun rememberPictureSource(graph: AppGraph, onPicked: (List<Uri>) -> Unit): PictureSource {
    val context = LocalContext.current
    var target by rememberSaveable { mutableStateOf<Uri?>(null) }
    var askCamera by remember { mutableStateOf(false) }
    val denied = stringResource(R.string.import_camera_denied)
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) { if (it.isNotEmpty()) onPicked(it) }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok -> if (ok) target?.let { onPicked(listOf(it)) } }
    fun shoot() { cameraTarget(context).let { target = it; camera.launch(it) } }
    // The app holds the camera permission (QR pairing), so the system camera needs it granted first.
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok -> if (ok) shoot() else graph.sayer.say(denied) }
    if (askCamera) ConfirmDialog(
        title = stringResource(R.string.perm_camera_photo_title),
        body = stringResource(R.string.perm_camera_photo_body),
        confirm = stringResource(R.string.perm_allow),
        dismiss = stringResource(R.string.perm_not_now),
        onConfirm = { ask.launch(Manifest.permission.CAMERA) },
        onDismiss = { askCamera = false },
    )
    return remember(graph) {
        PictureSource(
            photos = { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
            camera = {
                if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) shoot()
                else askCamera = true
            },
        )
    }
}

/** Large choices side by side in a sheet. */
@Composable
private fun Choices(content: @Composable () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(start = LP.gapL, end = LP.gapL, top = LP.gapS, bottom = LP.gapXl),
        horizontalArrangement = Arrangement.spacedBy(LP.gapM, Alignment.CenterHorizontally),
    ) { content() }
}

private val TILE = 112.dp

/** Insert picture: from the phone's photos or the camera, onto the open page. */
@Composable
fun InsertSheet(graph: AppGraph, onClose: () -> Unit) {
    val source = rememberPictureSource(graph) { onClose(); graph.incoming.onPage(it) }
    SheetFrame(stringResource(R.string.insert_picture), onClose) {
        Choices {
            ChoiceTile(LpIcons.image, stringResource(R.string.import_photos), TILE, onClick = source.photos)
            ChoiceTile(LpIcons.camera, stringResource(R.string.import_camera), TILE, onClick = source.camera)
        }
    }
}

/** New design: blank, or from a picture. */
@Composable
fun NewDesignSheet(graph: AppGraph, onClose: () -> Unit, onMade: () -> Unit) {
    val source = rememberPictureSource(graph) { onMade(); graph.incoming.newDesign(it) }
    SheetFrame(stringResource(R.string.new_design), onClose) {
        Choices {
            ChoiceTile(LpIcons.page, stringResource(R.string.new_blank), TILE) { onMade(); graph.scope.launch { graph.session.newDesign() } }
            ChoiceTile(LpIcons.image, stringResource(R.string.import_photos), TILE, onClick = source.photos)
            ChoiceTile(LpIcons.camera, stringResource(R.string.import_camera), TILE, onClick = source.camera)
        }
    }
}

/** A picture shared from another app: where does it go? */
@Composable
fun SharedSheet(graph: AppGraph, list: List<ByteArray>, onDone: () -> Unit) {
    val done = { graph.incoming.shared.value = emptyList() }
    SheetFrame(stringResource(R.string.shared_title), done) {
        Choices {
            ChoiceTile(LpIcons.newDesign, stringResource(R.string.new_design), TILE) { done(); onDone(); graph.scope.launch { graph.incoming.newDesignOf(list) } }
            ChoiceTile(LpIcons.page, stringResource(R.string.shared_page), TILE) { done(); onDone(); graph.scope.launch { graph.incoming.place(list) } }
        }
    }
}

private fun cameraTarget(context: Context): Uri {
    val dir = File(context.cacheDir, "camera").apply { mkdirs() }
    return FileProvider.getUriForFile(context, context.packageName + ".files", File(dir, "capture.jpg"))
}

/** The picture upright, at most [ImportSize.LONG] px on the long side: PNG when it has see-through parts, else JPEG. */
fun readPicture(context: Context, uri: Uri): ByteArray {
    val bmp: Bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, uri)) { decoder, info, _ ->
        val (w, h) = ImportSize.target(info.size.width, info.size.height)
        decoder.setTargetSize(w, h)
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
    }
    val out = ByteArrayOutputStream()
    if (seeThrough(bmp)) bmp.compress(Bitmap.CompressFormat.PNG, 100, out) else bmp.compress(Bitmap.CompressFormat.JPEG, 90, out)
    bmp.recycle()
    return out.toByteArray()
}

/** Screenshots carry an alpha channel with nothing in it; as PNG they would be several times the size. */
private fun seeThrough(b: Bitmap): Boolean {
    if (!b.hasAlpha()) return false
    val row = IntArray(b.width)
    for (y in 0 until b.height step 4) {
        b.getPixels(row, 0, b.width, 0, y, b.width, 1)
        if (row.any { it ushr 24 != 0xFF }) return true
    }
    return false
}
