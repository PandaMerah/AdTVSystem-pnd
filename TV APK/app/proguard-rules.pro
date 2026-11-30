-keepattributes *Annotation*
-keepclassmembers class com.adtv.kiosk.MainActivity$KioskJsBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.adtv.kiosk.logic.** { *; }
