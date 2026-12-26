// 同時操作測試：直接呼叫處理函式，讓多個要求的資料庫操作真的交錯執行。
// 透過 HTTP 測試時，本機服務處理得太快，很難重現這種情況。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { getPlatformProxy } from "wrangler";
import { advance, claimPaid, create, detail, join } from "../src/groups.js";
import { groupBody, items } from "./client.js";

let proxy, db;
before(async () => {
  proxy = await getPlatformProxy({ persist: false });
  db = proxy.env.DB;
  const schema = (await readFile(new URL("../migrations/0001_init.sql", import.meta.url), "utf8")).replace(/--.*$/gm, "");
  await db.batch(schema.split(";").map((sql) => sql.trim()).filter(Boolean).map((sql) => db.prepare(sql))); // prettier-ignore
  await db.batch(Array.from({ length: 12 }, (_, i) => db.prepare("INSERT INTO users (id, username, name, salt, hash, created_at) VALUES (?, ?, ?, '', '', 0)").bind(i + 1, `race${i + 1}`, `團員${i + 1}`)));
});
after(() => proxy?.dispose());

const context = (userId, params = [], body = {}) => ({ db, now: Date.now(), user: { id: userId, name: `團員${userId}` }, params: params.map(String), id: Number(params[0]), body });
const together = async (calls) => {
  const results = await Promise.allSettled(calls);
  for (const { reason } of results) if (reason) assert.equal(reason.status, 409, String(reason.stack));
  return results.filter((result) => result.status === "fulfilled").length;
};
const notices = (text) => db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE body LIKE ?").bind(`%${text}%`).first("n");

test("十一個人同時搶三個名額，只會收三個", async () => {
  const { id } = (await create(context(1, [], groupBody({ maxMembers: 3 })))).body;
  assert.equal(await together(Array.from({ length: 11 }, (_, i) => join(context(i + 2, [id], items(10))))), 3);
  assert.equal((await detail(context(1, [id]))).orders.length, 3);
});

test("同一步同時按十次，只會生效一次，通知也只寄一次", async () => {
  const { id } = (await create(context(1, [], groupBody({ title: "交錯團" })))).body;
  await join(context(2, [id], items(100)));
  const press = (action, body) => together(Array.from({ length: 10 }, () => advance(context(1, [id, action], body))));
  assert.equal(await press("close"), 1);
  assert.equal(await press("bill", { actualFee: 50 }), 1);
  assert.equal(await notices("「交錯團」對單完成"), 1);
  assert.equal(await together(Array.from({ length: 10 }, () => claimPaid(context(2, [id])))), 1);
  assert.equal(await press("ordered", { eta: "" }), 1);
  assert.equal(await notices("「交錯團」已經下單"), 1);
});
