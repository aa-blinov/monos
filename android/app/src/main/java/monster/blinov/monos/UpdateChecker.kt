package monster.blinov.monos

import android.content.Context
import org.json.JSONArray
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ExecutorService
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
    private const val KEY_SNOOZED_VERSION = "snoozed_version"
    private const val KEY_SNOOZED_UNTIL = "snoozed_until_ms"
    private const val SNOOZE_MS = 24L * 60L * 60L * 1000L

    // The whole list, not releases/latest: Android builds come out on their own, and a desktop release
    // without an APK must not hide them.
    private const val RELEASES_API = "https://api.github.com/repos/aa-blinov/monos/releases?per_page=100"
    private const val ALLOWED_DOWNLOAD_PREFIX = "https://github.com/aa-blinov/monos/releases/download/"

    private val APK_NAME = Regex("""/monos-android-v(\d+(?:\.\d+)+)\.apk$""")

    val executor: ExecutorService = Executors.newSingleThreadExecutor()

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

    /** Version and address of the newest published APK in a GitHub releases answer. */
    fun pickLatest(body: String): Pair<String, String>? {
        val releases = JSONArray(body)
        var best: Pair<String, String>? = null
        for (i in 0 until releases.length()) {
            val release = releases.optJSONObject(i) ?: continue
            if (release.optBoolean("draft") || release.optBoolean("prerelease")) continue
            val assets = release.optJSONArray("assets") ?: continue
            for (j in 0 until assets.length()) {
                val url = assets.optJSONObject(j)?.optString("browser_download_url").orEmpty()
                if (!isSafeApkUrl(url)) continue
                val version = APK_NAME.find(url)?.groupValues?.get(1) ?: continue
                if (best == null || compareSemver(version, best.first) > 0) best = version to url
            }
        }
        return best
    }

    fun snooze(context: Context, version: String) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(KEY_SNOOZED_VERSION, version)
            .putLong(KEY_SNOOZED_UNTIL, System.currentTimeMillis() + SNOOZE_MS)
            .apply()
    }

    fun isSnoozed(context: Context, version: String): Boolean {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return prefs.getString(KEY_SNOOZED_VERSION, null) == version
            && System.currentTimeMillis() < prefs.getLong(KEY_SNOOZED_UNTIL, 0L)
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
                val conn = (URL(RELEASES_API).openConnection() as HttpURLConnection).apply {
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
                val (version, apkUrl) = pickLatest(body) ?: return@runCatching null
                prefs.edit()
                    .putLong(KEY_LAST_CHECK, now)
                    .putString(KEY_VERSION, version)
                    .putString(KEY_URL, apkUrl)
                    .apply()
                UpdateInfo(
                    version = version,
                    downloadUrl = apkUrl,
                    available = compareSemver(version, BuildConfig.VERSION_NAME) > 0,
                )
            }.getOrNull()
            onResult(info)
        }
    }
}
