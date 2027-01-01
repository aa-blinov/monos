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

android {
    namespace = "monster.blinov.monos"
    compileSdk = 35

    defaultConfig {
        applicationId = "monster.blinov.monos"
        minSdk = 26
        targetSdk = 35
        versionCode = 13100
        versionName = "1.31.0"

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
