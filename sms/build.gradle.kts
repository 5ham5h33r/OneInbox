import java.util.Properties

plugins {
    id("com.android.application")
}

val keyFile = rootProject.file("signing/key.properties")
val keyInfo = Properties()
if (keyFile.exists()) {
    keyFile.inputStream().use { keyInfo.load(it) }
}

android {
    namespace = "com.shamsheer.oneinbox"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.shamsheer.oneinbox.sms"
        minSdk = 30
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0-alpha1"
        resValue("string", "sms_app_name", "OneInbox SMS")
    }

    signingConfigs {
        if (keyFile.exists()) {
            create("personal") {
                storeFile = rootProject.file(keyInfo.getProperty("storeFile"))
                storePassword = keyInfo.getProperty("storePassword")
                keyAlias = keyInfo.getProperty("keyAlias")
                keyPassword = keyInfo.getProperty("keyPassword")
            }
        }
    }
    val key = signingConfigs.findByName("personal") ?: signingConfigs.getByName("debug")
    buildTypes {
        debug { signingConfig = key }
        release { signingConfig = key }
    }

    sourceSets.named("main") {
        java.srcDir(rootProject.file("shared/android/java"))
        res.srcDir(rootProject.file("app/src/main/res"))
        assets.srcDir(rootProject.file("engine/web"))
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
}
