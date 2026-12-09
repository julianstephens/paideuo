package cloud.cyborgdev.paideuo

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

/** Permission rationale presented by Health Connect on supported Android versions. */
class HealthConnectRationaleActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            PaideuoTheme {
                Surface(color = MaterialTheme.colorScheme.background) {
                    Column(
                        Modifier.fillMaxSize().padding(24.dp),
                        verticalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        Text("Health Connect access", style = MaterialTheme.typography.headlineSmall)
                        Text("Paideuo can read your exercise sessions and heart-rate samples to attach a recording to a completed workout.")
                        Text("Data stays on the device until you explicitly select Import. Once imported, the heart-rate recording is saved to your private Paideuo account for training analysis.")
                        Text("You can revoke access in Android Health Connect settings. No background access or Health Connect write access is requested.")
                        Button(onClick = ::finish) { Text("Close") }
                    }
                }
            }
        }
    }
}
