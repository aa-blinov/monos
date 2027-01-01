# Preserve JS bridge entry points invoked from web content.
-keepclassmembers class monster.blinov.monos.MainActivity$MonosAndroidBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes JavascriptInterface
-keepattributes *Annotation*
