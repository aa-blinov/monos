package monster.blinov.monos

import android.Manifest
import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.ComponentCallbacks2
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.HapticFeedbackConstants
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.content.ContextCompat
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.util.concurrent.atomic.AtomicBoolean

class MainActivity : AppCompatActivity() {

    private lateinit var rootLayout: FrameLayout
    private lateinit var webView: WebView
    private val mainHandler = Handler(Looper.getMainLooper())

    private var fileUploadCallback: ValueCallback<Array<Uri>>? = null
    private var pendingPermissionRequest: PermissionRequest? = null
    private var connectivityManager: ConnectivityManager? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    private var pageReady = false
    private var splashStartedAt = 0L
    private var showingOffline = false
    private var lastRequestedUrl = BuildConfig.MONOS_BASE_URL + "/"
    private var currentBgColor = Color.parseColor("#FBF8F1")
    private var currentIsDark = false

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val callback = fileUploadCallback
        fileUploadCallback = null
        if (callback == null) return@registerForActivityResult
        if (result.resultCode != RESULT_OK || result.data == null) {
            callback.onReceiveValue(null)
            return@registerForActivityResult
        }
        val uris = mutableListOf<Uri>()
        val clip = result.data?.clipData
        if (clip != null) {
            for (i in 0 until clip.itemCount) {
                clip.getItemAt(i)?.uri?.let { uris.add(it) }
            }
        } else {
            result.data?.data?.let { uris.add(it) }
        }
        callback.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
    }

    private val audioPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        val request = pendingPermissionRequest
        pendingPermissionRequest = null
        if (request == null) return@registerForActivityResult
        if (granted) {
            request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
        } else {
            request.deny()
            Toast.makeText(this, R.string.mic_permission_denied, Toast.LENGTH_SHORT).show()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        val splashScreen = installSplashScreen()
        splashStartedAt = SystemClock.uptimeMillis()
        splashScreen.setKeepOnScreenCondition {
            !pageReady && (SystemClock.uptimeMillis() - splashStartedAt) < SPLASH_TIMEOUT_MS
        }

        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        currentIsDark = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        currentBgColor = ContextCompat.getColor(this, R.color.monos_bg)

        rootLayout = FrameLayout(this).apply {
            setBackgroundColor(currentBgColor)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
            setBackgroundColor(currentBgColor)
            overScrollMode = WebView.OVER_SCROLL_NEVER
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
        }

        rootLayout.addView(webView)
        setContentView(rootLayout)

        ViewCompat.setOnApplyWindowInsetsListener(rootLayout) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars()
                    or WindowInsetsCompat.Type.displayCutout()
                    or WindowInsetsCompat.Type.ime(),
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        applySystemBars(currentBgColor, currentIsDark)

        configureWebView()
        registerBackNavigation()
        registerNetworkMonitor()

        val initialUrl = resolveIntentUrl(intent) ?: (BuildConfig.MONOS_BASE_URL + "/")
        if (savedInstanceState != null && intent?.action == Intent.ACTION_MAIN) {
            webView.restoreState(savedInstanceState)
            pageReady = true
        } else {
            loadMonosUrl(initialUrl)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val url = resolveIntentUrl(intent) ?: return
        loadMonosUrl(url)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (!showingOffline) {
            webView.saveState(outState)
        }
    }

    override fun onPause() {
        isForeground.set(false)
        super.onPause()
        CookieManager.getInstance().flush()
    }

    override fun onDestroy() {
        unregisterNetworkMonitor()
        fileUploadCallback?.onReceiveValue(null)
        fileUploadCallback = null
        pendingPermissionRequest?.deny()
        pendingPermissionRequest = null
        webView.stopLoading()
        webView.removeJavascriptInterface("MonosAndroid")
        rootLayout.removeView(webView)
        webView.destroy()
        super.onDestroy()
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN || level == ComponentCallbacks2.TRIM_MEMORY_BACKGROUND) {
            mainHandler.post {
                if (!isDestroyed) {
                    webView.evaluateJavascript("window.__monosTrimMemory && window.__monosTrimMemory();", null)
                    webView.clearCache(false)
                }
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, true)

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(webView, false)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            allowFileAccess = false
            allowContentAccess = true
            safeBrowsingEnabled = true
            mediaPlaybackRequiresUserGesture = false
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            textZoom = 100
            val defaultUa = userAgentString.replace("; wv)", ")")
            userAgentString = "$defaultUa MonosAndroid/${BuildConfig.VERSION_NAME}"
        }

        webView.addJavascriptInterface(MonosAndroidBridge(), "MonosAndroid")

        webView.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                if (url != null && !url.startsWith(OFFLINE_ASSET_URL)) {
                    showingOffline = false
                }
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                pageReady = true
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError,
            ) {
                super.onReceivedError(view, request, error)
                if (request.isForMainFrame && request.url.host == BuildConfig.MONOS_HOST) {
                    if (!isOnline() && view.settings.cacheMode != WebSettings.LOAD_CACHE_ELSE_NETWORK) {
                        view.settings.cacheMode = WebSettings.LOAD_CACHE_ELSE_NETWORK
                        view.loadUrl(request.url.toString())
                        return
                    }
                    showOfflinePage()
                }
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val uri = request.url ?: return true
                val scheme = uri.scheme?.lowercase() ?: return true

                if (scheme == "https" && uri.host.equals(BuildConfig.MONOS_HOST, ignoreCase = true)) {
                    return false
                }
                if (scheme == "mailto" || scheme == "tel") {
                    runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
                    return true
                }
                if (scheme == "https" || scheme == "http") {
                    openExternalCustomTab(uri)
                    return true
                }
                return true
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                val originHost = request.origin?.host
                val isTrusted = request.origin?.scheme.equals("https", ignoreCase = true)
                    && originHost.equals(BuildConfig.MONOS_HOST, ignoreCase = true)
                val wantsAudio = request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                if (!isTrusted || !wantsAudio) {
                    request.deny()
                    return
                }
                runOnUiThread {
                    if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                    } else {
                        pendingPermissionRequest?.deny()
                        pendingPermissionRequest = request
                        audioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                    }
                }
            }

            override fun onShowFileChooser(
                webView: WebView,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams,
            ): Boolean {
                fileUploadCallback?.onReceiveValue(null)
                fileUploadCallback = filePathCallback
                val acceptTypes = fileChooserParams.acceptTypes?.filter { it.isNotBlank() }.orEmpty()
                val chooser = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = if (acceptTypes.size == 1) acceptTypes.first() else "*/*"
                    if (acceptTypes.size > 1) {
                        putExtra(Intent.EXTRA_MIME_TYPES, acceptTypes.toTypedArray())
                    }
                    if (fileChooserParams.mode == FileChooserParams.MODE_OPEN_MULTIPLE) {
                        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                }
                return try {
                    fileChooserLauncher.launch(Intent.createChooser(chooser, null))
                    true
                } catch (_: Exception) {
                    fileUploadCallback = null
                    false
                }
            }
        }

        webView.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            if (!url.startsWith("https://")) return@setDownloadListener
            try {
                val request = DownloadManager.Request(Uri.parse(url)).apply {
                    setMimeType(mimeType)
                    val cookies = CookieManager.getInstance().getCookie(url)
                    if (!cookies.isNullOrBlank()) addRequestHeader("Cookie", cookies)
                    addRequestHeader("User-Agent", userAgent)
                    val filename = URLUtil.guessFileName(url, contentDisposition, mimeType)
                    setTitle(filename)
                    setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename)
                }
                val dm = getSystemService(DOWNLOAD_SERVICE) as DownloadManager
                dm.enqueue(request)
                Toast.makeText(this, R.string.download_started, Toast.LENGTH_SHORT).show()
            } catch (_: Exception) {
                Toast.makeText(this, R.string.download_failed, Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun registerBackNavigation() {
        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (!showingOffline && webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                    }
                }
            },
        )
    }

    private fun registerNetworkMonitor() {
        val cm = getSystemService(CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        connectivityManager = cm
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                mainHandler.post {
                    if (isDestroyed) return@post
                    webView.settings.cacheMode = WebSettings.LOAD_DEFAULT
                    if (showingOffline) {
                        loadMonosUrl(lastRequestedUrl)
                    } else {
                        webView.evaluateJavascript("window.__monosOnOnline && window.__monosOnOnline();", null)
                    }
                }
            }

            override fun onLost(network: Network) {
                mainHandler.post {
                    if (isDestroyed || isOnline()) return@post
                    webView.settings.cacheMode = WebSettings.LOAD_CACHE_ELSE_NETWORK
                    if (!showingOffline) {
                        webView.evaluateJavascript("window.__monosOnOffline && window.__monosOnOffline();", null)
                    }
                }
            }
        }
        networkCallback = callback
        runCatching { cm.registerDefaultNetworkCallback(callback) }
    }

    private fun unregisterNetworkMonitor() {
        val cb = networkCallback ?: return
        runCatching { connectivityManager?.unregisterNetworkCallback(cb) }
        networkCallback = null
    }

    private fun isOnline(): Boolean {
        val cm = getSystemService(CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return true
        val net = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(net) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    private fun loadMonosUrl(url: String) {
        lastRequestedUrl = url
        showingOffline = false
        // In airplane mode, prefer cached shell/SW + IndexedDB so cold launch still opens notes.
        // onReceivedError falls back to offline.html only when no cached shell exists yet.
        webView.settings.cacheMode = if (isOnline()) {
            WebSettings.LOAD_DEFAULT
        } else {
            WebSettings.LOAD_CACHE_ELSE_NETWORK
        }
        webView.loadUrl(url)
    }

    private fun showOfflinePage() {
        showingOffline = true
        pageReady = true
        webView.loadUrl(OFFLINE_ASSET_URL)
    }

    private fun resolveIntentUrl(intent: Intent?): String? {
        if (intent == null) return null
        if (intent.action == Intent.ACTION_SEND && intent.type == "text/plain") {
            val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty().trim()
            val sharedTitle = intent.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty().trim()
            if (sharedText.isEmpty() && sharedTitle.isEmpty()) return null
            val uri = Uri.parse(BuildConfig.MONOS_BASE_URL + "/").buildUpon().apply {
                if (sharedTitle.isNotEmpty()) appendQueryParameter("shareTitle", sharedTitle)
                if (sharedText.isNotEmpty()) appendQueryParameter("shareText", sharedText)
            }.build()
            return uri.toString()
        }
        if (intent.action == Intent.ACTION_VIEW) {
            val data = intent.data ?: return null
            if (data.scheme.equals("https", ignoreCase = true)
                && data.host.equals(BuildConfig.MONOS_HOST, ignoreCase = true)
            ) {
                return data.toString()
            }
        }
        return null
    }

    private fun applySystemBars(bgColor: Int, isDark: Boolean) {
        currentBgColor = bgColor
        currentIsDark = isDark
        rootLayout.setBackgroundColor(bgColor)
        webView.setBackgroundColor(bgColor)
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.isAppearanceLightStatusBars = !isDark
        controller.isAppearanceLightNavigationBars = !isDark
    }

    private fun openExternalCustomTab(uri: Uri) {
        try {
            val schemeParams = CustomTabColorSchemeParams.Builder()
                .setToolbarColor(currentBgColor)
                .setNavigationBarColor(currentBgColor)
                .build()
            CustomTabsIntent.Builder()
                .setDefaultColorSchemeParams(schemeParams)
                .setShowTitle(true)
                .build()
                .launchUrl(this, uri)
        } catch (_: Exception) {
            runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
        }
    }

    private inner class MonosAndroidBridge {
        @JavascriptInterface
        fun setSystemBars(bgHex: String?, isDark: Boolean) {
            val parsed = runCatching { Color.parseColor(bgHex ?: return@runCatching null) }.getOrNull() ?: return
            mainHandler.post {
                val activeUrl = webView.url ?: return@post
                val uri = Uri.parse(activeUrl)
                if (!uri.host.equals(BuildConfig.MONOS_HOST, ignoreCase = true)) return@post
                applySystemBars(parsed, isDark)
            }
        }

        @JavascriptInterface
        fun haptic(kind: String?) {
            mainHandler.post {
                val feedback = when (kind) {
                    "confirm" -> HapticFeedbackConstants.CONFIRM
                    "long" -> HapticFeedbackConstants.LONG_PRESS
                    else -> HapticFeedbackConstants.KEYBOARD_TAP
                }
                webView.performHapticFeedback(feedback)
            }
        }

        @JavascriptInterface
        fun retry() {
            mainHandler.post {
                loadMonosUrl(lastRequestedUrl)
            }
        }

        @JavascriptInterface
        fun scheduleBackgroundSync(pendingCount: Int) {
            mainHandler.post {
                val activeUrl = webView.url ?: return@post
                val uri = Uri.parse(activeUrl)
                if (!uri.host.equals(BuildConfig.MONOS_HOST, ignoreCase = true)) return@post
                OfflineSyncWorker.schedule(applicationContext, pendingCount)
            }
        }
    }

    override fun onResume() {
        super.onResume()
        isForeground.set(true)
    }

    companion object {
        val isForeground = AtomicBoolean(false)
        private const val OFFLINE_ASSET_URL = "file:///android_asset/offline.html"
        private const val SPLASH_TIMEOUT_MS = 2500L
    }
}
