// 用 wrangler dev 在本機啟動和線上相同的執行環境（workerd），資料庫放在暫存資料夾，每次都是全新的。
import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("..", import.meta.url));
const wrangler = join(root, "node_modules/wrangler/bin/wrangler.js");
const options = { cwd: root, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" } };

function freePort() {
  return new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

export async function startServer() {
  const folder = await mkdtemp(join(tmpdir(), "one-box-"));
  const run = (...args) => promisify(execFile)(process.execPath, [wrangler, ...args, "--persist-to", folder], options);
  await run("d1", "migrations", "apply", "DB", "--local");
  const [port, inspector] = [await freePort(), await freePort()];
  const child = spawn(
    process.execPath,
    [wrangler, "dev", "--test-scheduled", "--ip", "127.0.0.1", "--port", port, "--inspector-port", inspector, "--persist-to", folder, "--show-interactive-dev-session=false"],
    options,
  );
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  child.stderr.on("data", (data) => (output += data));
  const url = `http://127.0.0.1:${port}`;
  const stop = async () => {
    const closed = new Promise((resolve) => child.on("exit", resolve));
    child.kill();
    await closed;
    await rm(folder, { recursive: true, force: true, maxRetries: 5 });
  };
  for (let i = 0; i < 160 && child.exitCode === null; i += 1) {
    if (await fetch(`${url}/api/options`).then((response) => response.ok, () => false)) {
      return { url, stop, sql: (command) => run("d1", "execute", "DB", "--local", "--command", command) };
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  child.kill();
  throw new Error(`wrangler dev 沒有啟動：\n${output}`);
}
