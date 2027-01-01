package monster.blinov.monos

import android.content.Context
import android.net.Uri
import android.webkit.ServiceWorkerClient
import android.webkit.ServiceWorkerController
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse

/**
 * Scripts, styles and fonts come from the APK. The page itself still comes from the server and names
 * the files it wants: a file this build does not hold, because the site is newer, is loaded as before.
 */
object WebAssets {
    private const val ROOT = "web"

    private val MIME = mapOf(
        "js" to "text/javascript",
        "mjs" to "text/javascript",
        "css" to "text/css",
        "wasm" to "application/wasm",
        "woff2" to "font/woff2",
        "svg" to "image/svg+xml",
        "png" to "image/png",
    )

    private val HEADERS = mapOf(
        "Cache-Control" to "public, max-age=31536000, immutable",
        "X-Content-Type-Options" to "nosniff",
    )

    /**
     * Only names that never change their content: /assets/ carry a hash, fonts are replaced under a new name.
     * Anything else could be served stale.
     */
    fun bundledPath(scheme: String?, host: String?, path: String?): String? {
        if (scheme != "https" || !host.equals(BuildConfig.MONOS_HOST, ignoreCase = true) || path == null) return null
        if (!path.startsWith("/assets/") && !path.startsWith("/fonts/")) return null
        if (".." in path || path.substringAfterLast('.') !in MIME) return null
        return ROOT + path
    }

    fun intercept(context: Context, request: WebResourceRequest): WebResourceResponse? {
        if (request.method != "GET") return null
        val uri: Uri = request.url
        val path = bundledPath(uri.scheme, uri.host, uri.path) ?: return null
        val stream = runCatching { context.assets.open(path) }.getOrNull() ?: return null
        val mime = MIME.getValue(path.substringAfterLast('.'))
        val charset = if (mime.startsWith("text/")) "utf-8" else null
        return WebResourceResponse(mime, charset, 200, "OK", HEADERS, stream)
    }

    /** The service worker makes its own requests, past the WebView's client: after every deploy it fills its cache. */
    fun attachServiceWorker(context: Context) {
        val app = context.applicationContext
        ServiceWorkerController.getInstance().setServiceWorkerClient(
            object : ServiceWorkerClient() {
                override fun shouldInterceptRequest(request: WebResourceRequest) = intercept(app, request)
            },
        )
    }
}
