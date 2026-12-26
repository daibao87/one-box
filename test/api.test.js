// Web API 測試：透過 HTTP 操作真正執行中的服務與資料庫。
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Client, groupBody, items, newUser, PASSWORD } from "./client.js";
import { startServer } from "./server.js";

let server, url, host, amy, ben;
before(async () => {
  server = await startServer();
  url = server.url;
  [host, amy, ben] = [await newUser(url, "主揪阿海"), await newUser(url, "小艾"), await newUser(url, "阿本")];
});
after(() => server?.stop());

const open = async (extra) => (await host.ok("POST", "/api/groups", groupBody(extra))).id;
const see = (who, id) => who.ok("GET", `/api/groups/${id}`);
const step = (id, action, body) => host.ok("POST", `/api/groups/${id}/steps/${action}`, body);
const orderOf = async (id, user) => (await see(host, id)).orders.find((order) => order.userId === user.id);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("從開團到互相評價的完整流程，金額與狀態都正確", async () => {
  const id = await open();
  await host.ok("PUT", `/api/groups/${id}/order`, items(100));
  await amy.ok("PUT", `/api/groups/${id}/order`, items(500, 50));
  await ben.ok("PUT", `/api/groups/${id}/order`, items(250));
  assert.ok((await host.inbox()).some((body) => body.includes("小艾 加入了")));

  let group = await see(amy, id);
  assert.deepEqual([group.status, group.total, group.fee, group.toFree, group.saved], ["open", 900, 200, 100, 400]);

  // 改訂單會取代原本的內容，不會重複累加
  await ben.ok("PUT", `/api/groups/${id}/order`, items(400));
  group = await see(amy, id);
  assert.deepEqual([group.total, group.fee, group.toFree, group.saved], [1050, 0, 0, 600]);
  assert.equal(group.orders.length, 3);

  await step(id, "close");
  await amy.no(409, "PUT", `/api/groups/${id}/order`, items(1), /截止/);
  await amy.no(409, "DELETE", `/api/groups/${id}/order`, {}, /截止/);

  // 小艾有一項缺貨，總額掉到門檻以下，要付運費
  const missing = (await orderOf(id, amy)).items[1];
  await host.ok("POST", `/api/groups/${id}/items/${missing.id}/missing`, { missing: true });
  group = await see(host, id);
  assert.deepEqual([group.total, group.fee], [1000, 0]);
  await step(id, "bill", { actualFee: 100 });

  group = await see(amy, id);
  const mine = group.orders.find((order) => order.mine);
  assert.deepEqual([mine.subtotal, mine.share, mine.due, mine.payment], [500, 50, 550, "unpaid"]);
  assert.equal(group.orders.reduce((total, order) => total + order.share, 0), 100);
  assert.ok((await amy.inbox()).some((body) => body.includes("請付 550 元")));

  await amy.ok("POST", `/api/groups/${id}/paid`);
  await amy.no(409, "POST", `/api/groups/${id}/paid`, {}, /已經回報/);
  const amyOrder = (await orderOf(id, amy)).id;
  await host.ok("POST", `/api/groups/${id}/orders/${amyOrder}/payment`, { received: true });
  await host.no(409, "POST", `/api/groups/${id}/steps/recheck`, {}, /已經有人付款/);
  await step(id, "ordered", { eta: "2027-01-10" });
  await step(id, "arrived");

  // 取貨：要先確認收款，取貨碼也要對
  const benOrder = (await orderOf(id, ben)).id;
  const benCode = (await see(ben, id)).orders.find((order) => order.mine).pickupCode;
  await host.no(409, "POST", `/api/groups/${id}/orders/${benOrder}/pickup`, { code: benCode }, /還沒確認收款/);
  await host.ok("POST", `/api/groups/${id}/orders/${benOrder}/payment`, { received: true });
  await host.no(400, "POST", `/api/groups/${id}/orders/${benOrder}/pickup`, { code: "xxxx" }, /取貨碼不對/);
  assert.deepEqual(await host.ok("POST", `/api/groups/${id}/orders/${benOrder}/pickup`, { code: benCode }), { done: false });
  const amyCode = (await see(amy, id)).orders.find((order) => order.mine).pickupCode;
  assert.deepEqual(await host.ok("POST", `/api/groups/${id}/orders/${amyOrder}/pickup`, { code: amyCode }), { done: true });
  assert.equal((await see(amy, id)).status, "done");

  await amy.ok("POST", `/api/groups/${id}/reviews`, { to: host.id, stars: 5, body: "很清楚" });
  await amy.no(409, "POST", `/api/groups/${id}/reviews`, { to: host.id, stars: 1 }, /已經評價/);
  await amy.no(403, "POST", `/api/groups/${id}/reviews`, { to: ben.id, stars: 1 });
  await host.ok("POST", `/api/groups/${id}/reviews`, { to: amy.id, stars: 4 });
  const profile = await new Client(url).ok("GET", `/api/users/${host.id}`);
  assert.deepEqual([profile.hosted, profile.stars, profile.reviews[0].body], [1, 5, "很清楚"]);
  const stats = await new Client(url).ok("GET", "/api/stats");
  assert.deepEqual([stats.done, stats.saved], [1, 500]);
});

test("外人看不到地點、付款方式、姓名與買了什麼；主揪看不到取貨碼", async () => {
  const id = await open({ payInfo: "帳號-秘密-123" });
  await amy.ok("PUT", `/api/groups/${id}/order`, { items: [{ name: "祕密商品", price: 100, qty: 2 }], note: "祕密備註" });
  await ben.ok("PUT", `/api/groups/${id}/order`, items(50));
  for (const outsider of [new Client(url), await newUser(url)]) {
    const raw = JSON.stringify(await see(outsider, id));
    for (const secret of ["交誼廳", "秘密", "祕密", "小艾", "pickupCode"]) assert.ok(!raw.includes(secret), `外人看到了 ${secret}`);
  }
  const byBen = JSON.stringify(await see(ben, id));
  assert.ok(byBen.includes("交誼廳") && byBen.includes("小艾") && !byBen.includes("祕密"));
  const byHost = JSON.stringify(await see(host, id));
  assert.ok(byHost.includes("祕密商品") && !byHost.includes("pickupCode"));
});

test("只有主揪能推進流程，而且不能跳關", async () => {
  const id = await open();
  await amy.ok("PUT", `/api/groups/${id}/order`, items(100));
  await amy.no(403, "POST", `/api/groups/${id}/steps/close`);
  await new Client(url).no(401, "POST", `/api/groups/${id}/steps/close`);
  await host.no(409, "POST", `/api/groups/${id}/steps/ordered`);
  await host.no(404, "POST", `/api/groups/${id}/steps/explode`);
  const order = (await orderOf(id, amy)).id;
  await amy.no(403, "POST", `/api/groups/${id}/orders/${order}/payment`, { received: true });
  await amy.no(403, "PATCH", `/api/groups/${id}`, groupBody());
  await amy.no(409, "POST", `/api/groups/${id}/paid`, {}, /還不用付款/);
});

test("不能操作別團的訂單或商品", async () => {
  const [a, b] = [await open(), await open()];
  await amy.ok("PUT", `/api/groups/${a}/order`, items(100));
  await ben.ok("PUT", `/api/groups/${b}/order`, items(100));
  const other = await orderOf(b, ben);
  await step(a, "close");
  await host.no(404, "POST", `/api/groups/${a}/items/${other.items[0].id}/missing`, { missing: true });
  await step(a, "bill", { actualFee: 0 });
  await host.no(404, "POST", `/api/groups/${a}/orders/${other.id}/payment`, { received: true });
  await host.no(404, "POST", `/api/groups/${a}/orders/${other.id}/drop`);
});

test("十個人同時搶三個名額，只會收三個", async () => {
  const id = await open({ maxMembers: 3 });
  const people = await Promise.all(Array.from({ length: 10 }, () => newUser(url)));
  const results = await Promise.all(people.map((person) => person.send("PUT", `/api/groups/${id}/order`, items(10, 20))));
  assert.equal(results.filter((result) => result.status === 201).length, 3);
  assert.ok(results.filter((result) => result.status !== 201).every((result) => result.status === 409 && /額滿/.test(result.body.error)));
  const group = await see(host, id);
  assert.deepEqual([group.orders.length, group.total], [3, 90]);
  // 額滿之後，原本的團員仍然可以改訂單
  const member = people[results.findIndex((result) => result.status === 201)];
  await member.ok("PUT", `/api/groups/${id}/order`, items(70));
  assert.equal((await see(host, id)).total, 130);
});

test("連按兩次同一步，只會生效一次", async () => {
  const id = await open({ title: "連按測試" });
  await amy.ok("PUT", `/api/groups/${id}/order`, items(100));
  const press = (action, body) => Promise.all(Array.from({ length: 20 }, () => host.send("POST", `/api/groups/${id}/steps/${action}`, body)));
  for (const [action, body] of [["close"], ["bill", { actualFee: 50 }], ["ordered", { eta: "" }]]) {
    const results = await press(action, body);
    assert.equal(results.filter((result) => result.status === 200).length, 1, action);
    assert.ok(results.every((result) => [200, 409].includes(result.status)), action);
  }
  const inbox = await amy.inbox();
  assert.equal(inbox.filter((text) => text === "「連按測試」對單完成，請付 150 元").length, 1);
});

test("時間到會自動截止：打開頁面時，以及背景排程", async () => {
  const [byVisit, byCron] = [await open({ deadline: Date.now() + 1500, title: "看頁面截止" }), await open({ deadline: Date.now() + 1500, title: "排程截止" })];
  await wait(1700);
  await amy.no(409, "PUT", `/api/groups/${byVisit}/order`, items(10), /截止/);
  assert.equal((await see(amy, byVisit)).status, "checking");
  const list = await amy.ok("GET", "/api/groups?sort=new");
  assert.ok(!list.groups.some((group) => group.id === byCron));
  assert.equal((await host.ok("GET", "/api/mine")).hosting.find((group) => group.id === byCron).status, "checking");
  assert.equal((await fetch(`${url}/cdn-cgi/handler/scheduled`)).status, 200);
  const inbox = await host.inbox();
  for (const title of ["看頁面截止", "排程截止"]) assert.equal(inbox.filter((body) => body.includes(`「${title}」截止了`)).length, 1);
});

test("收款前可以重新對單；沒付款的人可以移出，其他人金額不變", async () => {
  const id = await open({ split: "equal", freeOver: null });
  await amy.ok("PUT", `/api/groups/${id}/order`, items(100));
  await ben.ok("PUT", `/api/groups/${id}/order`, items(300));
  await host.no(409, "POST", `/api/groups/${id}/orders/${(await orderOf(id, ben)).id}/drop`, {}, /只有收款中/);
  await step(id, "close");
  await step(id, "bill", { actualFee: 200 });
  await step(id, "recheck");
  await step(id, "bill", { actualFee: 201 });
  await amy.ok("POST", `/api/groups/${id}/paid`);
  const before = (await orderOf(id, amy)).due;
  assert.equal(before, 201);
  await host.no(409, "POST", `/api/groups/${id}/orders/${(await orderOf(id, amy)).id}/drop`, {}, /不能移出/);
  await host.ok("POST", `/api/groups/${id}/orders/${(await orderOf(id, ben)).id}/drop`);
  const group = await see(host, id);
  assert.deepEqual([group.total, (await orderOf(id, amy)).due, (await orderOf(id, ben)).due], [100, before, 0]);
  assert.ok((await ben.inbox())[0].includes("移出"));
});

test("取消時通知所有人，付過款的人可以回報收到退款", async () => {
  const id = await open();
  await amy.ok("PUT", `/api/groups/${id}/order`, items(100));
  await step(id, "close");
  await step(id, "bill", { actualFee: 200 });
  await host.ok("POST", `/api/groups/${id}/orders/${(await orderOf(id, amy)).id}/payment`, { received: true });
  await host.no(400, "POST", `/api/groups/${id}/steps/cancel`, {}, /取消原因/);
  await step(id, "cancel", { reason: "商店停止出貨" });
  assert.ok((await amy.inbox())[0].includes("商店停止出貨"));
  await amy.ok("POST", `/api/groups/${id}/refunded`);
  await amy.no(409, "POST", `/api/groups/${id}/refunded`, {}, /沒有需要退款/);
  assert.equal((await orderOf(id, amy)).payment, "refunded");
});

test("搜尋、篩選與排序", async () => {
  const far = await open({ title: "百分百%純棉", category: "衣物", area: "烈嶼鄉", freeOver: 5000 });
  const near = await open({ title: "襪子", category: "衣物", area: "烈嶼鄉", freeOver: 500 });
  await amy.ok("PUT", `/api/groups/${near}/order`, items(450));
  const ids = async (query) => (await amy.ok("GET", `/api/groups?${query}`)).groups.map((group) => group.id);
  assert.deepEqual(await ids(`category=${encodeURIComponent("衣物")}&area=${encodeURIComponent("烈嶼鄉")}&sort=near`), [near, far]);
  assert.deepEqual(await ids(`q=${encodeURIComponent("%")}`), [far]);
  assert.deepEqual(await ids(`q=${encodeURIComponent("' OR 1=1 --")}`), []);
  const card = (await amy.ok("GET", `/api/groups?q=${encodeURIComponent("襪子")}`)).groups[0];
  assert.deepEqual([card.amounts, card.toFree, card.fee], [[450], 50, 200]);
});

test("許願：有人跟著想要，開團後通知所有許願的人", async () => {
  const wish = await amy.ok("POST", "/api/wishes", { title: "除濕盒", store: "日日生活", area: "金寧鄉", note: "" });
  await amy.no(409, "POST", `/api/wishes/${wish.id}/vote`, { want: true }, /自己/);
  await ben.ok("POST", `/api/wishes/${wish.id}/vote`, { want: true });
  await ben.ok("POST", `/api/wishes/${wish.id}/vote`, { want: true });
  const found = (await ben.ok("GET", "/api/wishes")).wishes.find((item) => item.id === wish.id);
  assert.deepEqual([found.people, found.voted], [2, true]);
  await ben.no(404, "DELETE", `/api/wishes/${wish.id}`);
  const id = await open({ wishId: wish.id });
  for (const fan of [amy, ben]) assert.ok((await fan.inbox())[0].includes("有人開團了"));
  await ben.no(409, "POST", `/api/wishes/${wish.id}/vote`, { want: false }, /已經有人開團/);
  assert.equal((await ben.ok("GET", "/api/wishes")).wishes.find((item) => item.id === wish.id).groupId, id);
});

test("檢舉、下架與停權只有管理員能處理", async () => {
  const [boss, bad] = [await newUser(url, "管理員"), await newUser(url, "怪主揪")];
  await boss.no(403, "GET", "/api/admin/reports");
  await server.sql(`UPDATE users SET is_admin = 1 WHERE id = ${boss.id}`);
  const { id } = await bad.ok("POST", "/api/groups", groupBody({ title: "可疑的團" }));
  await amy.ok("POST", `/api/groups/${id}/reports`, { reason: "價格不合理" });
  await amy.no(409, "POST", `/api/groups/${id}/reports`, { reason: "再一次" });
  await bad.no(403, "POST", `/api/groups/${id}/reports`, { reason: "檢舉自己" });
  const report = (await boss.ok("GET", "/api/admin/reports")).reports.find((item) => item.groupId === id);
  await boss.ok("POST", `/api/admin/reports/${report.id}`, { result: "hidden" });
  await amy.no(404, "GET", `/api/groups/${id}`);
  await boss.ok("POST", `/api/admin/users/${bad.id}`, { suspended: true });
  await bad.no(401, "GET", "/api/mine");
  await bad.no(403, "POST", "/api/login", { username: bad.username, password: PASSWORD }, /停權/);
  await boss.no(409, "POST", `/api/admin/users/${boss.id}`, { suspended: true });
});

test("登入：錯誤太多次會暫停，登出後 cookie 失效", async () => {
  const user = await newUser(url);
  const visitor = new Client(url);
  await visitor.no(401, "POST", "/api/login", { username: "nobody_here", password: "whatever1" }, /帳號或密碼不對/);
  for (let i = 0; i < 5; i += 1) await visitor.no(401, "POST", "/api/login", { username: user.username, password: "wrong-password" });
  await visitor.no(429, "POST", "/api/login", { username: user.username, password: PASSWORD }, /15 分鐘/);
  await visitor.no(409, "POST", "/api/register", { username: user.username.toUpperCase(), password: PASSWORD, name: "冒名" });

  const old = user.cookie;
  await user.ok("POST", "/api/logout");
  user.cookie = old;
  await user.no(401, "GET", "/api/mine");
});

test("cookie 有 HttpOnly 與 SameSite，密碼不會出現在回應", async () => {
  const visitor = new Client(url);
  const { headers, body } = await visitor.send("POST", "/api/register", { username: `ck_${Date.now() % 1e9}`, password: PASSWORD, name: "餅乾" });
  assert.match(headers.get("Set-Cookie"), /HttpOnly.*SameSite=Lax/);
  assert.deepEqual(Object.keys(body).sort(), ["id", "name"]);
});

test("擋下格式錯誤與其他網站送來的要求", async () => {
  const visitor = new Client(url);
  await visitor.no(404, "GET", "/api/nothing");
  await visitor.no(405, "DELETE", "/api/groups");
  await visitor.no(404, "GET", "/api/groups/999999");
  await visitor.no(400, "POST", "/api/login", "{壞掉");
  await visitor.no(400, "POST", "/api/login", "[1]");
  await visitor.no(413, "POST", "/api/login", JSON.stringify({ username: "x".repeat(40_000) }));
  assert.equal((await visitor.send("POST", "/api/login", {}, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await host.send("POST", "/api/wishes", {}, { Origin: "https://evil.example" })).status, 403);
  await host.no(400, "POST", "/api/groups", groupBody({ storeUrl: "javascript:alert(1)" }), /網址/);
  await host.no(400, "POST", "/api/groups", groupBody({ deadline: Date.now() - 1 }), /未來/);
  await amy.no(400, "PUT", `/api/groups/${await open()}/order`, { items: [{ name: "a", price: -5, qty: 1 }] }, /單價/);
});
