package monster.blinov.monos

import android.content.Context
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

data class UpdateInfo(
    val version: String,
    val downloadUrl: String,
    val available: Boolean,
)

object UpdateChecker {
    private const val PREFS = "monos_updater"
    private const val KEY_LAST_CHECK = "last_check_ms"
    private const val KEY_VERSION = "latest_version"
    private const val KEY_URL = "download_url"
    private const val CHECK_INTERVAL_MS = 6L * 60L * 60L * 1000L
    private const val LATEST_API = "https://api.github.com/repos/aa-blinov/monos/releases/latest"
    private const val ALLOWED_DOWNLOAD_PREFIX = "https://github.com/aa-blinov/monos/releases/download/"

    private val executor = Executors.newSingleThreadExecutor()

    fun isSafeApkUrl(url: String?): Boolean {
        return !url.isNullOrBlank()
            && url.startsWith(ALLOWED_DOWNLOAD_PREFIX)
            && url.endsWith(".apk")
    }

    fun compareSemver(a: String, b: String): Int {
        val pa = a.removePrefix("v").split(".", "-").map { it.toIntOrNull() ?: 0 }
        val pb = b.removePrefix("v").split(".", "-").map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(pa.size, pb.size, 3)) {
            val va = pa.getOrElse(i) { 0 }
            val vb = pb.getOrElse(i) { 0 }
            if (va != vb) return va.compareTo(vb)
        }
        return 0
    }

    fun getCached(context: Context): UpdateInfo? {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val version = prefs.getString(KEY_VERSION, null) ?: return null
        val url = prefs.getString(KEY_URL, null) ?: return null
        if (!isSafeApkUrl(url)) return null
        val available = compareSemver(version, BuildConfig.VERSION_NAME) > 0
        return UpdateInfo(version = version, downloadUrl = url, available = available)
    }

    fun checkAsync(context: Context, force: Boolean = false, onResult: (UpdateInfo?) -> Unit) {
        val appCtx = context.applicationContext
        val prefs = appCtx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        if (!force && (now - prefs.getLong(KEY_LAST_CHECK, 0L)) < CHECK_INTERVAL_MS) {
            onResult(getCached(appCtx))
            return
        }
        executor.execute {
            val info = runCatching {
                val conn = (URL(LATEST_API).openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 6000
                    readTimeout = 6000
                    setRequestProperty("Accept", "application/vnd.github+json")
                    setRequestProperty("User-Agent", "MonosAndroid/${BuildConfig.VERSION_NAME}")
                }
                if (conn.responseCode !in 200..299) {
                    conn.disconnect()
                    return@runCatching null
                }
                val body = conn.inputStream.bufferedReader().use { it.readText() }
                conn.disconnect()
                val json = JSONObject(body)
                val tag = json.optString("tag_name", "").trim()
                val assets = json.optJSONArray("assets") ?: return@runCatching null
                var apkUrl = ""
                for (i in 0 until assets.length()) {
                    val asset = assets.optJSONObject(i) ?: continue
                    val candidate = asset.optString("browser_download_url", "").trim()
                    if (isSafeApkUrl(candidate)) {
                        apkUrl = candidate
                        break
                    }
                }
                if (tag.isEmpty() || apkUrl.isEmpty()) return@runCatching null
                prefs.edit()
                    .putLong(KEY_LAST_CHECK, now)
                    .putString(KEY_VERSION, tag)
                    .putString(KEY_URL, apkUrl)
                    .apply()
                UpdateInfo(
                    version = tag,
                    downloadUrl = apkUrl,
                    available = compareSemver(tag, BuildConfig.VERSION_NAME) > 0,
                )
            }.getOrNull()
            onResult(info)
        }
    }
}
