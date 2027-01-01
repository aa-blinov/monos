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
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.OpenableColumns
import android.util.Base64
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.View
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
import android.widget.Button
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.content.ContextCompat
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class MainActivity : AppCompatActivity() {

    private lateinit var rootLayout: FrameLayout
    private lateinit var webView: WebView
    private lateinit var lockOverlay: FrameLayout
    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioExecutor = Executors.newSingleThreadExecutor()

    private var fileUploadCallback: ValueCallback<Array<Uri>>? = null
    private var pendingPermissionRequest: PermissionRequest? = null
    private var connectivityManager: ConnectivityManager? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    @Volatile private var currentHostTrusted = false
    private var pageReady = false
    private var splashStartedAt = 0L
    private var showingOffline = false
    private var lastRequestedUrl = BuildConfig.MONOS_BASE_URL + "/"
    private var currentBgColor = Color.parseColor("#FBF8F1")
    private var currentIsDark = false
    private var updateCheckedThisSession = false

    private val pendingSharedFilesLock = Any()
    private val pendingSharedFiles = ArrayDeque<String>()

    // True from the moment a share arrives until the page takes it: a restart in between reads it again.
    @Volatile
    private var shareUnclaimed = false

    private var biometricUnlocked = false
    private var biometricPromptShowing = false
    private var lastBackgroundedAt = 0L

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
        lockOverlay = buildLockOverlay()
        rootLayout.addView(lockOverlay)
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

        // Android hands the same intent back when it rebuilds the activity or opens it from recents. A share
        // that was already saved must not become a second note.
        val fromHistory = (intent?.flags ?: 0) and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        val freshIntent = if (savedInstanceState == null && !fromHistory) intent else null
        if (freshIntent != null) {
            handleIncomingMediaIntent(freshIntent)
        } else if (savedInstanceState?.getBoolean(KEY_SHARE_UNCLAIMED) == true) {
            handleIncomingMediaIntent(intent)
        }
        if (savedInstanceState != null && webView.restoreState(savedInstanceState) != null) {
            pageReady = true
        } else {
            loadMonosUrl(resolveIntentUrl(freshIntent) ?: (BuildConfig.MONOS_BASE_URL + "/"))
        }

        if (isBiometricLockEnabled() && isBiometricAvailable()) {
            pageReady = true
            lockOverlay.visibility = View.VISIBLE
            promptBiometricUnlock()
        } else {
            biometricUnlocked = true
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (handleIncomingMediaIntent(intent)) return
        val url = resolveIntentUrl(intent) ?: return
        loadMonosUrl(url)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean(KEY_SHARE_UNCLAIMED, shareUnclaimed)
        if (!showingOffline) {
            webView.saveState(outState)
        }
    }

    override fun onPause() {
        isForeground.set(false)
        super.onPause()
        CookieManager.getInstance().flush()
    }

    override fun onStop() {
        super.onStop()
        if (!biometricPromptShowing && biometricUnlocked) {
            lastBackgroundedAt = SystemClock.elapsedRealtime()
        }
    }

    override fun onDestroy() {
        unregisterNetworkMonitor()
        ioExecutor.shutdownNow()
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
                currentHostTrusted = isTrustedUrl(url)
                if (url != null && !url.startsWith(OFFLINE_ASSET_URL)) {
                    showingOffline = false
                }
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                pageReady = true
                currentHostTrusted = isTrustedUrl(url)
                if (currentHostTrusted) {
                    val hasPendingFiles = synchronized(pendingSharedFilesLock) { pendingSharedFiles.isNotEmpty() }
                    if (hasPendingFiles) {
                        webView.evaluateJavascript("window.__monosOnSharedFiles && window.__monosOnSharedFiles();", null)
                    }
                    if (!updateCheckedThisSession) {
                        updateCheckedThisSession = true
                        UpdateChecker.checkAsync(this@MainActivity, force = false) { info ->
                            dispatchUpdateInfoToWeb(info, fromManualCheck = false)
                        }
                    }
                }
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
        currentHostTrusted = false
        pageReady = true
        webView.loadUrl(OFFLINE_ASSET_URL)
    }

    private fun isTrustedUrl(url: String?): Boolean {
        if (url.isNullOrBlank()) return false
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return false
        return uri.scheme.equals("https", ignoreCase = true)
            && uri.host.equals(BuildConfig.MONOS_HOST, ignoreCase = true)
    }

    private fun handleIncomingMediaIntent(intent: Intent?): Boolean {
        if (intent == null) return false
        val action = intent.action
        val type = intent.type
        if (action == Intent.ACTION_SEND && type == "text/plain") return false
        if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return false
        val uris = mutableListOf<Uri>()
        if (action == Intent.ACTION_SEND) {
            val streamUri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                @Suppress("DEPRECATION")
                intent.getParcelableExtra(Intent.EXTRA_STREAM)
            }
            if (streamUri != null) uris.add(streamUri)
        } else {
            val list = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                @Suppress("DEPRECATION")
                intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
            }
            if (list != null) uris.addAll(list)
        }
        if (uris.isEmpty()) return false
        val title = intent.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty().trim()
        val text = intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty().trim()
        val limited = uris.take(MAX_SHARED_FILES)
        shareUnclaimed = true
        ioExecutor.execute {
            val filesArray = JSONArray()
            // The files cross into the page as one string, so the limit is on all of them together.
            var budget = MAX_SHARED_TOTAL_BYTES
            for ((index, uri) in limited.withIndex()) {
                val (entry, size) = readSharedFile(uri, index, minOf(budget, MAX_SHARED_FILE_BYTES)) ?: continue
                budget -= size
                filesArray.put(entry)
            }
            val payload = runCatching {
                JSONObject()
                    .put("title", title)
                    .put("text", text)
                    .put("files", filesArray)
                    .toString()
            }.getOrNull()
            val skipped = if (payload == null) uris.size else uris.size - filesArray.length()
            if (skipped > 0) {
                mainHandler.post {
                    Toast.makeText(
                        applicationContext,
                        getString(R.string.share_files_skipped, skipped, uris.size),
                        Toast.LENGTH_LONG,
                    ).show()
                }
            }
            if (payload == null || (filesArray.length() == 0 && title.isEmpty() && text.isEmpty())) {
                shareUnclaimed = false
                return@execute
            }
            synchronized(pendingSharedFilesLock) {
                pendingSharedFiles.addLast(payload)
            }
            mainHandler.post {
                if (!isDestroyed && pageReady && currentHostTrusted) {
                    webView.evaluateJavascript("window.__monosOnSharedFiles && window.__monosOnSharedFiles();", null)
                }
            }
        }
        return true
    }

    private fun readSharedFile(uri: Uri, index: Int, maxBytes: Int): Pair<JSONObject, Int>? {
        return runCatching {
            val mime = contentResolver.getType(uri)?.takeIf { it.isNotBlank() } ?: "application/octet-stream"
            var displayName = ""
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val col = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (col >= 0) displayName = cursor.getString(col).orEmpty().trim()
                }
            }
            if (displayName.isEmpty()) {
                val ext = android.webkit.MimeTypeMap.getSingleton().getExtensionFromMimeType(mime)
                displayName = if (!ext.isNullOrBlank()) "shared-${index + 1}.$ext" else "shared-${index + 1}"
            }
            val stream = contentResolver.openInputStream(uri) ?: return@runCatching null
            val out = ByteArrayOutputStream()
            stream.use { input ->
                val buf = ByteArray(16 * 1024)
                var total = 0
                while (true) {
                    val read = input.read(buf)
                    if (read <= 0) break
                    total += read
                    if (total > maxBytes) return@runCatching null
                    out.write(buf, 0, read)
                }
            }
            val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
            JSONObject()
                .put("name", displayName)
                .put("mime", mime)
                .put("base64", b64) to out.size()
        }.getOrNull()
    }

    private fun buildLockOverlay(): FrameLayout {
        val overlay = FrameLayout(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
            setBackgroundColor(currentBgColor)
            visibility = View.GONE
            isClickable = true
            isFocusable = true
        }
        val unlockBtn = Button(this).apply {
            text = getString(R.string.biometric_title)
            setOnClickListener { promptBiometricUnlock() }
        }
        overlay.addView(
            unlockBtn,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER,
            ),
        )
        return overlay
    }

    private fun allowedAuthenticators(): Int {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL
        } else {
            BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL
        }
    }

    private fun isBiometricAvailable(): Boolean {
        val res = BiometricManager.from(this).canAuthenticate(allowedAuthenticators())
        return res == BiometricManager.BIOMETRIC_SUCCESS
    }

    private fun isBiometricLockEnabled(): Boolean {
        return getSharedPreferences(PREFS_NAME, MODE_PRIVATE).getBoolean(KEY_BIOMETRIC_LOCK, false)
    }

    private fun promptBiometricUnlock() {
        if (biometricPromptShowing || isDestroyed || isFinishing) return
        biometricPromptShowing = true
        val executor = ContextCompat.getMainExecutor(this)
        val prompt = BiometricPrompt(
            this,
            executor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    biometricPromptShowing = false
                    biometricUnlocked = true
                    lastBackgroundedAt = 0L
                    lockOverlay.visibility = View.GONE
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    biometricPromptShowing = false
                    lockOverlay.visibility = View.VISIBLE
                }

                override fun onAuthenticationFailed() {
                    // Keep overlay visible so user can retry.
                }
            },
        )
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(getString(R.string.biometric_title))
            .setSubtitle(getString(R.string.biometric_subtitle))
            .setAllowedAuthenticators(allowedAuthenticators())
            .build()
        runCatching { prompt.authenticate(info) }.onFailure {
            biometricPromptShowing = false
        }
    }

    private fun dispatchUpdateInfoToWeb(info: UpdateInfo?, fromManualCheck: Boolean) {
        val payload = JSONObject().apply {
            put("currentVersion", BuildConfig.VERSION_NAME)
            put("manual", fromManualCheck)
            if (info == null) {
                put("available", false)
                put("error", true)
            } else {
                put("available", info.available)
                put("version", info.version)
                put("downloadUrl", info.downloadUrl)
            }
        }
        val json = payload.toString()
        mainHandler.post {
            if (isDestroyed || !currentHostTrusted) return@post
            webView.evaluateJavascript("window.__monosOnUpdateCheckResult && window.__monosOnUpdateCheckResult($json);", null)
            if (info?.available == true) {
                webView.evaluateJavascript("window.__monosOnUpdateAvailable && window.__monosOnUpdateAvailable($json);", null)
            }
        }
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
        if (::lockOverlay.isInitialized) lockOverlay.setBackgroundColor(bgColor)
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
                if (!currentHostTrusted) return@post
                OfflineSyncWorker.schedule(applicationContext, pendingCount)
            }
        }

        @JavascriptInterface
        fun consumePendingSharedFiles(): String {
            if (!currentHostTrusted) return ""
            return synchronized(pendingSharedFilesLock) {
                val out = pendingSharedFiles.removeFirstOrNull() ?: ""
                if (pendingSharedFiles.isEmpty()) shareUnclaimed = false
                out
            }
        }

        @JavascriptInterface
        fun isBiometricAvailable(): Boolean {
            if (!currentHostTrusted) return false
            return this@MainActivity.isBiometricAvailable()
        }

        @JavascriptInterface
        fun isBiometricLockEnabled(): Boolean {
            if (!currentHostTrusted) return false
            return this@MainActivity.isBiometricLockEnabled()
        }

        @JavascriptInterface
        fun setBiometricLockEnabled(enabled: Boolean) {
            if (!currentHostTrusted) return
            getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_BIOMETRIC_LOCK, enabled)
                .apply()
            if (enabled) {
                biometricUnlocked = true
                MonosQuickWidgetProvider.saveAndRefresh(applicationContext, EMPTY_WIDGET_JSON)
            }
        }

        @JavascriptInterface
        fun updateWidgetData(json: String?) {
            if (!currentHostTrusted) return
            if (json.isNullOrBlank() || json.length > MAX_WIDGET_JSON_LEN) return
            // The home screen stays outside the lock, so with the lock on it must not name the notes.
            val visible = if (this@MainActivity.isBiometricLockEnabled()) EMPTY_WIDGET_JSON else json
            MonosQuickWidgetProvider.saveAndRefresh(applicationContext, visible)
        }

        @JavascriptInterface
        fun checkForUpdates() {
            if (!currentHostTrusted) return
            UpdateChecker.checkAsync(applicationContext, force = true) { info ->
                dispatchUpdateInfoToWeb(info, fromManualCheck = true)
            }
        }

        @JavascriptInterface
        fun getLatestUpdateInfo(): String {
            if (!currentHostTrusted) return ""
            val cached = UpdateChecker.getCached(applicationContext) ?: return ""
            return JSONObject()
                .put("available", cached.available)
                .put("version", cached.version)
                .put("downloadUrl", cached.downloadUrl)
                .put("currentVersion", BuildConfig.VERSION_NAME)
                .toString()
        }

        @JavascriptInterface
        fun downloadUpdate(url: String?) {
            if (!currentHostTrusted || !UpdateChecker.isSafeApkUrl(url)) return
            mainHandler.post {
                try {
                    val req = DownloadManager.Request(Uri.parse(url)).apply {
                        setMimeType("application/vnd.android.package-archive")
                        setTitle("Monos update")
                        setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                        setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "monos-update.apk")
                    }
                    val dm = getSystemService(DOWNLOAD_SERVICE) as DownloadManager
                    dm.enqueue(req)
                    Toast.makeText(this@MainActivity, R.string.download_started, Toast.LENGTH_SHORT).show()
                } catch (_: Exception) {
                    Toast.makeText(this@MainActivity, R.string.download_failed, Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        isForeground.set(true)
        if (isBiometricLockEnabled() && isBiometricAvailable() && !biometricPromptShowing) {
            val expired = lastBackgroundedAt > 0L
                && (SystemClock.elapsedRealtime() - lastBackgroundedAt) >= BIOMETRIC_RELOCK_MS
            if (!biometricUnlocked || expired) {
                biometricUnlocked = false
                lockOverlay.visibility = View.VISIBLE
                promptBiometricUnlock()
            }
        }
    }

    companion object {
        val isForeground = AtomicBoolean(false)
        private const val OFFLINE_ASSET_URL = "file:///android_asset/offline.html"
        private const val SPLASH_TIMEOUT_MS = 2500L
        private const val PREFS_NAME = "monos_prefs"
        private const val KEY_BIOMETRIC_LOCK = "biometric_lock"
        private const val BIOMETRIC_RELOCK_MS = 30_000L
        private const val MAX_SHARED_FILES = 5
        private const val MAX_SHARED_FILE_BYTES = 15 * 1024 * 1024
        private const val MAX_SHARED_TOTAL_BYTES = 24 * 1024 * 1024
        private const val KEY_SHARE_UNCLAIMED = "share_unclaimed"
        private const val MAX_WIDGET_JSON_LEN = 65_536
        private const val EMPTY_WIDGET_JSON = "{\"items\":[]}"
    }
}
