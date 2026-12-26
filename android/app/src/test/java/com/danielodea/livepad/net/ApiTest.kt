package com.danielodea.livepad.net

import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.junit.Assert.assertTrue
import org.junit.Test

class ApiTest {
    private val unpaired = Api(OkHttpClient()) { null }

    /** Round 4 X: Settings asked for the server's version with no computer paired and the app crashed. */
    @Test fun withNoComputerEveryCallFailsInsteadOfThrowing() = runBlocking {
        assertTrue(unpaired.serverVersion() is Api.Result.Failed)
        assertTrue(unpaired.settings() is Api.Result.Failed)
        assertTrue(unpaired.rounds("ses_1", "pg_1") is Api.Result.Failed)
        assertTrue(unpaired.exportPng("ses_1", "pg_1", "all") is Api.Result.Failed)
    }
}
