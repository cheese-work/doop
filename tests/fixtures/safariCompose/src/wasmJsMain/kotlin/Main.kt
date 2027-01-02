import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.ComposeViewport
import kotlin.js.ExperimentalWasmJsInterop

@OptIn(ExperimentalWasmJsInterop::class)
@JsFun("(count) => { document.body.dataset.composeClicks = String(count) }")
external fun recordClicks(count: Int)

@OptIn(ExperimentalComposeUiApi::class)
fun main() {
    ComposeViewport {
        var count by remember { mutableIntStateOf(0) }
        Box(
            Modifier.fillMaxSize().background(Color(0xFF102844)),
            contentAlignment = Alignment.Center,
        ) {
            Box(
                Modifier.size(96.dp)
                    .background(if (count == 0) Color(0xFFE9A739) else Color(0xFF5CD3AB))
                    .clickable { count++ },
            )
        }
        LaunchedEffect(count) { recordClicks(count) }
    }
}
