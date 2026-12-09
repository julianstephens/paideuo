# Paideuo HTTP contracts

The OpenAPI 3.1 entry point is [openapi.mjs](openapi.mjs). The schema modules describe the existing PocketBase HTTP routes for calendar and workout execution, nutrition, recovery, standalone performance measurements and Google Health workout recordings. The nutrition paths and payload schemas use the backend operation catalog. See [Nutrition contracts v1](../../docs/nutrition-contracts-v1.md) for nutrition behavior and MCP usage.

The bundled document uses paths relative to the Paideuo origin. Use a raw PocketBase session token in the `Authorization` header for web and mobile operations. Nutrition service endpoints take a Bearer credential with the grant documented for each operation.

## Validate and regenerate

From the repo root, run `pnpm install --frozen-lockfile`, then run the commands you need.

| Command                     | Output                                                                          |
| --------------------------- | ------------------------------------------------------------------------------- |
| `pnpm contracts:bundle`     | OpenAPI JSON in `packages/contracts/dist/openapi.json`                          |
| `pnpm contracts:typescript` | Type-only declarations in `packages/contracts/generated/api.d.ts`               |
| `pnpm contracts:check`      | OpenAPI validation, generated TypeScript freshness and nutrition catalog checks |
| `pnpm contracts:kotlin`     | Kotlin models in `packages/contracts/dist/kotlin/`                              |

Standalone Kotlin generation uses JDK 21 and the [OpenAPI Generator CLI 7.17.0 JAR](https://repo.maven.apache.org/maven2/org/openapitools/openapi-generator-cli/7.17.0/openapi-generator-cli-7.17.0.jar). Set `OPENAPI_GENERATOR_JAR` to the local JAR path. The CI workflow records the expected SHA-256. CI compiles the generated models with Kotlinx Serialization using `mvn --file packages/contracts/kotlin-pom.xml compile`.

Android Gradle runs the same generator into its build directory and uses the generated `CalendarSession` model for schedule reads. PocketBase sign-in and refresh use the app's local models because those routes are outside this contract. The Kotlin models represent untagged unions as `JsonElement`. Optional nullable fields such as nutrition overrides need explicit presence handling before sending writes.

Update the contract alongside any changes to an in-scope HTTP endpoint. Regenerate and commit `generated/api.d.ts`. CI validates representative live responses against the contract using PocketBase, including both calendar response shapes, stale execution revisions and bodyless deletes.
