# LivePad R8 / ProGuard keep rules

# Keep line numbers for crash triage without embedding build-machine file paths.
-renamesourcefileattribute SourceFile
-keepattributes SourceFile,LineNumberTable

# ---------- kotlinx.serialization ----------
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.AnnotationsKt
-keepclassmembers class kotlinx.serialization.json.** {
    *** Companion;
}
-keepclasseswithmembers class kotlinx.serialization.json.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class com.danielodea.livepad.**$$serializer { *; }
-keepclassmembers class com.danielodea.livepad.** {
    *** Companion;
}
-keepclasseswithmembers class com.danielodea.livepad.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep @kotlinx.serialization.Serializable class com.danielodea.livepad.** { *; }

# ---------- androidx.ink (JNI + native callbacks) ----------
-keepclasseswithmembernames,includedescriptorclasses class androidx.ink.** {
    native <methods>;
}
-keep class androidx.ink.nativeloader.** { *; }
-keep @androidx.annotation.Keep class androidx.ink.** { *; }
-keepclassmembers class androidx.ink.** {
    @androidx.annotation.Keep <fields>;
    @androidx.annotation.Keep <methods>;
}

# ---------- CameraX ----------
-keep class * implements androidx.camera.core.CameraXConfig$Provider {
    public <init>();
}
-keep class androidx.camera.camera2.Camera2Config$DefaultProvider { *; }
-keep class androidx.camera.view.PreviewView { *; }
-keep class androidx.camera.view.LifecycleCameraController { *; }
-keep class androidx.camera.mlkit.vision.MlKitAnalyzer { *; }

# ---------- ML Kit bundled barcode reader (JNI + registrar) ----------
-keep class com.google.mlkit.vision.barcode.** { *; }
-keep class com.google.android.libraries.barhopper.** { *; }
-keepclasseswithmembernames,includedescriptorclasses class com.google.android.libraries.barhopper.** {
    native <methods>;
}
-keep class * implements com.google.firebase.components.ComponentRegistrar {
    public <init>();
}

# ---------- OkHttp optional JVM platform bindings ----------
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**

# ---------- Strip verbose/info/warning logcat calls in release ----------
-assumenosideeffects class android.util.Log {
    public static int v(...);
    public static int d(...);
    public static int i(...);
    public static int w(java.lang.String, java.lang.String);
    public static int w(java.lang.String, java.lang.String, java.lang.Throwable);
}
