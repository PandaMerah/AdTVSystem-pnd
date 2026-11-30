plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.adtv.kiosk"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.adtv.kiosk"
        minSdk = 24
        targetSdk = 34
        versionCode = 1
        versionName = "1.0.0"

        val serverUrl = (
            System.getenv("ADTV_SERVER_URL")?.takeIf { it.isNotBlank() }
                ?: (findProperty("ADTV_SERVER_URL") as? String)?.takeIf { it.isNotBlank() }
                ?: "https://adtv-system-pnd.vercel.app/"
            ).trim()
        buildConfigField("String", "DEFAULT_SERVER_URL", "\"$serverUrl\"")

        val configUrl = (
            System.getenv("ADTV_CONFIG_URL")?.takeIf { it.isNotBlank() }
                ?: (findProperty("ADTV_CONFIG_URL") as? String)?.takeIf { it.isNotBlank() }
                ?: "https://pandamerah.github.io/AdTVSystem-pnd/config.json"
            ).trim()
        buildConfigField("String", "CONFIG_URL", "\"$configUrl\"")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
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

    testOptions {
        unitTests.isReturnDefaultValues = false
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.webkit:webkit:1.12.1")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
