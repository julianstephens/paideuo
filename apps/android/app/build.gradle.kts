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
    buildTypes {
        debug {
            buildConfigField("String", "BACKEND_ORIGIN", "\"$debugOrigin\"")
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
    debugImplementation(libs.health.connect.client)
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
