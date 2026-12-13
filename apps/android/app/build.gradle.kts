plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.ksp)
    alias(libs.plugins.room)
}

val hostedOrigin = "https://paideuo.cyborgdev.cloud"
val emulatorOrigin = "http://10.0.2.2:8090"
val localDeviceOrigin = "http://127.0.0.1:8090"
val debugOrigin = providers.gradleProperty("paideuoDebugOrigin").getOrElse(hostedOrigin)
require(debugOrigin == hostedOrigin || debugOrigin == emulatorOrigin || debugOrigin == localDeviceOrigin) {
    "paideuoDebugOrigin must be the hosted origin, $emulatorOrigin, or $localDeviceOrigin"
}

val contracts = layout.projectDirectory.dir("../../../packages/contracts")
val contractOutput = layout.buildDirectory.dir("generated/paideuo-contracts")
val openApiGenerator by configurations.creating {
    isCanBeConsumed = false
    isTransitive = false
}
val generateContractModels by tasks.registering(Exec::class) {
    inputs.files(
        contracts.file("generate.mjs"),
        contracts.file("openapi.mjs"),
        contracts.file("kotlin-generator.json"),
        contracts.dir("schemas"),
        contracts.dir("kotlin-templates"),
        layout.projectDirectory.file("../../../services/backend/pb_hooks/nutrition-contracts.cjs"),
        openApiGenerator,
    ).withPathSensitivity(PathSensitivity.RELATIVE)
    outputs.dir(contractOutput)
    commandLine("node", contracts.file("generate.mjs").asFile, "kotlin", contractOutput.get().asFile)
    environment("JAVA_HOME", System.getProperty("java.home"))
    doFirst {
        environment("OPENAPI_GENERATOR_JAR", openApiGenerator.singleFile)
    }
}

// Only release builds consume these variables. Debug builds and unit tests remain
// independent of the private release keystore.
val releaseKeystorePath = providers.environmentVariable("PAIDEUO_KEYSTORE_PATH").orNull
val releaseStorePassword = providers.environmentVariable("PAIDEUO_KEYSTORE_PASSWORD").orNull
val releaseKeyAlias = providers.environmentVariable("PAIDEUO_KEY_ALIAS").orNull
val releaseKeyPassword = providers.environmentVariable("PAIDEUO_KEY_PASSWORD").orNull

val verifyReleaseSigningConfiguration by tasks.registering {
    group = "verification"
    description = "Fail a release build when the signing identity is not configured."
    doLast {
        check(!releaseKeystorePath.isNullOrBlank() &&
            !releaseStorePassword.isNullOrBlank() &&
            !releaseKeyAlias.isNullOrBlank() &&
            !releaseKeyPassword.isNullOrBlank()) {
            "Release signing requires PAIDEUO_KEYSTORE_PATH, PAIDEUO_KEYSTORE_PASSWORD, " +
                "PAIDEUO_KEY_ALIAS and PAIDEUO_KEY_PASSWORD."
        }
        val keystore = file(releaseKeystorePath!!)
        check(keystore.isFile && keystore.length() > 0L) {
            "Release keystore is missing or empty."
        }
    }
}

android {
    namespace = "cloud.cyborgdev.paideuo"
    compileSdk = 36
    buildToolsVersion = "36.0.0"

    defaultConfig {
        applicationId = "cloud.cyborgdev.paideuo"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
        buildConfigField("String", "BACKEND_ORIGIN", "\"$hostedOrigin\"")
    }
    signingConfigs {
        create("release") {
            // Gradle must never silently emit an unsigned release artifact.
            // Missing settings are reported by verifyReleaseSigningConfiguration.
            storeFile = file(releaseKeystorePath ?: "missing-release-keystore.jks")
            storePassword = releaseStorePassword ?: ""
            keyAlias = releaseKeyAlias ?: ""
            keyPassword = releaseKeyPassword ?: ""
        }
    }
    buildTypes {
        debug {
            applicationIdSuffix = ".dev"
            versionNameSuffix = "-dev"
            buildConfigField("String", "BACKEND_ORIGIN", "\"$debugOrigin\"")
        }
        getByName("release") {
            signingConfig = signingConfigs.getByName("release")
        }
    }
    buildFeatures {
        buildConfig = true
        compose = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }
    testOptions.unitTests.isIncludeAndroidResources = true

}


// Robolectric fetches Android runtime jars outside Gradle's dependency resolver.
// The default repo1.maven.org URL can rate-limit fresh CI runners, failing all
// Robolectric class initializers before any assertions execute.
tasks.withType<Test>().configureEach {
    systemProperty("robolectric.dependency.repo.url", "https://repo.maven.apache.org/maven2")
}

// This task is part of assembleRelease, bundleRelease and aggregate assemble builds,
// but not debug builds or their tests.
tasks.matching { it.name == "preReleaseBuild" }.configureEach {
    dependsOn(verifyReleaseSigningConfiguration)
}

kotlin {
    jvmToolchain(21)
    sourceSets.named("main") {
        kotlin.srcDir(generateContractModels.map { contractOutput.get().dir("kotlin/src/main/kotlin") })
    }
}

room {
    schemaDirectory("$projectDir/schemas")
}

dependencies {
    add(openApiGenerator.name, "org.openapitools:openapi-generator-cli:7.17.0")
    implementation(libs.health.connect.client)
    implementation(libs.activity.compose)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.material3)
    implementation(libs.lifecycle.viewmodel)
    implementation(libs.lifecycle.compose)
    implementation(libs.navigation.compose)
    implementation(libs.room.runtime)
    implementation(libs.room.ktx)
    ksp(libs.room.compiler)
    implementation(libs.retrofit.core)
    implementation(libs.retrofit.serialization)
    implementation(libs.okhttp)
    implementation(libs.serialization.json)
    testImplementation(libs.junit)
    testImplementation(libs.mockwebserver)
    testImplementation(libs.robolectric)
    testImplementation(libs.test.core)
}
