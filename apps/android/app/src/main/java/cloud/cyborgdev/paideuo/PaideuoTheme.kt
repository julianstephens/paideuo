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

internal val PaideuoMint = Color(0xFF40F4DB)
internal val PaideuoTeal = Color(0xFF2DE3CC)
internal val PaideuoPale = Color(0xFFBCEDE8)
internal val PaideuoTrack = Color(0xFF344F51)

private val colors = darkColorScheme(
    primary = PaideuoTeal,
    onPrimary = Color(0xFF080A0B),
    primaryContainer = Color(0xFF0B3233),
    onPrimaryContainer = PaideuoPale,
    secondary = PaideuoPale,
    onSecondary = Color(0xFF080A0B),
    secondaryContainer = Color(0xFF203232),
    onSecondaryContainer = PaideuoPale,
    background = Color(0xFF080A0B),
    onBackground = Color(0xFFF6F7F8),
    surface = Color(0xFF131719),
    onSurface = Color(0xFFF6F7F8),
    surfaceVariant = Color(0xFF213434),
    onSurfaceVariant = Color(0xFFDCE8EB),
    surfaceContainer = Color(0xFF131719),
    surfaceContainerHigh = Color(0xFF1A1E20),
    surfaceContainerHighest = Color(0xFF213434),
    outline = Color(0xFF727D80),
    outlineVariant = Color(0xFF303538),
)

private val shapes = Shapes(
    extraSmall = RoundedCornerShape(6.dp),
    small = RoundedCornerShape(8.dp),
    medium = RoundedCornerShape(10.dp),
    large = RoundedCornerShape(12.dp),
    extraLarge = RoundedCornerShape(14.dp),
)

private val typography = Typography().run {
    copy(
        displayMedium = displayMedium.copy(fontWeight = FontWeight.Bold),
        displaySmall = displaySmall.copy(fontWeight = FontWeight.Bold),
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
