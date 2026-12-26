package com.danielodea.livepad.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PairingTest {
    @Test fun parsesLivepadUri() {
        assertEquals(PairLink("192.168.1.20:7777", token = "abc123"), Pairing.parse("livepad://pair?host=192.168.1.20:7777&token=abc123"))
    }

    @Test fun defaultsPortWhenMissing() {
        assertEquals(PairLink("10.0.2.2:7777", token = "t"), Pairing.parse("livepad://pair?host=10.0.2.2&token=t"))
    }

    @Test fun parsesHttpUrlWithToken() {
        assertEquals(PairLink("192.168.1.2:7777", token = "xyz"), Pairing.parse("http://192.168.1.2:7777/#token=xyz"))
        assertEquals(PairLink("192.168.1.2:7777", token = "xyz"), Pairing.parse("http://192.168.1.2:7777/?token=xyz"))
    }

    @Test fun decodesPercentEncoding() {
        assertEquals(PairLink("h:1", token = "a+b/c"), Pairing.parse("livepad://pair?host=h%3A1&token=a%2Bb%2Fc"))
    }

    @Test fun rejectsGarbage() {
        assertNull(Pairing.parse("hello"))
        assertNull(Pairing.parse("livepad://pair?host=h"))
        assertNull(Pairing.parse("livepad://pair?token=t"))
        // a web page can open any link, so a damaged one must not throw
        assertNull(Pairing.parse("livepad://pair?host=%zz&code=t"))
    }

    @Test fun aComputersCodeHoldsASecretAndNoKey() {
        val l = Pairing.parse("livepad://pair?host=192.168.1.20%3A7777&name=studio.local%3A7777&code=AbC-_123&id=cmp_1&computer=Studio%20Mac")!!
        assertEquals(PairLink("192.168.1.20:7777", "studio.local:7777", code = "AbC-_123", computer = "Studio Mac"), l)
        assertEquals("Studio Mac", l.called)
        assertEquals("studio", l.copy(computer = null).called)
        assertEquals("192.168.1.20:7777", l.copy(computer = null, name = null).called)
        assertEquals(Pairing("192.168.1.20:7777", "k", "studio.local:7777"), l.with("k"))
    }

    @Test fun typedAddressesAreTidied() {
        assertEquals("192.168.1.2:7777", Pairing.address(" http://192.168.1.2:7777/ "))
        assertEquals("192.168.1.2:7777", Pairing.address("192.168.1.2"))
        assertEquals("my-mac.local:7778", Pairing.address("my-mac.local:7778"))
        for (bad in listOf("", "  ", "my mac", "1.2.3.4:port", "a@b")) assertNull(bad, Pairing.address(bad))
    }

    @Test fun onlyALivePadLinkCountsWhenScanned() {
        assertEquals(PairLink("h:1", token = "t"), Pairing.scanned("livepad://pair?host=h%3A1&token=t"))
        assertNull(Pairing.scanned("http://192.168.1.2:7777/#token=xyz"))
        assertNull(Pairing.scanned("livepad://pair?host=%zz&token=t"))
    }

    @Test fun theNameOutlivesTheAddress() {
        assertEquals("Studio-Mac.local:7798", Pairing.localName("Studio-Mac", "192.168.1.2:7798"))
        assertNull(Pairing.localName(null, "h:1"))
        assertNull(Pairing.localName("two words", "h:1"))
    }

    @Test fun urls() {
        val p = Pairing("10.0.2.2:7777", "t k")
        assertEquals("ws://10.0.2.2:7777/ws?token=t+k", p.wsUrl())
        assertEquals("http://10.0.2.2:7777/img/s1/gens/r/o.png?token=t+k", p.imageUrl("s1", "gens/r/o.png"))
        assertEquals("http://10.0.2.2:7777/img/s1/gens/r/o.png?token=t+k", p.imageUrl("s1", "/img/s1/gens/r/o.png"))
        assertEquals("http://10.0.2.2:7777/img/s1/x.png?token=t+k", p.imageUrl("s1", "http://10.0.2.2:7777/img/s1/x.png"))
    }
}

class PairingNameTest {
    @Test fun qrWithNameGivesFallbackHost() {
        val p = Pairing.parse("livepad://pair?host=192.168.1.20:7777&name=macbook.local:7777&token=abc")!!.with("abc")
        assertEquals(listOf("192.168.1.20:7777", "macbook.local:7777"), p.hosts())
        assertEquals("ws://macbook.local:7777/ws?token=abc", p.wsUrl(1))
        assertEquals("ws://192.168.1.20:7777/ws?token=abc", p.wsUrl(2))
    }

    @Test fun noNameSingleHost() {
        assertEquals(listOf("h:7777"), Pairing("h:7777", "t").hosts())
    }
}
