// 單元測試：只測純函式，不需要啟動伺服器。
import assert from "node:assert/strict";
import { test } from "node:test";
import { account, deadline, groupInput, HttpError, integer, itemsInput, link, nextStatus, settle, shipping, splitFee, STEPS, text } from "../public/rules.js";

const sum = (list) => list.reduce((a, b) => a + b, 0);
const one = (id, price, extra = {}) => ({ id, items: [{ price, qty: 1, ...extra }] });
const rule = { shipFee: 200, freeOver: 1000, actualFee: null, split: "amount" };

test("運費分攤：除不盡時總和仍然等於運費", () => {
  assert.deepEqual(splitFee(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(splitFee(200, [300, 100]), [150, 50]);
  assert.deepEqual(splitFee(1, [1, 5]), [0, 1]);
  assert.deepEqual(splitFee(0, [5, 5]), [0, 0]);
  assert.deepEqual(splitFee(100, [0, 0]), [0, 0]);
  assert.deepEqual(splitFee(100, []), []);
});

test("運費分攤：隨機 3000 組都符合規則", () => {
  const random = (max) => Math.floor(Math.random() * max);
  for (let round = 0; round < 3000; round += 1) {
    const orders = Array.from({ length: 1 + random(12) }, (_, id) => one(id, 1 + random(2000)));
    const r = { shipFee: random(400), freeOver: random(2) ? 1 + random(5000) : null, actualFee: null, split: random(2) ? "amount" : "equal" };
    const bill = settle(r, orders);
    const shares = bill.lines.map((line) => line.share);
    assert.equal(sum(shares), bill.fee, JSON.stringify({ r, orders }));
    assert.ok(shares.every((share) => Number.isInteger(share) && share >= 0));
    // 平台的核心承諾：併箱的運費永遠不會比自己買還貴
    assert.ok(bill.lines.every((line) => line.share <= line.alone), JSON.stringify({ r, bill }));
    assert.equal(sum(bill.lines.map((line) => line.due)), bill.total + bill.fee);
    assert.equal(bill.saved, sum(bill.lines.map((line) => line.alone)) - bill.fee);
  }
});

test("免運門檻：剛好到門檻就免運，差 1 元就不免", () => {
  assert.equal(shipping(1000, rule), 0);
  assert.equal(shipping(999, rule), 200);
  assert.equal(shipping(0, rule), 0);
  assert.equal(shipping(99_999, { ...rule, freeOver: null }), 200);
});

test("湊到免運時，省下的是每個人原本各自要付的運費", () => {
  const bill = settle(rule, [one(1, 400), one(2, 350), one(3, 250)]);
  assert.deepEqual([bill.total, bill.fee, bill.toFree, bill.saved], [1000, 0, 0, 600]);
  assert.deepEqual(bill.lines.map((line) => line.due), [400, 350, 250]);
});

test("缺貨的商品不算錢，全部缺貨的人不用分運費", () => {
  const bill = settle({ ...rule, split: "equal" }, [one(1, 300), one(2, 300, { missing: true }), one(3, 300)]);
  assert.equal(bill.total, 600);
  assert.equal(bill.toFree, 400);
  assert.deepEqual(bill.lines.map((line) => line.share), [100, 0, 100]);
});

test("主揪填了實際運費，就以實際運費為準，包括 0 元", () => {
  assert.equal(settle({ ...rule, actualFee: 80 }, [one(1, 1500)]).fee, 80);
  assert.equal(settle({ ...rule, actualFee: 0 }, [one(1, 10)]).fee, 0);
  assert.equal(settle({ ...rule, actualFee: 999 }, [one(1, 10)]).saved, 0);
});

test("流程只能照順序走", () => {
  assert.equal(nextStatus("open", "close"), "checking");
  assert.equal(nextStatus("paying", "recheck"), "checking");
  assert.throws(() => nextStatus("open", "ordered"), { status: 409 });
  assert.throws(() => nextStatus("arrived", "cancel"), { status: 409 });
  assert.throws(() => nextStatus("open", "constructor"), { status: 404 });
  for (const action of Object.keys(STEPS)) for (const end of ["done", "cancelled"]) assert.throws(() => nextStatus(end, action), HttpError);
});

test("文字與數字檢查", () => {
  assert.equal(text("  貓  砂\n", "標題", 10), "貓 砂");
  assert.equal(text("第一行\r\n第二行", "說明", 20, { lines: true }), "第一行\n第二行");
  assert.equal(text("👍👍", "標題", 2), "👍👍");
  assert.throws(() => text("   ", "標題", 10), /請填寫標題/);
  assert.throws(() => text("一二三", "標題", 2), /最多 2 個字/);
  assert.throws(() => text({}, "標題", 2), /格式不對/);
  for (const value of ["5", 1.5, Number.NaN, null, undefined, 11]) assert.throws(() => integer(value, "數量", 1, 10), HttpError);
});

test("網址只接受 http 與 https", () => {
  assert.equal(link("https://shop.example/a?b=1", "網址"), "https://shop.example/a?b=1");
  assert.equal(link("", "網址"), "");
  for (const value of ["javascript:alert(1)", "data:text/html,x", "shop.example", " JaVaScRiPt:alert(1)"]) assert.throws(() => link(value, "網址"), HttpError);
});

test("截止時間必須在未來 60 天內", () => {
  assert.equal(deadline(1001, 1000), 1001);
  assert.throws(() => deadline(1000, 1000), /未來/);
  assert.throws(() => deadline(1000 + 61 * 86_400_000, 1000), /60 天/);
});

test("開團、商品與帳號的欄位檢查", () => {
  const good = { title: "貓砂團", store: "毛球選物", category: "寵物", area: "金寧鄉", shipFee: 200, freeOver: null, split: "equal", maxMembers: 5, deadline: 2000, pickupPlace: "宿舍", payInfo: "面交" };
  assert.equal(groupInput(good, 1000).freeOver, null);
  for (const wrong of [{ category: "菸酒" }, { area: "火星" }, { split: "all" }, { maxMembers: 1 }, { freeOver: 0 }, { shipFee: -1 }, { payInfo: "" }]) {
    assert.throws(() => groupInput({ ...good, ...wrong }, 1000), HttpError, JSON.stringify(wrong));
  }
  assert.throws(() => itemsInput([]), /至少/);
  assert.throws(() => itemsInput(Array(21).fill({ name: "a", price: 1, qty: 1 })), /最多/);
  assert.throws(() => itemsInput([null]), HttpError);
  assert.throws(() => account({ username: "a b", password: "12345678" }), /帳號/);
  assert.throws(() => account({ username: "abc", password: "1234567" }), /密碼/);
});
