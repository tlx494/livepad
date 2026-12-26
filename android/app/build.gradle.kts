import java.io.File
import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

fun expandHome(path: String): String =
    if (path == "~" || path.startsWith("~/")) System.getProperty("user.home") + path.drop(1) else path

val versionPropsFile = rootProject.file("version.properties")
val versionProps = Properties().apply { versionPropsFile.inputStream().use { load(it) } }
val appVersionCode = versionProps.getProperty("versionCode")?.trim()?.toInt()
    ?: error("Missing integer versionCode in ${versionPropsFile.name}")
val appVersionName = versionProps.getProperty("versionName")?.trim()?.takeIf { it.isNotEmpty() }
    ?: error("Missing versionName in ${versionPropsFile.name}")

val signingPropsPath = providers.environmentVariable("LIVEPAD_KEYSTORE_PROPERTIES").orNull
    ?.trim()?.takeIf { it.isNotEmpty() }
    ?: "~/.config/livepad/android-signing.properties"
val signingPropsFile = File(expandHome(signingPropsPath))
val signingProps = Properties().apply {
    if (signingPropsFile.isFile) signingPropsFile.inputStream().use { load(it) }
}
val releaseStoreFile: File? = signingProps.getProperty("storeFile")?.trim()?.takeIf { it.isNotEmpty() }?.let { raw ->
    val expanded = File(expandHome(raw))
    if (expanded.isAbsolute) expanded else File(signingPropsFile.parentFile, raw)
}
val releaseStorePassword: String? = signingProps.getProperty("storePassword")?.takeIf { it.isNotEmpty() }
val releaseKeyAlias: String? = signingProps.getProperty("keyAlias")?.trim()?.takeIf { it.isNotEmpty() }
val releaseKeyPassword: String? = signingProps.getProperty("keyPassword")?.takeIf { it.isNotEmpty() }
val hasReleaseSigning = releaseStoreFile != null && releaseStoreFile.isFile &&
    releaseStorePassword != null && releaseKeyAlias != null && releaseKeyPassword != null
val releaseSigningFallbackNote =
    "WARNING: LivePad release build is signed with the DEBUG key (signing properties missing or incomplete at $signingPropsPath)."

android {
    namespace = "com.danielodea.livepad"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        applicationId = "com.danielodea.livepad"
        minSdk = 29
        targetSdk = 37
        versionCode = appVersionCode
        versionName = appVersionName
        // phones only: the code reader is 5 to 6 MB for each kind of processor
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    androidResources {
        localeFilters += listOf("en")
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = releaseStoreFile
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            isDebuggable = false
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            signingConfig = if (hasReleaseSigning) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    packaging {
        resources {
            excludes += setOf(
                "/META-INF/{AL2.0,LGPL2.1}",
                "/META-INF/LICENSE*",
                "/META-INF/NOTICE*",
                "DebugProbesKt.bin",
                "kotlin-tooling-metadata.json",
            )
        }
    }
    sourceSets {
        // Protocol fixtures shared with the server and web client.
        getByName("test").resources.directories.add("../../shared/fixtures")
    }
    testOptions {
        unitTests.isReturnDefaultValues = true
    }
    lint {
        warningsAsErrors = false
        abortOnError = true
        disable += setOf("GradleDependency", "NewerVersionAvailable", "AndroidGradlePluginVersion")
    }
}

if (!hasReleaseSigning) {
    val note = releaseSigningFallbackNote
    tasks.matching { it.name == "packageRelease" }.configureEach {
        doFirst { println(note) }
    }
}

// Every library that goes into the release app, as "group:name:version". android/tools/licences.py makes the
// licence list from it, and LicencesTest fails when the two differ.
val releaseParts = tasks.register<WriteProperties>("releaseParts") {
    description = "Lists the libraries of the release app for the licence list."
    destinationFile = layout.buildDirectory.file("licences/release-parts.properties")
}
androidComponents {
    onVariants(selector().withName("release")) { variant ->
        val parts = variant.runtimeConfiguration.incoming.artifacts.resolvedArtifacts.map { all ->
            all.map { it.id.componentIdentifier.displayName }.distinct().sorted().joinToString(" ")
        }
        releaseParts.configure { property("parts", parts) }
    }
}

tasks.withType<Test>().configureEach {
    systemProperty("livepad.fixtures", rootProject.file("../shared/fixtures").absolutePath)
    val parts = releaseParts.flatMap { it.destinationFile }
    inputs.file(parts).withPathSensitivity(PathSensitivity.NONE)
    inputs.file("src/main/assets/licences/licences.json").withPathSensitivity(PathSensitivity.NONE)
    systemProperty("livepad.releaseParts", layout.buildDirectory.file("licences/release-parts.properties").get().asFile.absolutePath)
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.service)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.foundation)
    implementation(libs.compose.material3)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.ink.authoring)
    implementation(libs.ink.brush)
    implementation(libs.ink.geometry)
    implementation(libs.ink.rendering)
    implementation(libs.ink.strokes)
    implementation(libs.okhttp)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.datastore.preferences)
    // the pairing scanner: the camera, and Google's code reader with its model inside the app
    implementation(libs.camera.camera2)
    implementation(libs.camera.lifecycle)
    implementation(libs.camera.view)
    implementation(libs.camera.mlkit)
    implementation(libs.mlkit.barcode)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)

    androidTestImplementation(libs.test.runner)
    androidTestImplementation(libs.test.junit)
    // the reader LivePad had before, to compare against (CodeReaderTest)
    androidTestImplementation(libs.zxing)
}
