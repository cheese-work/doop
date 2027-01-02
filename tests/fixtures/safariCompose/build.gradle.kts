plugins {
    kotlin("multiplatform") version "2.4.21"
    kotlin("plugin.compose") version "2.4.21"
    id("org.jetbrains.compose") version "1.12.2"
}

@OptIn(org.jetbrains.kotlin.gradle.ExperimentalWasmDsl::class)
kotlin {
    wasmJs {
        browser {
            commonWebpackConfig {
                outputFileName = "fixture.js"
            }
        }
        binaries.executable()
    }
    sourceSets.wasmJsMain.dependencies {
        implementation("org.jetbrains.compose.foundation:foundation:1.12.2")
    }
}
