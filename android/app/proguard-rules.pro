# Preserve JS bridge entry points invoked from web content.
-keepclassmembers class monster.blinov.monos.** {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes JavascriptInterface
-keepattributes *Annotation*
