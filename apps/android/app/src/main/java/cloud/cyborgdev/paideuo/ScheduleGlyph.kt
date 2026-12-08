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
                "play" -> drawPath(path("M6,3 Q6,1.5 7.6,2.4 L21,10.5 Q23,11.8 21,13 L7.6,21.6 Q6,22.5 6,21 Z"), color)
                "clock" -> {
                    drawCircle(color, 9.5f, Offset(12f, 12f), style = stroke)
                    drawPath(path("M12,6.5 V12 L16,14.5"), color, style = stroke)
                }
                "strength" -> drawPath(path(
                    "M8.5,15.5 L15.5,8.5 M3.5,12.5 L11.5,20.5 M2,16 L8,22 M2,21 L3.5,19.5 " +
                        "M12.5,3.5 L20.5,11.5 M16,2 L22,8 M19.5,3.5 L21,2",
                ), color, style = stroke)
                "mobility" -> {
                    drawCircle(color, 2.1f, Offset(16.7f, 7.2f))
                    drawPath(path("M15.6,2 Q11,5 9.2,10.1 L6,15.3 L2.8,21.6 M9.2,10.1 L13.6,14.3 L15,21.6 M11,7.6 L14.3,11.5 L18.3,12.6"),
                        color, style = stroke)
                }
                "conditioning" -> {
                    drawCircle(color, 2f, Offset(17.5f, 4.1f))
                    drawPath(path("M16.5,8 L13.7,11.4 L16.2,15.6 L11.3,21 M15.8,8 L11.4,6 L8,8.5 " +
                        "M16.5,8 L19,11.2 L22,10.2 M13.7,11.4 L10.3,12.7 L7.6,17.3 L3.3,18.5"),
                        color, style = stroke)
                }
                "climbing" -> drawPath(path("M2,20 L9,7 L13,14 L16,5 L22,20 Z M7,11 L9,13 L11,11"), color, style = stroke)
                else -> drawPath(path("M2,12 H7 L10,6 L14,18 L17,12 H22"), color, style = stroke)
            }
        }
    }
}
