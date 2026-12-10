package cloud.cyborgdev.paideuo

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt

/**
 * Gap-aware heart-rate trend chart. The displayed line averages nearby samples
 * without bridging genuine recording gaps; touch inspection still uses raw samples.
 * Each provider/device source is drawn independently.
 */
@Composable
internal fun HeartRateTimeline(recording: HeartRecording, source: HeartSource) {
    val samples = source.samples
    var selected by remember(recording.start, source.label, source.samples.size) {
        mutableIntStateOf(-1)
    }
    val trend = remember(samples, recording.start, recording.stop) {
        heartTrendSegments(samples, recording.start, recording.stop)
    }
    val tint = PaideuoMint
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val maxY = (samples.maxOfOrNull { it.bpm } ?: 180.0).coerceAtLeast(100.0) + 10
    val minY = ((samples.minOfOrNull { it.bpm } ?: 60.0) - 10).coerceAtLeast(0.0)
    val duration = recording.duration.coerceAtLeast(1L)
    PaideuoPanel {
        Text("Heart rate over workout", style = MaterialTheme.typography.titleMedium)
        Text("${source.label} · ${samples.size} samples · averaged trend", color = muted)
        if (samples.isEmpty()) {
            Text("This source contains no in-window heart-rate samples.")
        } else {
            Canvas(Modifier.fillMaxWidth().height(188.dp).pointerInput(samples, duration) {
                detectTapGestures { point ->
                    val target = recording.start + ((point.x / size.width).coerceIn(0f, 1f) * duration).toLong()
                    selected = samples.indices.minByOrNull { kotlin.math.abs(samples[it].time - target) } ?: -1
                }
            }) {
                fun coordinate(sample: HeartSample): Offset {
                    val x = ((sample.time - recording.start).toFloat() / duration).coerceIn(0f, 1f) * size.width
                    val y = (1f - ((sample.bpm - minY) / (maxY - minY)).toFloat()) * size.height
                    return Offset(x, y)
                }
                // Check discontinuities in the original measurements, not the
                // downsampled points: downsampling alone should never break the line.
                trend.forEach { segment ->
                    segment.zipWithNext { previous, next ->
                        drawLine(tint, coordinate(previous), coordinate(next),
                            strokeWidth = 3.dp.toPx())
                    }
                    if (segment.size == 1) {
                        drawCircle(tint, radius = 2.5.dp.toPx(),
                            center = coordinate(segment.first()))
                    }
                }
                samples.getOrNull(selected)?.let {
                    val at = coordinate(it)
                    drawLine(Color.LightGray.copy(alpha = .65f),
                        Offset(at.x, 0f), Offset(at.x, size.height), strokeWidth = 1.dp.toPx())
                    drawCircle(Color.White, radius = 5.dp.toPx(), center = at)
                }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("0:00", color = muted)
                Text(formatHeartOffset(recording.duration), color = muted)
            }
            samples.getOrNull(selected)?.let { sample ->
                Text("${formatHeartOffset(sample.time - recording.start)} · ${sample.bpm.roundToInt()} BPM",
                    style = MaterialTheme.typography.titleMedium)
            } ?: Text("Touch the timeline to inspect a sample.", color = muted)
        }
    }
}
