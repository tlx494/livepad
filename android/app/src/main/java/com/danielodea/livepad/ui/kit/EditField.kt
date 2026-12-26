package com.danielodea.livepad.ui.kit

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import com.danielodea.livepad.ui.theme.LP

/**
 * The one field of a dialog that changes words already there. It opens ready to type: a name is selected whole,
 * so typing replaces it ([replace]); a sentence has the cursor at its end.
 */
@Composable
fun EditField(initial: String, replace: Boolean, label: String? = null, onChange: (String) -> Unit) {
    var value by remember { mutableStateOf(TextFieldValue(initial, TextRange(if (replace) 0 else initial.length, initial.length))) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    OutlinedTextField(
        value, { value = it; onChange(it.text) },
        singleLine = replace,
        label = label?.let { { Text(it, color = LP.textDim) } },
        modifier = Modifier.fillMaxWidth().focusRequester(focus),
    )
}
