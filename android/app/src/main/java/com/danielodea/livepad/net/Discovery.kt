package com.danielodea.livepad.net

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import java.net.Inet4Address
import java.net.InetAddress

/** A computer that says on the Wi-Fi that it runs LivePad. [host] is `ip:port`. */
data class FoundComputer(val id: String, val name: String, val host: String)

/** The list as announcements come and go. One computer announced twice (two networks, a restart) shows once. */
class FoundList {
    private val byService = LinkedHashMap<String, FoundComputer>()
    fun found(service: String, c: FoundComputer) { byService[service] = c }
    fun lost(service: String) { byService.remove(service) }
    fun list(): List<FoundComputer> = byService.values.associateBy { it.id }.values.sortedBy { it.name.lowercase() }
}

/** Computers on this Wi-Fi (Bonjour `_livepad._tcp`, docs/protocol.md "Pairing"), while the flow is collected. */
object Discovery {
    const val TYPE = "_livepad._tcp"

    fun host(address: InetAddress, port: Int): String {
        val ip = address.hostAddress.orEmpty().substringBefore('%')
        return if (address is Inet4Address) "$ip:$port" else "[$ip]:$port"
    }

    fun computers(context: Context): Flow<List<FoundComputer>> = callbackFlow {
        val nsd = context.getSystemService(NsdManager::class.java)
        if (nsd == null) { trySend(emptyList()); awaitClose { }; return@callbackFlow }
        val found = FoundList()
        // before Android 14 only one service can be looked up at a time
        val waiting = ArrayDeque<NsdServiceInfo>()
        var busy = false
        val lock = Any()

        @Suppress("DEPRECATION") // its successor needs Android 14; this one works on every version
        fun next() {
            val s = synchronized(lock) { if (busy) return else waiting.removeFirstOrNull()?.also { busy = true } } ?: return
            fun done() { synchronized(lock) { busy = false }; next() }
            val listener = object : NsdManager.ResolveListener {
                override fun onResolveFailed(info: NsdServiceInfo, error: Int) = done()
                override fun onServiceResolved(info: NsdServiceInfo) {
                    val all = if (Build.VERSION.SDK_INT >= 34) info.hostAddresses else listOfNotNull(info.host)
                    val address = all.firstOrNull { it is Inet4Address } ?: all.firstOrNull()
                    if (address != null) {
                        fun txt(key: String) = info.attributes[key]?.let { String(it, Charsets.UTF_8) }?.takeIf { it.isNotBlank() }
                        synchronized(lock) { found.found(s.serviceName, FoundComputer(txt("id") ?: s.serviceName, txt("name") ?: s.serviceName, host(address, info.port))) }
                        trySend(synchronized(lock) { found.list() })
                    }
                    done()
                }
            }
            if (runCatching { nsd.resolveService(s, listener) }.isFailure) done()
        }

        val listener = object : NsdManager.DiscoveryListener {
            override fun onServiceFound(s: NsdServiceInfo) { synchronized(lock) { waiting += s }; next() }
            override fun onServiceLost(s: NsdServiceInfo) { trySend(synchronized(lock) { found.lost(s.serviceName); found.list() }) }
            override fun onDiscoveryStarted(type: String) {}
            override fun onDiscoveryStopped(type: String) {}
            override fun onStartDiscoveryFailed(type: String, error: Int) {}
            override fun onStopDiscoveryFailed(type: String, error: Int) {}
        }
        val started = runCatching { nsd.discoverServices(TYPE, NsdManager.PROTOCOL_DNS_SD, listener) }.isSuccess
        awaitClose { if (started) runCatching { nsd.stopServiceDiscovery(listener) } }
    }
}
