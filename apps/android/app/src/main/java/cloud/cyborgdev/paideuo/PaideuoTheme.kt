package cloud.cyborgdev.paideuo

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

internal val PaideuoMint = Color(0xFF38E4D0)
internal val PaideuoTeal = Color(0xFF38E4D0)
internal val PaideuoPale = Color(0xFFA8F3EC)
internal val PaideuoTrack = Color(0xFF2A3B3E)

private val colors = darkColorScheme(
    primary = PaideuoTeal,
    onPrimary = Color(0xFF0D1314),
    primaryContainer = Color(0xFF112C2D),
    onPrimaryContainer = PaideuoPale,
    secondary = PaideuoPale,
    onSecondary = Color(0xFF0D1314),
    secondaryContainer = Color(0xFF203232),
    onSecondaryContainer = PaideuoPale,
    background = Color(0xFF0D1314),
    onBackground = Color(0xFFF6F7F8),
    surface = Color(0xFF141C1E),
    onSurface = Color(0xFFF6F7F8),
    surfaceVariant = Color(0xFF192628),
    onSurfaceVariant = Color(0xFFAABDC0),
    surfaceContainer = Color(0xFF141C1E),
    surfaceContainerHigh = Color(0xFF1A1E20),
    surfaceContainerHighest = Color(0xFF192628),
    outline = Color(0xFF727D80),
    outlineVariant = Color(0xFF2B3C40),
)

private val shapes = Shapes(
    extraSmall = RoundedCornerShape(6.dp),
    small = RoundedCornerShape(8.dp),
    medium = RoundedCornerShape(10.dp),
    large = RoundedCornerShape(12.dp),
    extraLarge = RoundedCornerShape(16.dp),
)

private val typography = Typography().run {
    copy(
        displayMedium = displayMedium.copy(fontWeight = FontWeight.Bold),
        displaySmall = displaySmall.copy(fontWeight = FontWeight.Bold),
        headlineLarge = headlineLarge.copy(fontWeight = FontWeight.Bold),
        headlineMedium = headlineMedium.copy(fontWeight = FontWeight.Bold),
        headlineSmall = headlineSmall.copy(fontWeight = FontWeight.Bold),
        titleLarge = titleLarge.copy(fontWeight = FontWeight.SemiBold),
        titleMedium = titleMedium.copy(fontWeight = FontWeight.SemiBold),
        labelLarge = labelLarge.copy(fontWeight = FontWeight.SemiBold),
    )
}

@Composable
fun PaideuoTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = colors, shapes = shapes, typography = typography, content = content)
}
