import java.util.Properties

plugins {
    id("com.android.application")
}

// signing/ isn't in the repo. Without it, builds are signed with the debug key.
val keyFile = rootProject.file("signing/key.properties")
val keyInfo = Properties()
if (keyFile.exists()) {
    keyFile.inputStream().use { keyInfo.load(it) }
}

android {
    namespace = "com.shamsheer.oneinbox"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.shamsheer.oneinbox"
        minSdk = 30
        targetSdk = 36
        versionCode = 4
        versionName = "0.3.1"
        ndk {
            // arm64-v8a is for phones, x86_64 is for the emulator.
            abiFilters += listOf("arm64-v8a", "x86_64")
        }
    }

    // One key for every build, so a new version installs over the old one and keeps your settings.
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
        debug {
            signingConfig = key
        }
        release {
            isMinifyEnabled = false
            signingConfig = key
        }
    }

    packaging {
        jniLibs {
            // The engine is a program, not a library, so it has to be a real file on the phone.
            useLegacyPackaging = true
            keepDebugSymbols += "**/libengine.so"
        }
    }

    sourceSets.named("main") {
        java.srcDir(rootProject.file("shared/android/java"))
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
}
