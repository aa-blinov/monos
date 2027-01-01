package monster.blinov.monos

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ProgressBar
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.core.content.FileProvider
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Future

/**
 * Offers, downloads and hands over a new APK with native dialogs only: an update is the way out
 * when the page itself does not load, so nothing here waits for the page.
 */
class AppUpdater(private val activity: Activity) {
    private val dir = File(activity.cacheDir, "updates")
    private var dialog: AlertDialog? = null
    private var download: Future<*>? = null

    // Android refuses to open the installer from the background, so the file waits for the next resume.
    private var readyApk: File? = null

    fun onResume() {
        readyApk?.let {
            readyApk = null
            openInstaller(it)
            return
        }
        if (dialog != null) return
        UpdateChecker.checkAsync(activity) { info ->
            if (info?.available == true && !UpdateChecker.isSnoozed(activity, info.version)) offer(info)
        }
    }

    fun offer(info: UpdateInfo) = onUi {
        if (dialog != null) return@onUi
        show(
            AlertDialog.Builder(activity)
                .setTitle(activity.getString(R.string.update_title, info.version))
                .setMessage(activity.getString(R.string.update_message, BuildConfig.VERSION_NAME))
                .setPositiveButton(R.string.update_install) { _, _ -> start(info) }
                .setNegativeButton(R.string.update_later) { _, _ -> UpdateChecker.snooze(activity, info.version) }
                .setOnCancelListener { UpdateChecker.snooze(activity, info.version) },
        )
    }

    fun start(info: UpdateInfo) = onUi {
        if (download?.isDone == false) return@onUi
        dialog?.dismiss()
        val pad = (24 * activity.resources.displayMetrics.density).toInt()
        val bar = FrameLayout(activity).apply {
            setPadding(pad, pad / 2, pad, 0)
            addView(
                ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal).apply { isIndeterminate = true },
                ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
            )
        }
        show(
            AlertDialog.Builder(activity)
                .setTitle(R.string.update_downloading)
                .setView(bar)
                .setCancelable(false)
                .setNegativeButton(R.string.update_cancel) { _, _ -> download?.cancel(true) },
        )
        download = UpdateChecker.executor.submit {
            val apk = runCatching { fetch(info) }.getOrNull()
            if (Thread.currentThread().isInterrupted) return@submit
            onUi {
                // Cancelled between the last byte and this line: the person has already said no.
                if (download?.isCancelled == true) return@onUi
                dialog?.dismiss()
                // A person who backs out of the system installer is not asked again on the very next resume.
                if (apk != null) UpdateChecker.snooze(activity, info.version)
                when {
                    apk == null -> Toast.makeText(activity, R.string.update_failed, Toast.LENGTH_LONG).show()
                    MainActivity.isForeground.get() -> openInstaller(apk)
                    else -> readyApk = apk
                }
            }
        }
    }

    fun destroy() {
        download?.cancel(true)
        dialog?.dismiss()
    }

    private fun fetch(info: UpdateInfo): File? {
        if (!UpdateChecker.isSafeApkUrl(info.downloadUrl)) return null
        dir.deleteRecursively()
        dir.mkdirs()
        val apk = File(dir, "monos.apk")
        val conn = (URL(info.downloadUrl).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 15_000
        }
        try {
            if (conn.responseCode != 200) return null
            conn.inputStream.use { input ->
                apk.outputStream().use { out ->
                    val buf = ByteArray(64 * 1024)
                    var total = 0L
                    while (true) {
                        if (Thread.currentThread().isInterrupted) return null
                        val read = input.read(buf)
                        if (read < 0) break
                        total += read
                        if (total > MAX_APK_BYTES) return null
                        out.write(buf, 0, read)
                    }
                }
            }
        } finally {
            conn.disconnect()
        }
        return apk.takeIf(::isNewerMonos)
    }

    // A cut-off file does not parse at all. The signature is checked by Android itself: it refuses
    // an update signed with any other key.
    private fun isNewerMonos(apk: File): Boolean {
        val pkg = activity.packageManager.getPackageArchiveInfo(apk.path, 0) ?: return false
        @Suppress("DEPRECATION")
        val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) pkg.longVersionCode else pkg.versionCode.toLong()
        return pkg.packageName == BuildConfig.APPLICATION_ID && code > BuildConfig.VERSION_CODE
    }

    private fun openInstaller(apk: File) {
        val uri: Uri = FileProvider.getUriForFile(activity, "${BuildConfig.APPLICATION_ID}.updates", apk)
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        runCatching { activity.startActivity(intent) }
            .onFailure { Toast.makeText(activity, R.string.update_failed, Toast.LENGTH_LONG).show() }
    }

    private fun show(builder: AlertDialog.Builder) {
        val next = builder.create()
        next.setOnDismissListener { if (dialog === next) dialog = null }
        dialog = next
        next.show()
    }

    private fun onUi(block: () -> Unit) = activity.runOnUiThread {
        if (!activity.isFinishing && !activity.isDestroyed) block()
    }

    private companion object {
        const val MAX_APK_BYTES = 100L * 1024 * 1024
    }
}
