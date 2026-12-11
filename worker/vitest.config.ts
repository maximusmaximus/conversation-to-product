import path from "node:path";
import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

export default defineConfig(async () => {
  const migrationsPath = path.join(import.meta.dirname, "migrations");
  const migrations = await readD1Migrations(migrationsPath);

  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        remoteBindings: false,
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            ADMIN_EMAIL: "admin@example.com",
            GOOGLE_CLIENT_ID: "placeholder-client.apps.googleusercontent.com",
            SESSION_SECRET: "placeholder-local-test-signing-key",
            OPERATOR_ADMIN_TOKEN: "placeholder-local-operator-token",
          },
        },
      }),
    ],
  };
});
