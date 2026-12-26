package com.danielodea.livepad.review

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.core.content.ContextCompat
import com.danielodea.livepad.LivePadApp
import com.danielodea.livepad.MainActivity
import com.danielodea.livepad.R
import com.danielodea.livepad.data.AppSettings
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.kit.OutlineButton
import com.danielodea.livepad.ui.theme.LP
import com.danielodea.livepad.ui.theme.LivePadTheme

/**
 * What a locked phone shows when pictures come: how many, and a button. Never a picture, a title or his drawings,
 * since anyone can look at a locked phone. Once it is unlocked, by the button or his finger, LivePad opens at them.
 */
class ShowActivity : ComponentActivity() {
    private val unlocked = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = go()
    }
    private var gone = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val s = Showing.from(intent) ?: return finish()
        if (!getSystemService(KeyguardManager::class.java).isKeyguardLocked) return go()
        enableEdgeToEdge()
        ContextCompat.registerReceiver(this, unlocked, IntentFilter(Intent.ACTION_USER_PRESENT), ContextCompat.RECEIVER_NOT_EXPORTED)
        val graph = (application as LivePadApp).graph
        setContent {
            val settings by graph.settings.flow.collectAsState(initial = AppSettings())
            LivePadTheme(settings.theme) {
                Column(
                    Modifier.fillMaxSize().background(LP.surface).safeDrawingPadding().padding(LP.gapXl),
                    verticalArrangement = Arrangement.spacedBy(LP.gapL, Alignment.CenterVertically),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Icon(painterResource(LpIcons.image), null, tint = LP.textDim, modifier = Modifier.size(LP.micSize))
                    Text(pluralStringResource(R.plurals.review_come, s.count, s.count), style = MaterialTheme.typography.titleLarge, color = LP.text, textAlign = TextAlign.Center)
                    OutlineButton(stringResource(R.string.review_unlock), accent = true) { unlock() }
                    OutlineButton(stringResource(R.string.review_later)) { finish() }
                }
            }
        }
    }

    private fun unlock() {
        getSystemService(KeyguardManager::class.java).requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() = go()
        })
    }

    private fun go() {
        if (gone) return
        gone = true
        Showing.from(intent)?.let { startActivity(it.into(Intent(this, MainActivity::class.java).setAction(Showing.ACTION)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        finish()
    }

    override fun onDestroy() {
        runCatching { unregisterReceiver(unlocked) } // not registered when it went straight on
        super.onDestroy()
    }
}
