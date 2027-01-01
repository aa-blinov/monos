package monster.blinov.monos

import android.annotation.SuppressLint
import android.content.Context
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.TimeUnit

class OfflineSyncWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    private class BgSyncBridge(private val onDone: (Int, Boolean) -> Unit) {
        @JavascriptInterface
        fun onComplete(remaining: Int, conflicts: Int, ok: Boolean) {
            onDone(remaining, ok)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override suspend fun doWork(): Result {
        if (MainActivity.isForeground.get()) {
            return Result.success()
        }

        val outcome = CompletableDeferred<Pair<Int, Boolean>>()
        var webView: WebView? = null
        try {
            val result = withContext(Dispatchers.Main) {
                WebAssets.attachServiceWorker(applicationContext)
                val view = WebView(applicationContext).apply {
                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = true
                    settings.databaseEnabled = true
                    settings.cacheMode = WebSettings.LOAD_DEFAULT
                    settings.userAgentString = settings.userAgentString + " MonosAndroid/" + BuildConfig.VERSION_NAME
                    CookieManager.getInstance().setAcceptCookie(true)
                    CookieManager.getInstance().setAcceptThirdPartyCookies(this, false)
                    webViewClient = object : WebViewClient() {
                        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                            WebAssets.intercept(applicationContext, request)

                        override fun onReceivedError(
                            view: WebView,
                            request: WebResourceRequest,
                            error: WebResourceError,
                        ) {
                            super.onReceivedError(view, request, error)
                            if (request.isForMainFrame) {
                                outcome.complete(1 to false)
                            }
                        }
                    }
                    addJavascriptInterface(
                        BgSyncBridge { remaining, ok -> outcome.complete(remaining to ok) },
                        "MonosBgSync",
                    )
                }
                webView = view
                view.loadUrl(BuildConfig.MONOS_BASE_URL + "/?bgSync=1")
                withTimeoutOrNull(SYNC_TIMEOUT_MS) { outcome.await() }
            }
            if (result != null && result.second && result.first == 0) {
                return Result.success()
            }
            return Result.retry()
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: Exception) {
            return Result.retry()
        } finally {
            withContext(NonCancellable + Dispatchers.Main) {
                webView?.let { view ->
                    runCatching { view.stopLoading() }
                    runCatching { view.removeJavascriptInterface("MonosBgSync") }
                    runCatching { view.destroy() }
                }
            }
        }
    }

    companion object {
        const val UNIQUE_WORK_NAME = "monos_offline_sync"
        private const val SYNC_TIMEOUT_MS = 35_000L

        fun schedule(context: Context, pendingCount: Int) {
            val wm = WorkManager.getInstance(context.applicationContext)
            if (pendingCount <= 0) {
                wm.cancelUniqueWork(UNIQUE_WORK_NAME)
                return
            }
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()
            val req = OneTimeWorkRequestBuilder<OfflineSyncWorker>()
                .setConstraints(constraints)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30L, TimeUnit.SECONDS)
                .build()
            wm.enqueueUniqueWork(UNIQUE_WORK_NAME, ExistingWorkPolicy.KEEP, req)
        }
    }
}
