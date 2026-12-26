package com.danielodea.livepad.ui

import com.danielodea.livepad.SessionController
import com.danielodea.livepad.protocol.PlacedImage
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * The picture in hand: the one on the page that fingers and pen move, resize and turn. Nothing is written
 * until it is put down; then it is fixed, and drawing over it cannot push it.
 */
class PictureHand(private val session: SessionController) {
    /** [from]: how it was before; null for a picture that is not on the page yet. */
    data class Held(val image: PlacedImage, val from: PlacedImage?)

    private val _held = MutableStateFlow<Held?>(null)
    val held: StateFlow<Held?> = _held

    init { session.putDown = ::put }

    /** A picture just brought in. */
    fun bring(image: PlacedImage) { put(); _held.value = Held(image, null) }

    /** One that is on the page already. */
    fun take(id: String) {
        if (_held.value?.image?.id == id) return
        put()
        val im = session.state.value?.images?.firstOrNull { it.id == id } ?: return
        _held.value = Held(im, im)
    }

    fun change(image: PlacedImage) { _held.value = _held.value?.takeIf { it.image.id == image.id }?.copy(image = image) ?: return }

    /** Where it is now is where it stays. */
    fun put() {
        val h = _held.value ?: return
        _held.value = null
        if (h.from == null) session.placePicture(h.image) else if (h.image != h.from) session.changePictures(listOf(h.image))
    }

    /** Back as it was; a new one does not go on the page. */
    fun drop() { _held.value = null }
}
