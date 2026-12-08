package cloud.cyborgdev.paideuo

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun PaideuoBrand(modifier: Modifier = Modifier) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        ScheduleGlyph("brand", PaideuoMint, Modifier.size(24.dp))
        Text("Paideuo", fontSize = 19.sp, lineHeight = 23.sp, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onBackground)
    }
}

@Composable
internal fun PaideuoPanel(
    modifier: Modifier = Modifier,
    highlighted: Boolean = false,
    horizontalAlignment: Alignment.Horizontal = Alignment.Start,
    content: @Composable ColumnScope.() -> Unit,
) {
    val shape = MaterialTheme.shapes.large
    val colors = MaterialTheme.colorScheme
    val background = if (highlighted) {
        Modifier.background(Brush.linearGradient(listOf(colors.primaryContainer, Color(0xFF071516))))
    } else {
        Modifier.background(colors.surface)
    }
    Column(
        modifier.fillMaxWidth().clip(shape).then(background)
            .border(1.dp, if (highlighted) Color(0xFF245653) else colors.outlineVariant, shape)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
        horizontalAlignment = horizontalAlignment,
        content = content,
    )
}

@Composable
internal fun PaideuoProgress(progress: () -> Float, modifier: Modifier = Modifier) {
    LinearProgressIndicator(
        progress = progress,
        modifier = modifier.fillMaxWidth().height(9.dp).clip(RoundedCornerShape(50)),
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
            if (active) Color(0xFF135655) else Color(0xFF213434), RoundedCornerShape(10.dp),
        ),
        contentAlignment = Alignment.Center,
    ) {
        ScheduleGlyph(type, if (type == "strength") PaideuoMint else PaideuoPale, Modifier.size(24.dp))
    }
}
