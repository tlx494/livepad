package com.danielodea.livepad.ui.share

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.danielodea.livepad.R
import com.danielodea.livepad.core.paperEdges
import com.danielodea.livepad.ui.theme.LP

/** A yes/no question before something that removes work. */
@Composable
fun ConfirmDialog(title: String, body: String?, confirm: String, danger: Boolean = true, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = LP.surface2, shape = RoundedCornerShape(LP.corner),
        title = { Text(title, color = LP.ink) },
        text = body?.let { { Text(it, color = LP.inkDim) } },
        confirmButton = {
            TextButton(onClick = { onConfirm(); onDismiss() }) { Text(confirm, color = if (danger) LP.warn else LP.accent) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.feat_cancel), color = LP.ink) } },
    )
}

/** A one-button message (e.g. "open on another device"). */
@Composable
fun MessageDialog(text: String, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = LP.surface2, shape = RoundedCornerShape(LP.corner),
        text = { Text(text, color = LP.ink) },
        confirmButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.feat_ok), color = LP.accent) } },
    )
}

/** A thumbnail: a sketch on paper or a picture on the tile colour, a placeholder while it loads, a ring when [marked]. */
@Composable
fun Thumb(bitmap: Bitmap?, marked: Boolean, modifier: Modifier, label: String? = null) {
    val paper = remember(bitmap) { bitmap == null || paperEdges(bitmap.width, bitmap.height, bitmap::getPixel) }
    Box(
        modifier.clip(RoundedCornerShape(LP.corner)).background(if (paper) LP.paper else LP.desk)
            .border(if (marked) 3.dp else 1.dp, if (marked) LP.pickedRing else LP.barLine, RoundedCornerShape(LP.corner)),
        contentAlignment = Alignment.Center,
    ) {
        if (bitmap != null) {
            Image(bitmap.asImageBitmap(), contentDescription = label, contentScale = ContentScale.Fit,
                modifier = Modifier.fillMaxSize().padding(2.dp))
        } else {
            Box(Modifier.fillMaxSize().background(LP.placeholder.copy(alpha = 0.4f)))
        }
    }
}

/** The bottom sheets' top corners (design-native.md: radius 14). */
val SheetShape = RoundedCornerShape(topStart = LP.corner, topEnd = LP.corner)

/** Menu container colour for every DropdownMenu: the raised surface, so the words read in both themes. */
val LpMenuColor get() = LP.surface2
