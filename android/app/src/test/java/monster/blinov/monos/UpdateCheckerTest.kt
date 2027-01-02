package monster.blinov.monos

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdateCheckerTest {
    private fun release(tag: String, vararg files: String, extra: String = "") = """{"tag_name":"$tag"$extra,"assets":[${
        files.joinToString(",") { """{"browser_download_url":"https://github.com/aa-blinov/monos/releases/download/$tag/$it"}""" }
    }]}"""

    @Test
    fun `the newest Android build wins, wherever it stands in the list`() {
        val body = "[" + listOf(
            release("v1.32.0", "Monos-1.32.0.dmg"),
            release("v1.30.0", "Monos.Setup.1.30.0.exe", "monos-android-v1.30.0.apk"),
            release("android-v1.31.10", "monos-android-v1.31.10.apk"),
            release("android-v1.31.9", "monos-android-v1.31.9.apk"),
        ).joinToString(",") + "]"
        val (version, url) = UpdateChecker.pickLatest(body)!!
        assertEquals("1.31.10", version)
        assertTrue(UpdateChecker.isSafeApkUrl(url))
    }

    @Test
    fun `drafts, prereleases and foreign addresses are not offered`() {
        val foreign = """{"assets":[{"browser_download_url":"https://evil.test/monos-android-v9.0.0.apk"}]}"""
        val body = "[$foreign," +
            release("android-v3.0.0", "monos-android-v3.0.0.apk", extra = ""","draft":true""") + "," +
            release("android-v2.0.0", "monos-android-v2.0.0.apk", extra = ""","prerelease":true""") + "]"
        assertNull(UpdateChecker.pickLatest(body))
    }

    @Test
    fun `versions compare by number`() {
        assertTrue(UpdateChecker.compareSemver("2027.1.2.343", "1.32.0") > 0)
        assertTrue(UpdateChecker.compareSemver("2027.1.2.1005", "2027.1.2.959") > 0)
        assertTrue(UpdateChecker.compareSemver("1.31.10", "1.31.9") > 0)
        assertEquals(0, UpdateChecker.compareSemver("v1.31.0", "1.31.0-debug"))
        assertFalse(UpdateChecker.isSafeApkUrl("https://github.com/aa-blinov/monos/releases/download/v1/x.exe"))
    }
}
