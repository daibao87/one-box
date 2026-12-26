import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  testMatch: "*.spec.js",
  globalSetup: "./e2e/setup.js",
  forbidOnly: Boolean(process.env.CI),
  workers: 2,
  reporter: "list",
  use: {
    locale: "zh-TW",
    timezoneId: "Asia/Taipei",
    channel: process.env.PW_CHANNEL, // 例如 PW_CHANNEL=chrome，改用電腦上已安裝的 Chrome
    launchOptions: { executablePath: process.env.PW_PATH }, // 或直接指定瀏覽器程式的位置
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "電腦", use: { ...devices["Desktop Chrome"] } },
    { name: "手機", use: { ...devices["Pixel 7"] } },
  ],
});
