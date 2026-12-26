package com.danielodea.livepad.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.danielodea.livepad.ui.kit.LpSlider
import com.danielodea.livepad.ui.kit.Tabular
import com.danielodea.livepad.ui.lpSwitchColors
import com.danielodea.livepad.ui.theme.LP

/* The rows Settings is made of: a name on the left, what it is set to on the right, a hairline under each. */

@Composable
internal fun Group(title: Int, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.widthIn(max = 560.dp).fillMaxWidth().padding(bottom = LP.gapXl)) {
        Text(stringResource(title), style = MaterialTheme.typography.titleMedium, color = LP.text, modifier = Modifier.padding(vertical = LP.gapS).semantics { heading() })
        content()
    }
}

@Composable
private fun Name(label: String, hint: String?, enabled: Boolean, modifier: Modifier = Modifier) {
    Column(modifier) {
        Text(label, style = MaterialTheme.typography.bodyLarge, color = if (enabled) LP.text else LP.textDim)
        if (hint != null) Text(hint, style = MaterialTheme.typography.bodySmall, color = LP.textDim)
    }
}

/** A name and whatever stands across from it. */
@Composable
internal fun Line(label: String, hint: String? = null, enabled: Boolean = true, modifier: Modifier = Modifier, end: @Composable () -> Unit) {
    HorizontalDivider(color = LP.line)
    Row(modifier.fillMaxWidth().heightIn(min = 56.dp).padding(vertical = LP.gapXs), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(LP.gapM)) {
        Name(label, hint, enabled, Modifier.weight(1f))
        end()
    }
}

@Composable
internal fun Value(text: String, enabled: Boolean = true) {
    Text(text, style = MaterialTheme.typography.bodyLarge.merge(Tabular), color = if (enabled) LP.textDim else LP.textDim.copy(alpha = 0.6f), maxLines = 1, overflow = TextOverflow.Ellipsis)
}

/** A row that leads somewhere: all of it is the button. */
@Composable
internal fun OpenLine(label: String, value: String, onClick: () -> Unit) {
    Line(label, modifier = Modifier.clickable(role = Role.Button, onClick = onClick)) { Value(value) }
}

@Composable
internal fun SwitchLine(label: String, hint: String?, checked: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    Line(label, hint, enabled, Modifier.toggleable(checked, enabled, Role.Switch, onValueChange = onChange)) { Switch(checked, null, enabled = enabled, colors = lpSwitchColors()) }
}

/** A few named choices. They go under the name when the two do not fit beside each other. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun <T> ChoiceLine(label: String, choices: List<Pair<T, String>>, current: T, enabled: Boolean = true, onPick: (T) -> Unit) {
    HorizontalDivider(color = LP.line)
    FlowRow(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(vertical = LP.gapXs), horizontalArrangement = Arrangement.SpaceBetween, itemVerticalAlignment = Alignment.CenterVertically) {
        Name(label, null, enabled, Modifier.padding(vertical = LP.gapXs).padding(end = LP.gapM))
        Row(Modifier.clip(CircleShape).background(LP.surface2).selectableGroup()) {
            for ((v, name) in choices) {
                val on = v == current
                Box(
                    Modifier.clip(CircleShape).background(if (on) LP.surface3 else LP.surface2)
                        .selectable(on, enabled, Role.RadioButton) { onPick(v) }.heightIn(min = LP.target).widthIn(min = LP.target).padding(horizontal = LP.gapM),
                    contentAlignment = Alignment.Center,
                ) { Text(name, style = MaterialTheme.typography.labelLarge, color = if (on && enabled) LP.text else LP.textDim, maxLines = 1) }
            }
        }
    }
}

@Composable
internal fun SliderLine(label: String, hint: String?, shown: String, value: Float, range: ClosedFloatingPointRange<Float>, steps: Int, enabled: Boolean, onChange: (Float) -> Unit, onDone: () -> Unit) {
    HorizontalDivider(color = LP.line)
    Column(Modifier.padding(top = LP.gapM)) {
        Row(horizontalArrangement = Arrangement.spacedBy(LP.gapM)) { Name(label, hint, enabled, Modifier.weight(1f)); Value(shown, enabled) }
        LpSlider(value, onChange, label = label, valueRange = range, steps = steps, enabled = enabled, onDone = onDone)
    }
}
