package com.danielodea.livepad.core

import org.junit.Assert.assertEquals
import org.junit.Test

class ImportSizeTest {
    @Test fun downscalesLongSideTo2048() {
        assertEquals(2048 to 1536, ImportSize.target(4032, 3024))
        assertEquals(1536 to 2048, ImportSize.target(3024, 4032))
        assertEquals(800 to 600, ImportSize.target(800, 600))
    }
}
