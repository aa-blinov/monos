package monster.blinov.monos

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WebAssetsTest {
    private fun path(value: String, scheme: String = "https", host: String = "monos.blinov.monster") =
        WebAssets.bundledPath(scheme, host, value)

    @Test
    fun `scripts, styles and fonts come from the APK`() {
        assertEquals("web/assets/cloud-BAmkNxtG.js", path("/assets/cloud-BAmkNxtG.js"))
        assertEquals("web/fonts/manrope-latin.woff2", path("/fonts/manrope-latin.woff2"))
    }

    @Test
    fun `the page, the API and foreign hosts go to the network`() {
        listOf("/", "/cloud-sw.js", "/theme-init.js", "/api/cloud/notes", "/assets/../../x.js").forEach { assertNull(it, path(it)) }
        assertNull(path("/assets/a.js", host = "evil.test"))
        assertNull(path("/assets/a.js", scheme = "http"))
    }
}
