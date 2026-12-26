package com.danielodea.livepad.net

import com.danielodea.livepad.core.LinkFailure
import com.danielodea.livepad.core.Pairing
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList

/** Round 8 (Z2): all devices were unpaired at the computer. The phone says "Pair again" and stops asking. */
class UnpairedTest {
    @Test fun asksBothAddressesOnceThenWaitsForHim() {
        val scope = CoroutineScope(Dispatchers.Default)
        val asked = CopyOnWriteArrayList<String>()
        val client = LivePadClient(scope)
        client.start(LivePadClient.Target(Pairing("192.168.1.20:7777", "old", "studio.local:7777"), "phone") { p ->
            asked += p.host
            throw HttpError(401, "/api/sync")
        })
        Thread.sleep(4000) // the third try would come within two seconds
        assertEquals(listOf("192.168.1.20:7777", "studio.local:7777"), asked.toList())
        assertEquals(LinkFailure.TOKEN_REFUSED, client.failure.value)
        assertEquals(ConnState.OFFLINE, client.conn.value)
        assertNull(client.retryAtMono.value)
        client.wake() // the app comes to the front: once more
        Thread.sleep(300)
        assertEquals(3, asked.size)
        client.stop()
        scope.cancel()
    }
}
