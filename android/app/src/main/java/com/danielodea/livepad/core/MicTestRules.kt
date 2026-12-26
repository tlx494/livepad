package com.danielodea.livepad.core

/** The words of a mic test: the lines that are finished, then the one still being said. */
data class TestWords(val done: List<String> = emptyList(), val saying: String = "") {
    val text: String get() = (done + saying).filter { it.isNotBlank() }.joinToString(" ")

    fun heard(text: String, final: Boolean): TestWords =
        if (final) TestWords(if (text.isBlank()) done else done + text.trim(), "") else copy(saying = text.trim())

    /** The test is over: what was being said is kept as it was. */
    fun end(): TestWords = heard(saying, final = true)
}

/** The one line under the mic while its test runs. */
enum class TestSay {
    STARTING, SAY_SOMETHING, NOTHING_HEARD, HEARING, NO_WORDS;

    companion object {
        /** Times in ms since someone listened; null = nobody does yet, or he has not spoken. */
        fun of(listeningFor: Long?, spokeFor: Long?, silentMic: Boolean, words: Boolean): TestSay = when {
            listeningFor == null -> STARTING
            spokeFor == null -> if (silentMic) NOTHING_HEARD else SAY_SOMETHING
            !words && spokeFor >= NO_WORDS_MS -> NO_WORDS
            else -> HEARING
        }

        const val NO_WORDS_MS = 5000L
    }
}
