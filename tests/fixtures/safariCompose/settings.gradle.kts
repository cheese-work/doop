rootProject.name = "safari-compose-fixture"
dependencyResolutionManagement {
    repositories {
        mavenCentral()
        google { content { includeGroupByRegex("androidx[.].*") } }
    }
}
