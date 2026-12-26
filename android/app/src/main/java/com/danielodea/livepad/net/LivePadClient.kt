package com.danielodea.livepad.net

import android.os.SystemClock
import com.danielodea.livepad.core.Backoff
import com.danielodea.livepad.diag.LpLog
import com.danielodea.livepad.core.ClockSync
import com.danielodea.livepad.core.LinkFailure
import com.danielodea.livepad.core.Outbox
import com.danielodea.livepad.core.Pairing
import com.danielodea.livepad.core.Refusals
import com.danielodea.livepad.protocol.TranscriptAdd
import com.danielodea.livepad.protocol.TranscriptFinal
import com.danielodea.livepad.protocol.ClientMessage
import com.danielodea.livepad.protocol.ClockMsg
import com.danielodea.livepad.protocol.Hello
import com.danielodea.livepad.protocol.OpMsg
import com.danielodea.livepad.protocol.Ping
import com.danielodea.livepad.protocol.PongMsg
import com.danielodea.livepad.protocol.Protocol
import com.danielodea.livepad.protocol.ServerMessage
import com.danielodea.livepad.protocol.SessionClosed
import com.danielodea.livepad.protocol.StateMsg
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.util.concurrent.TimeUnit

enum class ConnState { OFFLINE, CONNECTING, CONNECTED }

/**
 * WebSocket link to the Mac server: hello, clock pings, auto-reconnect with backoff, and an outbox so
 * ops made while offline go out on reconnect.
 */
class LivePadClient(
    private val scope: CoroutineScope,
    val http: OkHttpClient = defaultHttpClient(),
) {
    val clock = ClockSync()
    val outbox = Outbox()
    private val backoff = Backoff()
    private val refusals = Refusals()
    /** The computer does not take this phone's key any more; the next try is his, or when the app comes to the front. */
    private var refused = false

    private val _conn = MutableStateFlow(ConnState.OFFLINE)
    val conn: StateFlow<ConnState> = _conn

    /** Why the last attempt failed (null once joined), and when the next attempt starts (mono ms). */
    private val _failure = MutableStateFlow<LinkFailure?>(null)
    val failure: StateFlow<LinkFailure?> = _failure
    private val _retryAtMono = MutableStateFlow<Long?>(null)
    val retryAtMono: StateFlow<Long?> = _retryAtMono

    /** [design]: the one it is about, since another may be open by the time it is read. */
    data class Incoming(val design: String?, val msg: ServerMessage)

    private val _messages = MutableSharedFlow<Incoming>(extraBufferCapacity = 256)
    val messages: SharedFlow<Incoming> = _messages

    @Volatile private var ws: WebSocket? = null
    @Volatile private var joined = false
    @Volatile private var target: Target? = null
    private var reconnectJob: Job? = null
    private var pingJob: Job? = null
    private var generation = 0
    private var attempt = 0
    @Volatile private var lastJoined: String? = null

    /**
     * Where to connect. [prepare] runs before every connection, off the main thread: it brings the open design
     * level with the computer (net/Syncer.kt) and gives its id, or null when the open design has nothing to do
     * with this computer; then there is no socket, and [prepare] runs again later.
     */
    data class Target(val pairing: Pairing, val clientId: String, val prepare: suspend (Pairing) -> String?)

    /** The address that answered last; HTTP calls use it too. */
    @Volatile var address: Pairing? = null
        private set

    /** The computer answered, but the open design does not live there. */
    private val _apart = MutableStateFlow(false)
    val apart: StateFlow<Boolean> = _apart

    /** The design asked for in the last hello; a `state` of another one is not for the screen. */
    @Volatile var asked: String? = null
        private set

    /** Ops go to the computer as they are made. */
    val isJoined: Boolean get() = joined

    fun mono(): Long = SystemClock.uptimeMillis()

    /** Session time for a CLOCK_MONOTONIC ms value (MotionEvent times, audio timestamps). */
    fun sessionTime(monoMs: Long): Long =
        monoMs + (clock.offset ?: (System.currentTimeMillis() - SystemClock.uptimeMillis()))

    @Synchronized fun start(t: Target) {
        target = t
        fresh()
        _failure.value = null
        open()
    }

    /** Try again now instead of waiting for the backoff. */
    @Synchronized fun retryNow() {
        if (target == null || _conn.value == ConnState.CONNECTED) return
        fresh()
        open()
    }

    /** The app came to the front: look once more at a computer that refused this phone. */
    @Synchronized fun wake() { if (refused) retryNow() }

    private fun fresh() { backoff.reset(); refusals.reset(); refused = false }

    /**
     * Join another design on the open socket. Ops wait until its `state` is here. False without a socket.
     * Call it before the outbox is filled with the new design's ops.
     */
    @Synchronized fun rejoin(sessionId: String): Boolean {
        val t = target ?: return false
        val s = ws ?: return false
        if (!joined) return false
        joined = false
        asked = sessionId
        return s.send(Protocol.encodeClient(Hello("phone", t.clientId, sessionId, mono().toDouble())))
    }

    /** Drop the link and make it again from the start (the open design changed, or its computer). */
    @Synchronized fun restart() {
        if (target == null) return
        fresh()
        open()
    }

    @Synchronized fun stop() {
        target = null
        reconnectJob?.cancel(); pingJob?.cancel()
        generation++
        ws?.close(1000, null); ws = null
        joined = false
        address = null
        _apart.value = false
        _failure.value = null
        _conn.value = ConnState.OFFLINE
    }

    /** Queue an op and flush if connected. */
    fun send(msg: ClientMessage): String {
        val id = outbox.enqueue(msg, sessionTime(mono()))
        flush()
        return id
    }

    /** Messages that do not belong in the outbox (pings, mic level). Dropped when offline. */
    fun sendNow(msg: ClientMessage): Boolean {
        val s = ws ?: return false
        if (!joined) return false
        return s.send(Protocol.encodeClient(msg))
    }

    fun sendAudio(frame: ByteArray): Boolean {
        val s = ws ?: return false
        if (!joined) return false
        return s.send(frame.toByteString())
    }

    @Synchronized fun flush() {
        val s = ws ?: return
        if (!joined) return
        val sent = ArrayList<String>()
        for (e in outbox.ready()) {
            if (!s.send(Protocol.encodeClient(e.msg))) break
            sent += e.id
        }
        outbox.markSent(sent)
    }

    @Synchronized private fun open() {
        val t = target ?: return
        reconnectJob?.cancel(); pingJob?.cancel()
        ws?.cancel(); ws = null
        joined = false
        val gen = ++generation
        _conn.value = ConnState.CONNECTING
        _retryAtMono.value = null
        val p = t.pairing.at(attempt)
        reconnectJob = scope.launch {
            val id = try {
                withContext(Dispatchers.IO) { t.prepare(p) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                LpLog.i(TAG, "sync before joining: ${e.javaClass.simpleName}")
                scheduleReconnect(gen, LinkFailure.classify((e as? HttpError)?.code, e))
                return@launch
            }
            join(gen, t, p, id)
        }
    }

    @Synchronized private fun join(gen: Int, t: Target, p: Pairing, id: String?) {
        if (gen != generation || target == null) return
        address = p
        _failure.value = null
        _apart.value = id == null
        if (id == null) {
            backoff.reset()
            _conn.value = ConnState.OFFLINE
            reconnectJob = scope.launch {
                delay(APART_MS)
                open()
            }
            return
        }
        asked = id
        ws = http.newWebSocket(Request.Builder().url(p.wsUrl()).build(), Listener(gen, t, id))
    }

    @Synchronized private fun scheduleReconnect(gen: Int, failure: LinkFailure = LinkFailure.DROPPED) {
        if (gen != generation || target == null) return
        _failure.value = failure
        ws?.cancel(); ws = null; joined = false
        pingJob?.cancel()
        _conn.value = ConnState.OFFLINE
        attempt++ // alternate between the IP and the .local name
        refused = refusals.failed(failure)
        if (refused) { _apart.value = false; return }
        val wait = backoff.next()
        _retryAtMono.value = mono() + wait
        reconnectJob = scope.launch {
            delay(wait)
            open()
        }
    }

    private inner class Listener(private val gen: Int, private val t: Target, private val id: String) : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            outbox.onReconnect()
            webSocket.send(Protocol.encodeClient(Hello("phone", t.clientId, id, mono().toDouble())))
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (gen != generation) return
            val msg = try {
                Protocol.decodeServer(text)
            } catch (e: Exception) {
                LpLog.w(TAG, "bad message: ${e.javaClass.simpleName}")
                null
            }
            if (msg == null) {
                LpLog.i(TAG, "ignored message type ${Protocol.messageType(text)}")
                return
            }
            when (msg) {
                is PongMsg -> clock.addSample(msg.clientMono.toLong(), msg.serverT, mono())
                is ClockMsg -> clock.setRough(msg.serverT, mono())
                is SessionClosed -> {
                    // the design was deleted at the computer: on to the one it names
                    _messages.tryEmit(Incoming(msg.sessionId, msg))
                    joined = false
                    asked = msg.nextId
                    webSocket.send(Protocol.encodeClient(Hello("phone", t.clientId, msg.nextId, mono().toDouble())))
                    return
                }
                is StateMsg -> {
                    if (msg.state.id != asked) {
                        // a refresh of the design just left is nothing; any other means ours is not there any more
                        if (msg.state.id == lastJoined) return
                        LpLog.i(TAG, "joined ${msg.state.id} instead of $asked")
                        return scheduleReconnect(gen)
                    }
                    lastJoined = msg.state.id
                    outbox.reconcile(msg.state)
                    _messages.tryEmit(Incoming(msg.state.id, msg))
                    joined = true
                    _failure.value = null
                    _conn.value = ConnState.CONNECTED
                    fresh()
                    startPings()
                    flush()
                    return
                }
                is OpMsg -> outbox.onEcho(msg.op)
                // a line made here comes back as the server's final
                is TranscriptFinal -> outbox.onEcho(TranscriptAdd(msg.segment))
                else -> Unit
            }
            // between two designs only a `state` counts
            if (joined) _messages.tryEmit(Incoming(lastJoined, msg))
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) = Unit

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = scheduleReconnect(gen)

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            LpLog.i(TAG, "socket failure: ${t.javaClass.simpleName}")
            scheduleReconnect(gen, LinkFailure.classify(response?.code, t))
        }
    }

    private fun startPings() {
        pingJob?.cancel()
        pingJob = scope.launch {
            // A burst first for a good offset, then a slow trickle to follow drift.
            repeat(6) {
                sendNow(Ping(mono().toDouble()))
                delay(150)
            }
            while (true) {
                delay(10_000)
                sendNow(Ping(mono().toDouble()))
            }
        }
    }

    companion object {
        private const val TAG = "LivePadClient"
        /** How often the other designs meet the computer while the open one lives elsewhere. */
        private const val APART_MS = 60_000L

        fun defaultHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .pingInterval(5, TimeUnit.SECONDS)
            .addInterceptor(PrivateNetwork.hostGuard())
            .addNetworkInterceptor(PrivateNetwork.resolvedIpGuard())
            .build()
    }
}
