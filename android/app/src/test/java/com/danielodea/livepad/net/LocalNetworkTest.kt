package com.danielodea.livepad.net

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LocalNetworkTest {
    @Test fun `asks from Android 17 on, until it is allowed`() {
        assertTrue(LocalNetwork.mustAsk(sdk = 37, granted = false))
        assertTrue(LocalNetwork.mustAsk(sdk = 38, granted = false))
        assertFalse(LocalNetwork.mustAsk(sdk = 37, granted = true))
    }

    @Test fun `older Android has no such permission to ask for`() {
        assertFalse(LocalNetwork.mustAsk(sdk = 36, granted = false))
    }
}
