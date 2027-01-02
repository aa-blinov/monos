plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val keystorePath = System.getenv("MONOS_KEYSTORE_PATH")
val keystorePassword = System.getenv("MONOS_KEYSTORE_PASSWORD")
val keyAliasValue = System.getenv("MONOS_KEY_ALIAS")
val keyPasswordValue = System.getenv("MONOS_KEY_PASSWORD")
val hasReleaseSigning = !keystorePath.isNullOrBlank()
    && !keystorePassword.isNullOrBlank()
    && !keyAliasValue.isNullOrBlank()
    && !keyPasswordValue.isNullOrBlank()
    && file(keystorePath).exists()

// The built frontend travels inside the APK (WebAssets.kt), so opening the app does not download it.
val webDist = rootProject.file("../webui/frontend/dist-cloud")
val webAssetsDir = layout.buildDirectory.dir("generated/webAssets")
val bundleWeb = tasks.register<Sync>("bundleWeb") {
    from(webDist) {
        include("assets/**", "fonts/**")
        // The server's precompressed copies, and font formats no supported WebView asks for.
        exclude("**/*.gz", "**/*.br", "**/*.map", "**/*.ttf", "**/*.woff", "**/*.txt")
    }
    into(webAssetsDir.map { it.dir("web") })
    doFirst {
        check(webDist.resolve("cloud.html").exists()) { "No frontend build in $webDist: run npm run build:cloud in webui/frontend" }
    }
}
tasks.named("preBuild") { dependsOn(bundleWeb) }

fun commitDate(format: String): String = providers.exec {
    commandLine("git", "log", "-1", "--date=format-local:$format", "--format=%cd")
    environment("TZ", "UTC")
}.standardOutput.asText.get().trim()

android {
    namespace = "monster.blinov.monos"
    compileSdk = 35

    defaultConfig {
        applicationId = "monster.blinov.monos"
        minSdk = 26
        targetSdk = 35
        // The commit names the build: 2027.1.2.342 is the day and the UTC time. The code counts minutes, so it only grows.
        versionCode = commitDate("%s").toInt() / 60
        versionName = commitDate("%Y.%-m.%-d.%-H%M")

        buildConfigField("String", "MONOS_BASE_URL", "\"https://monos.blinov.monster\"")
        buildConfigField("String", "MONOS_HOST", "\"monos.blinov.monster\"")
        resourceConfigurations += listOf("en", "ru")
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(keystorePath!!)
                storePassword = keystorePassword
                keyAlias = keyAliasValue
                keyPassword = keyPasswordValue
                enableV1Signing = true
                enableV2Signing = true
                enableV3Signing = true
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            signingConfig = if (hasReleaseSigning) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
        }
        debug {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
    }

    sourceSets["main"].assets.srcDir(webAssetsDir)

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    packaging {
        resources {
            excludes += setOf(
                "/META-INF/{AL2.0,LGPL2.1}",
                "META-INF/*.version",
            )
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.core:core-splashscreen:1.0.1")
    implementation("androidx.browser:browser:1.8.0")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.work:work-runtime-ktx:2.9.1")
    implementation("androidx.biometric:biometric:1.1.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
