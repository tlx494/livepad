package com.danielodea.livepad

import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.danielodea.livepad.net.Discovery
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import java.io.InputStream
import java.io.OutputStream
import java.net.ServerSocket
import java.net.Socket
import kotlin.concurrent.thread

/**
 * Computers announced on the Wi-Fi are found by name. The emulator cannot hear the Mac's network, so the test
 * announces them itself. With `-e hold <seconds>` they stay up for a walk through the app by hand or script, and
 * port 7798 passes on to the test server on the Mac; `-e names A` announces one instead of two.
 */
@RunWith(AndroidJUnit4::class)
class DiscoveryTest {
    private val args = InstrumentationRegistry.getArguments()

    @Test fun findsAnnouncedComputers() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val nsd = context.getSystemService(NsdManager::class.java)
        val names = args.getString("names", "Studio-MacBook-Pro,Studio-PC").split(',')
        val quiet = object : NsdManager.RegistrationListener {
            override fun onRegistrationFailed(s: NsdServiceInfo, e: Int) {}
            override fun onUnregistrationFailed(s: NsdServiceInfo, e: Int) {}
            override fun onServiceRegistered(s: NsdServiceInfo) {}
            override fun onServiceUnregistered(s: NsdServiceInfo) {}
        }
        val up = names.mapIndexed { i, name ->
            val info = NsdServiceInfo().apply { serviceName = name; serviceType = Discovery.TYPE; port = 7798 + i; setAttribute("id", "cmp_$i"); setAttribute("name", name) }
            val listener = object : NsdManager.RegistrationListener by quiet {}
            nsd.registerService(info, NsdManager.PROTOCOL_DNS_SD, listener)
            listener
        }
        try {
            val found = runBlocking { withTimeout(15_000) { Discovery.computers(context).first { l -> l.map { it.name } == names.sorted() } } }
            assertEquals(names.sorted(), found.map { it.name })
            assertEquals("cmp_0", found.first { it.name == names[0] }.id)
            assertEquals("7798", found.first { it.name == names[0] }.host.substringAfterLast(':'))
            args.getString("hold")?.toLong()?.let { s -> relay(); Thread.sleep(s * 1000) }
        } finally {
            up.forEach { nsd.unregisterService(it) }
        }
    }

    private fun relay() = thread(isDaemon = true) {
        val server = ServerSocket(7798)
        while (true) {
            val a = server.accept()
            thread(isDaemon = true) {
                runCatching {
                    val b = Socket("10.0.2.2", 7798)
                    thread(isDaemon = true) { copy(b.getInputStream(), a.getOutputStream()); a.close() }
                    copy(a.getInputStream(), b.getOutputStream()); b.close()
                }
            }
        }
    }

    private fun copy(from: InputStream, to: OutputStream) { runCatching { from.copyTo(to, 1024) } }
}
