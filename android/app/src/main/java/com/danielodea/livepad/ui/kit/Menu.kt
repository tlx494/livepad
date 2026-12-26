package com.danielodea.livepad.ui.kit

import androidx.annotation.DrawableRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import com.danielodea.livepad.ui.theme.LP

/** One entry of a menu; null in a list of them is a rule. [danger]: in red, at the end. */
data class MenuItem(@DrawableRes val icon: Int?, val label: String, val danger: Boolean = false, val run: () -> Unit)

/** The one menu: design, page, canvas and picture all open it. */
@Composable
fun LpMenu(items: List<MenuItem?>, onDismiss: () -> Unit, expanded: Boolean = true, offset: DpOffset = DpOffset.Zero) {
    DropdownMenu(expanded, onDismiss, Modifier.widthIn(min = 200.dp), offset, containerColor = LP.surface2, shape = RoundedCornerShape(LP.corner),
        border = if (LP.isDark) BorderStroke(1.dp, LP.line) else null) {
        for (m in items) {
            if (m == null) { HorizontalDivider(Modifier.padding(vertical = LP.gapXs), color = LP.line); continue }
            DropdownMenuItem(
                text = { Text(m.label, style = MaterialTheme.typography.bodyLarge, color = if (m.danger) LP.warn else LP.text) },
                leadingIcon = { if (m.icon == null) Spacer(Modifier.size(20.dp)) else Icon(painterResource(m.icon), null, Modifier.size(20.dp), tint = if (m.danger) LP.warn else LP.textDim) },
                onClick = { onDismiss(); m.run() },
            )
        }
    }
}

/**
 * A name being changed where it stands: all of it selected, Done or a tap elsewhere keeps it, an empty one
 * keeps the old.
 */
@Composable
fun NameField(name: String, style: TextStyle, modifier: Modifier = Modifier, onDone: (String?) -> Unit) {
    var value by remember { mutableStateOf(TextFieldValue(name, TextRange(0, name.length))) }
    var had by remember { mutableStateOf(false) }
    var over by remember { mutableStateOf(false) }
    val focus = remember { FocusRequester() }
    val manager = LocalFocusManager.current
    fun end() {
        if (over) return
        over = true
        onDone(value.text.trim().takeIf { it.isNotEmpty() && it != name })
    }
    LaunchedEffect(Unit) { focus.requestFocus() }
    BasicTextField(
        value, { value = it }, singleLine = true, textStyle = style.copy(color = LP.text), cursorBrush = SolidColor(LP.accent),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { end(); manager.clearFocus() }),
        modifier = modifier.focusRequester(focus).onFocusChanged { if (it.isFocused) had = true else if (had) end() },
    )
}
