package cloud.cyborgdev.paideuo

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.PathParser

@Composable
internal fun ScheduleGlyph(name: String?, color: Color, modifier: Modifier) {
    Canvas(modifier) {
        scale(size.width / 24f, size.height / 24f, pivot = Offset.Zero) {
            val stroke = Stroke(1.8f, cap = StrokeCap.Round, join = StrokeJoin.Round)
            fun path(data: String) = PathParser().parsePathString(data).toPath()
            when (name) {
                "brand" -> drawPath(path(
                    "M2,22 L5.2,14 Q6.4,10.8 9.8,10.8 H16 Q17,10.8 17.4,9.5 L17.8,8.3 H7.2 " +
                        "L8.3,5.4 Q9.1,3.1 11.9,3.1 H19.4 Q23.9,3.1 22.8,7.6 L21.8,10.8 " +
                        "Q20.4,16 15.6,16 H10 L8.6,19.5 Q7.7,22 5.2,22 Z",
                ), color)
                "strength" -> drawPath(path(
                    "M8,5 V19 M4,8 V16 M16,5 V19 M20,8 V16 M2,12 H4 M8,12 H16 M20,12 H22",
                ), color, style = stroke)
                "mobility" -> drawPath(path("M2,18 L8,7 L14,18 Z M12,14 L16,9 L22,18 H14"), color, style = stroke)
                "conditioning", "aerobic" -> drawPath(path("M2,15 H7 L10,9 L13,13 H22"), color, style = stroke)
                "climbing" -> drawPath(path("M2,20 L9,7 L13,14 L16,5 L22,20 Z M7,11 L9,13 L11,11"), color, style = stroke)
                else -> drawPath(path("M2,12 H7 L10,6 L14,18 L17,12 H22"), color, style = stroke)
            }
        }
    }
}
