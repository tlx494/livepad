package com.danielodea.livepad.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request

/** Fetches `/img/...` images (token in the URL) with a small memory cache. */
class ImageLoader(private val http: OkHttpClient) {
    private val cache = object : LruCache<String, Bitmap>(48 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }

    /** Round 2 (P): draws `lp-local:` images (page thumbnails while no computer is paired). */
    @Volatile var local: ((String) -> Bitmap?)? = null

    fun cached(url: String): Bitmap? = cache.get(url)

    suspend fun load(url: String): Bitmap? {
        cache.get(url)?.let { return it }
        if (url.startsWith("file://")) {
            return withContext(Dispatchers.IO) { runCatching { BitmapFactory.decodeFile(url.removePrefix("file://").substringBefore("?")) }.getOrNull() }
                ?.also { cache.put(url, it) }
        }
        if (url.startsWith("lp-local:")) return withContext(Dispatchers.IO) { runCatching { local?.invoke(url) }.getOrNull() }
        return withContext(Dispatchers.IO) {
            runCatching {
                http.newCall(Request.Builder().url(url).build()).execute().use { res ->
                    if (!res.isSuccessful) return@use null
                    res.body.byteStream().use { BitmapFactory.decodeStream(it) }
                }
            }.getOrNull()?.also { cache.put(url, it) }
        }
    }
}

@Composable
fun rememberBitmap(loader: ImageLoader, url: String?): State<Bitmap?> =
    produceState(initialValue = url?.let { loader.cached(it) }, url) {
        value = url?.let { loader.load(it) }
    }

/** Several at once: name to pixels, filled in as they arrive. */
@Composable
fun rememberBitmaps(loader: ImageLoader, urls: Map<String, String>): Map<String, Bitmap> {
    val out by produceState(urls.mapNotNull { (k, u) -> loader.cached(u)?.let { k to it } }.toMap(), urls) {
        for ((k, u) in urls) if (k !in value) loader.load(u)?.let { value = value + (k to it) }
        value = value.filterKeys { it in urls }
    }
    return out
}
