package cloud.cyborgdev.paideuo

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

// Semantic colors from apps/web/src/app/theme.ts.
private val light = lightColorScheme(
    primary = Color(0xFF08665E),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFD9F2ED),
    onPrimaryContainer = Color(0xFF075E56),
    background = Color(0xFFF3F5F7),
    onBackground = Color(0xFF161B23),
    surface = Color.White,
    onSurface = Color(0xFF161B23),
    surfaceVariant = Color(0xFFEAEDF1),
    onSurfaceVariant = Color(0xFF4E5967),
    outline = Color(0xFF64748B),
    outlineVariant = Color(0xFFDCE1E7),
)

private val dark = darkColorScheme(
    primary = Color(0xFF70E5CE),
    onPrimary = Color(0xFF102520),
    primaryContainer = Color(0xFF203D3B),
    onPrimaryContainer = Color(0xFF91ECDB),
    background = Color.Black,
    onBackground = Color(0xFFF2F5F7),
    surface = Color(0xFF111214),
    onSurface = Color(0xFFF2F5F7),
    surfaceVariant = Color(0xFF1B1D20),
    onSurfaceVariant = Color(0xFFAEBACA),
    outline = Color(0xFF8B9EB5),
    outlineVariant = Color(0xFF30343A),
)

private val shapes = Shapes(
    extraSmall = RoundedCornerShape(3.dp),
    small = RoundedCornerShape(4.dp),
    medium = RoundedCornerShape(5.dp),
    large = RoundedCornerShape(6.dp),
    extraLarge = RoundedCornerShape(8.dp),
)

@Composable
fun PaideuoTheme(forceDark: Boolean = false, content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = if (forceDark || isSystemInDarkTheme()) dark else light,
        shapes = shapes,
        typography = Typography(),
        content = content,
    )
}
