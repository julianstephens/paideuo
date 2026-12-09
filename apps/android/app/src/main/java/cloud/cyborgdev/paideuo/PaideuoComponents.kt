package cloud.cyborgdev.paideuo

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.TextButton
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.selected
import java.util.Locale
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun PaideuoBrand(modifier: Modifier = Modifier) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        ScheduleGlyph("brand", PaideuoMint, Modifier.size(24.dp))
        Text("Paideuo", fontSize = 21.sp, lineHeight = 26.sp, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onBackground)
    }
}

@Composable
internal fun PaideuoPanel(
    modifier: Modifier = Modifier,
    highlighted: Boolean = false,
    horizontalAlignment: Alignment.Horizontal = Alignment.Start,
    decoration: Modifier = Modifier,
    bordered: Boolean = true,
    content: @Composable ColumnScope.() -> Unit,
) {
    val shape = if (bordered) MaterialTheme.shapes.large else MaterialTheme.shapes.extraLarge
    val colors = MaterialTheme.colorScheme
    val border = if (bordered) {
        Modifier.border(1.dp, if (highlighted) Color(0xFF245653) else colors.outlineVariant, shape)
    } else Modifier
    Column(
        modifier.fillMaxWidth().clip(shape)
            .background(if (highlighted) colors.primaryContainer else colors.surface)
            .then(decoration)
            .then(border)
            .padding(if (bordered) 14.dp else 16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
        horizontalAlignment = horizontalAlignment,
        content = content,
    )
}

@Composable
internal fun PaideuoProgress(progress: () -> Float, modifier: Modifier = Modifier) {
    LinearProgressIndicator(
        progress = progress,
        modifier = modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(50)),
        color = PaideuoMint,
        trackColor = PaideuoTrack,
        gapSize = 0.dp,
        drawStopIndicator = {},
    )
}

@Composable
internal fun WorkoutTile(type: String?, active: Boolean = false) {
    Box(
        Modifier.size(if (active) 41.dp else 38.dp).background(
            when (type) {
                "mobility" -> Color(0xFF2B2941)
                "conditioning", "aerobic" -> Color(0xFF342B21)
                else -> if (active) Color(0xFF135655) else Color(0xFF143B39)
            },
            MaterialTheme.shapes.medium,
        ),
        contentAlignment = Alignment.Center,
    ) {
        val tint = when (type) {
            "mobility" -> Color(0xFFC7B8FF)
            "conditioning", "aerobic" -> Color(0xFFE8BD86)
            else -> PaideuoMint
        }
        ScheduleGlyph(type, tint, Modifier.size(20.dp))
    }
}

internal enum class PaideuoIcon(val drawable: Int) {
    Back(R.drawable.ic_arrow_back), Forward(R.drawable.ic_arrow_forward),
    More(R.drawable.ic_more), Minus(R.drawable.ic_remove), Plus(R.drawable.ic_add),
    Play(R.drawable.ic_play), Pause(R.drawable.ic_pause), Check(R.drawable.ic_check),
    Clock(R.drawable.ic_clock), Train(R.drawable.ic_train),
}

@Composable
internal fun PaideuoGlyph(icon: PaideuoIcon, modifier: Modifier = Modifier, tint: Color = Color.Unspecified) {
    val painter = painterResource(icon.drawable)
    if (tint == Color.Unspecified) Icon(painter, null, modifier.size(18.dp))
    else Icon(painter, null, modifier.size(18.dp), tint)
}

@Composable
internal fun PaideuoHeader(
    backLabel: String? = null,
    onBack: (() -> Unit)? = null,
    enabled: Boolean = true,
    showTrain: Boolean = true,
    trailing: @Composable () -> Unit = {},
) {
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
        if (onBack != null && backLabel != null) {
            TextButton(onClick = onBack, enabled = enabled) {
                PaideuoGlyph(PaideuoIcon.Back)
                Text(backLabel, Modifier.padding(start = 4.dp))
            }
        } else {
            PaideuoBrand()
        }
        Spacer(Modifier.weight(1f))
        if (showTrain) {
            PaideuoGlyph(PaideuoIcon.Train, tint = MaterialTheme.colorScheme.onSurfaceVariant)
            Text("TRAIN", Modifier.padding(start = 4.dp), style = MaterialTheme.typography.labelSmall)
        }
        trailing()
    }
}

@Composable
internal fun PaideuoTitle(
    title: String,
    context: String,
    subtitle: String? = null,
    modifier: Modifier = Modifier,
    titleStyle: TextStyle = MaterialTheme.typography.headlineLarge,
) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(context.uppercase(Locale.getDefault()), color = PaideuoMint, style = MaterialTheme.typography.labelLarge)
        Text(title, Modifier.semantics { heading() }, style = titleStyle)
        subtitle?.let {
            Text(it, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

@Composable
internal fun PaideuoScreen(
    header: @Composable () -> Unit,
    footer: (@Composable () -> Unit)? = null,
    scroll: ScrollState = rememberScrollState(),
    footerDivider: Boolean = true,
    contentSpacing: Dp = 14.dp,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(Modifier.fillMaxSize().imePadding()) {
        header()
        Column(
            Modifier.weight(1f).fillMaxWidth().verticalScroll(scroll).padding(vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(contentSpacing),
            content = content,
        )
        if (footer != null) {
            if (footerDivider) HorizontalDivider()
            Column(Modifier.fillMaxWidth().padding(vertical = 8.dp)) { footer() }
        }
    }
}

@Composable
internal fun PaideuoChoice(
    label: String, picked: Boolean, enabled: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit,
) {
    Surface(
        onClick = onClick, enabled = enabled, modifier = modifier.heightIn(min = 48.dp)
            .semantics { selected = picked }, shape = MaterialTheme.shapes.medium,
        color = if (picked) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceVariant,
    ) {
        Box(Modifier.padding(horizontal = 8.dp, vertical = 4.dp), contentAlignment = Alignment.Center) {
            Text(label, style = MaterialTheme.typography.labelLarge)
        }
    }
}

@Composable
internal fun PaideuoStatus(label: String, icon: PaideuoIcon? = null) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        if (icon != null) PaideuoGlyph(icon, tint = PaideuoMint)
        Text(label.uppercase(Locale.getDefault()), color = PaideuoMint, style = MaterialTheme.typography.labelSmall)
    }
}
