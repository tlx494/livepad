package com.danielodea.livepad.ui.review

import android.Manifest
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext
import com.danielodea.livepad.review.ReviewDesk

/** Asks Android for what LivePad needs to open by itself, one at a time: notifications, then its two switches. */
@Composable
fun rememberAllowOpening(onAnswer: () -> Unit): () -> Unit {
    val context = LocalContext.current
    fun next() { ReviewDesk.nextSetting(context)?.let { i -> runCatching { context.startActivity(i) } } }
    val notify = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { onAnswer(); next() }
    return { if (!ReviewDesk.mayNotify(context)) notify.launch(Manifest.permission.POST_NOTIFICATIONS) else next() }
}
