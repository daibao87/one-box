// 平台的規則：純函式，不碰網路與資料庫。伺服器與瀏覽器共用這一份，試算和正式金額才不會不同。

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (message) => new HttpError(400, message);

export const CATEGORIES = ["日用品", "食品", "書籍文具", "3C 配件", "衣物", "寵物", "其他"];
export const AREAS = ["金城鎮", "金湖鎮", "金沙鎮", "金寧鄉", "烈嶼鄉", "烏坵鄉"];
export const MAX_ITEMS = 20;

const DAY = 86_400_000;

// ---------- 團的流程 ----------
// 每個動作只能從特定狀態出發。cancel 在貨到之前都可以做。
export const STEPS = {
  close: { from: ["open"], to: "checking" },
  bill: { from: ["checking"], to: "paying" },
  recheck: { from: ["paying"], to: "checking" },
  ordered: { from: ["paying"], to: "ordered" },
  arrived: { from: ["ordered"], to: "arrived" },
  finish: { from: ["arrived"], to: "done" },
  cancel: { from: ["open", "checking", "paying", "ordered"], to: "cancelled" },
};

export function nextStatus(status, action) {
  const step = Object.hasOwn(STEPS, action) ? STEPS[action] : undefined;
  if (!step) throw new HttpError(404, "沒有這個動作");
  if (!step.from.includes(status)) throw new HttpError(409, "這個團目前的進度不能這樣做，請重新整理頁面");
  return step.to;
}

// ---------- 金額 ----------

/** 把整數運費依權重分給每個人。先給整數部分，剩下的 1 元依小數大小補，總和一定等於 fee。 */
export function splitFee(fee, weights) {
  const total = weights.reduce((a, b) => a + b, 0);
  if (total === 0) return weights.map(() => 0);
  const shares = weights.map((w) => Math.floor((fee * w) / total));
  const rest = weights.map((w, i) => ({ i, left: (fee * w) % total })).sort((a, b) => b.left - a.left || a.i - b.i);
  const lack = fee - shares.reduce((a, b) => a + b, 0);
  for (let k = 0; k < lack; k += 1) shares[rest[k].i] += 1;
  return shares;
}

/** 買 amount 元要付多少運費。沒買東西就沒有運費。 */
export function shipping(amount, { shipFee, freeOver }) {
  if (amount === 0) return 0;
  return freeOver !== null && amount >= freeOver ? 0 : shipFee;
}

export const subtotal = (items) => items.reduce((sum, item) => sum + (item.missing ? 0 : item.price * item.qty), 0);

/**
 * 算出整團的帳。
 * rule：{ shipFee, freeOver, actualFee, split }；orders：[{ id, items }]
 * saved 是「大家各買各的」和「併成一箱」的運費差額。
 */
export function settle(rule, orders) {
  const amounts = orders.map((order) => subtotal(order.items));
  const total = amounts.reduce((a, b) => a + b, 0);
  const fee = total === 0 ? 0 : (rule.actualFee ?? shipping(total, rule));
  const shares = splitFee(fee, rule.split === "equal" ? amounts.map((a) => (a > 0 ? 1 : 0)) : amounts);
  const alone = amounts.map((amount) => shipping(amount, rule));
  return {
    total,
    fee,
    toFree: rule.freeOver === null ? null : Math.max(0, rule.freeOver - total),
    saved: Math.max(0, alone.reduce((a, b) => a + b, 0) - fee),
    lines: orders.map((order, i) => ({
      id: order.id,
      subtotal: amounts[i],
      share: shares[i],
      due: amounts[i] + shares[i],
      alone: alone[i],
    })),
  };
}

// ---------- 檢查輸入 ----------

export function text(value, label, max, { required = true, lines = false } = {}) {
  if (value === undefined || value === null) value = "";
  if (typeof value !== "string") throw bad(`${label}格式不對`);
  const clean = (lines ? value.replace(/\r\n?/g, "\n").replace(/[^\S\n]+/g, " ") : value.replace(/\s+/g, " ")).trim();
  if (required && !clean) throw bad(`請填寫${label}`);
  if ([...clean].length > max) throw bad(`${label}最多 ${max} 個字`);
  return clean;
}

export function integer(value, label, min, max) {
  if (typeof value !== "number" || !Number.isInteger(value)) throw bad(`${label}必須是整數`);
  if (value < min || value > max) throw bad(`${label}必須在 ${min} 到 ${max} 之間`);
  return value;
}

export function oneOf(value, label, list) {
  if (!list.includes(value)) throw bad(`請選擇${label}`);
  return value;
}

/** 只接受 http 與 https，避免有人放 javascript: 連結 */
export function link(value, label) {
  const clean = text(value, label, 500, { required: false });
  if (!clean) return "";
  const url = URL.canParse(clean) ? new URL(clean) : null;
  if (!url || !["http:", "https:"].includes(url.protocol)) throw bad(`${label}必須是 http 或 https 網址`);
  return url.href;
}

export function deadline(value, now) {
  integer(value, "截止時間", 0, Number.MAX_SAFE_INTEGER);
  if (value <= now) throw bad("截止時間必須在未來");
  if (value > now + 60 * DAY) throw bad("截止時間最多只能設 60 天後");
  return value;
}

export function groupInput(body, now) {
  return {
    title: text(body.title, "標題", 40),
    store: text(body.store, "商店名稱", 30),
    storeUrl: link(body.storeUrl, "商店網址"),
    category: oneOf(body.category, "分類", CATEGORIES),
    area: oneOf(body.area, "取貨鄉鎮", AREAS),
    description: text(body.description, "說明", 1000, { required: false, lines: true }),
    shipFee: integer(body.shipFee, "運費", 0, 10_000),
    freeOver: body.freeOver === null || body.freeOver === undefined ? null : integer(body.freeOver, "免運門檻", 1, 1_000_000),
    split: oneOf(body.split, "運費分攤方式", ["amount", "equal"]),
    maxMembers: integer(body.maxMembers, "人數上限", 2, 50),
    deadline: deadline(body.deadline, now),
    pickupPlace: text(body.pickupPlace, "取貨地點", 100),
    payInfo: text(body.payInfo, "付款方式", 200, { lines: true }),
  };
}

export function itemsInput(list) {
  if (!Array.isArray(list) || list.length === 0) throw bad("請至少填一項商品");
  if (list.length > MAX_ITEMS) throw bad(`一個人最多 ${MAX_ITEMS} 項商品`);
  return list.map((item) => ({
    name: text(item?.name, "商品名稱", 80),
    url: link(item?.url, "商品網址"),
    price: integer(item?.price, "單價", 1, 100_000),
    qty: integer(item?.qty, "數量", 1, 99),
  }));
}

export function account(body) {
  const username = text(body.username, "帳號", 20);
  if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) throw bad("帳號必須是 3 到 20 個英文字母、數字或底線");
  const { password } = body;
  if (typeof password !== "string" || password.length < 8 || password.length > 100) throw bad("密碼長度必須是 8 到 100 個字元");
  return { username, password };
}
