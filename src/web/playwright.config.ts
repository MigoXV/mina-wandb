import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";

const baseURL = "http://127.0.0.1:18174";
export default defineConfig({
  testDir: "./e2e",
  outputDir: "../../outputs/playwright",
  workers: 1,
  use: { baseURL, viewport: { width: 1440, height: 900 }, launchOptions: {
    executablePath: existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined,
  } },
  webServer: { command: "cd ../.. && poetry run python tests/browser_server.py", url: baseURL + "/healthz" },
});
