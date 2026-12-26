// 把一個已註冊的帳號設成管理員。
// 本機：npm run admin -- 帳號　　線上：npm run admin -- 帳號 --remote
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const [username, where = "--local"] = process.argv.slice(2);
if (!/^[A-Za-z0-9_]{3,20}$/.test(username ?? "") || !["--local", "--remote"].includes(where)) {
  console.error("用法：npm run admin -- 帳號 [--remote]");
  process.exit(1);
}
const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
// 帳號已經檢查過只含英數字與底線，可以安全放進 SQL
const sql = `UPDATE users SET is_admin = 1 WHERE username = '${username}' RETURNING id, username`;
const result = spawnSync(process.execPath, [wrangler, "d1", "execute", "DB", where, "--json", "--command", sql], { encoding: "utf8" });
if (result.status !== 0) {
  console.error(result.stderr || result.stdout);
  process.exit(1);
}
const rows = JSON.parse(result.stdout.slice(result.stdout.indexOf("[")))[0].results;
if (!rows.length) {
  console.error(`找不到帳號 ${username}，請先在網站上註冊`);
  process.exit(1);
}
console.log(`${username} 現在是管理員了`);
