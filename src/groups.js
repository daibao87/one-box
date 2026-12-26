// 團：開團、跟團、推進流程、付款、取貨、留言、評價。
import { groupInput, HttpError, deadline as checkDeadline, integer, itemsInput, nextStatus, settle, text } from "../public/rules.js";

const PAGE = 12;
const deny = (message) => new HttpError(403, message);
const conflict = (message) => new HttpError(409, message);

export const notify = (db, userIds, body, link, now) =>
  [...new Set(userIds)].map((id) => db.prepare("INSERT INTO notifications (user_id, body, link, created_at) VALUES (?, ?, ?, ?)").bind(id, body, link, now));

const ruleOf = (g) => ({ shipFee: g.ship_fee, freeOver: g.free_over, actualFee: g.actual_fee, split: g.split });

/** 收掉過了截止時間的團並通知主揪。排程會呼叫，讀取單一團時也會先呼叫。 */
export async function closeExpired(db, now, id = null) {
  const { results } = await db
    .prepare(`UPDATE groups SET status = 'checking' WHERE status = 'open' AND deadline <= ?1 AND (?2 IS NULL OR id = ?2) RETURNING id, host_id, title`)
    .bind(now, id)
    .all();
  if (results.length) await db.batch(results.flatMap((g) => notify(db, [g.host_id], `「${g.title}」截止了，請對單並確認運費`, `/g/${g.id}`, now)));
  return results.length;
}

/** 一次讀出整團的資料。大部分操作都要先看過它才能判斷權限。 */
async function load(c, id) {
  await closeExpired(c.db, c.now, id);
  const [groups, orders, items] = await c.db.batch([
    c.db.prepare("SELECT g.*, u.name AS host_name, u.suspended FROM groups g JOIN users u ON u.id = g.host_id WHERE g.id = ?").bind(id),
    c.db.prepare("SELECT o.*, u.name FROM orders o JOIN users u ON u.id = o.user_id WHERE o.group_id = ? ORDER BY o.id").bind(id),
    c.db.prepare("SELECT i.* FROM items i JOIN orders o ON o.id = i.order_id WHERE o.group_id = ? ORDER BY i.id").bind(id),
  ]);
  const group = groups.results[0];
  if (!group) throw new HttpError(404, "找不到這個團");
  for (const order of orders.results) order.items = items.results.filter((item) => item.order_id === order.id);
  const isHost = c.user?.id === group.host_id;
  const mine = orders.results.find((order) => order.user_id === c.user?.id);
  if ((group.hidden || group.suspended) && !isHost && !mine && !c.user?.isAdmin) throw new HttpError(404, "找不到這個團");
  return { group, orders: orders.results, isHost, mine, bill: settle(ruleOf(group), orders.results) };
}

const active = (order) => order.items.some((item) => !item.missing);

// ---------- 瀏覽 ----------

export async function list(c) {
  const q = c.query.get("q")?.trim().slice(0, 40) ?? "";
  const page = Math.max(0, Number.parseInt(c.query.get("page") ?? "0", 10) || 0);
  const where = ["g.status = 'open'", "g.deadline > ?", "g.hidden = 0", "u.suspended = 0"];
  const values = [c.now];
  if (q) {
    // 跳脫 % 與 _，使用者輸入的這兩個字才會被當成一般文字
    const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    where.push("(g.title LIKE ? ESCAPE '\\' OR g.store LIKE ? ESCAPE '\\')");
    values.push(like, like);
  }
  for (const key of ["category", "area"]) {
    if (c.query.get(key)) {
      where.push(`g.${key} = ?`);
      values.push(c.query.get(key));
    }
  }
  const order = { new: "g.id DESC", near: "CASE WHEN g.free_over IS NULL OR total >= g.free_over THEN 1 ELSE 0 END, g.free_over - total, g.id DESC" }[c.query.get("sort")] ?? "g.deadline, g.id";
  const { results } = await c.db
    .prepare(
      `SELECT g.id, g.title, g.store, g.category, g.area, g.ship_fee, g.free_over, g.actual_fee, g.split, g.max_members, g.deadline, u.name AS host_name,
         COALESCE((SELECT SUM(i.price * i.qty) FROM items i JOIN orders o ON o.id = i.order_id WHERE o.group_id = g.id AND i.missing = 0), 0) AS total
       FROM groups g JOIN users u ON u.id = g.host_id WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ${PAGE + 1} OFFSET ${page * PAGE}`,
    )
    .bind(...values)
    .all();
  const shown = results.slice(0, PAGE);
  return { groups: await withAmounts(c.db, shown), more: results.length > PAGE };
}

/** 幫清單上的每一團補上每個人的金額，畫面才能畫出箱子 */
async function withAmounts(db, groups) {
  if (!groups.length) return [];
  const { results } = await db
    .prepare(
      `SELECT o.group_id, SUM(i.price * i.qty) AS amount FROM orders o JOIN items i ON i.order_id = o.id AND i.missing = 0
       WHERE o.group_id IN (${groups.map(() => "?").join()}) GROUP BY o.id ORDER BY o.id`,
    )
    .bind(...groups.map((g) => g.id))
    .all();
  return groups.map((g) => {
    const amounts = results.filter((row) => row.group_id === g.id).map((row) => row.amount);
    const bill = settle(ruleOf(g), amounts.map((amount, id) => ({ id, items: [{ price: amount, qty: 1 }] })));
    return {
      id: g.id, title: g.title, store: g.store, category: g.category, area: g.area, hostName: g.host_name, status: g.status ?? "open",
      deadline: g.deadline, maxMembers: g.max_members, shipFee: g.ship_fee, freeOver: g.free_over,
      amounts, total: bill.total, fee: bill.fee, toFree: bill.toFree, saved: bill.saved,
    }; // prettier-ignore
  });
}

export async function detail(c) {
  const { group: g, orders, isHost, mine, bill } = await load(c, c.id);
  const inside = isHost || Boolean(mine);
  const [comments, reviews, host, reported] = await c.db.batch([
    c.db.prepare("SELECT m.id, m.user_id AS userId, u.name, m.body, m.created_at AS at FROM comments m JOIN users u ON u.id = m.user_id WHERE m.group_id = ? ORDER BY m.id LIMIT 200").bind(g.id),
    c.db.prepare("SELECT to_id AS toId FROM reviews WHERE group_id = ? AND from_id = ?").bind(g.id, c.user?.id ?? 0),
    c.db.prepare(TRUST).bind(g.host_id),
    c.db.prepare("SELECT 1 FROM reports WHERE group_id = ? AND user_id = ?").bind(g.id, c.user?.id ?? 0),
  ]);
  return {
    id: g.id, title: g.title, store: g.store, storeUrl: g.store_url, category: g.category, area: g.area, description: g.description,
    shipFee: g.ship_fee, freeOver: g.free_over, split: g.split, maxMembers: g.max_members, deadline: g.deadline, eta: g.eta,
    status: g.status, cancelReason: g.cancel_reason, hidden: Boolean(g.hidden),
    host: { id: g.host_id, name: g.host_name, ...host.results[0] },
    total: bill.total, fee: bill.fee, toFree: bill.toFree, saved: bill.saved,
    isHost, joined: Boolean(mine), reviewed: reviews.results.map((row) => row.toId), reported: reported.results.length > 0,
    // 確切地點與付款方式只給團員看
    pickupPlace: inside ? g.pickup_place : null,
    payInfo: inside ? g.pay_info : null,
    // 外人只看得到金額方塊；團員看得到暱稱；只有主揪和本人看得到買了什麼
    orders: orders.map((order, i) => ({
      ...(inside && { id: order.id, userId: order.user_id, name: order.name, payment: order.payment, picked: Boolean(order.picked_at) }),
      ...(inside && { share: order.ship_share ?? bill.lines[i].share, due: order.due ?? bill.lines[i].due, alone: bill.lines[i].alone }),
      ...((isHost || order === mine) && { items: order.items.map(({ id, name, url, price, qty, missing }) => ({ id, name, url, price, qty, missing: Boolean(missing) })), note: order.note }),
      ...(order === mine && { mine: true, pickupCode: order.pickup_code }),
      subtotal: bill.lines[i].subtotal,
    })),
    comments: comments.results,
  }; // prettier-ignore
}

export async function mine(c) {
  const columns = `g.id, g.title, g.store, g.category, g.area, g.ship_fee, g.free_over, g.actual_fee, g.split, g.max_members, g.deadline, u.name AS host_name,
    CASE WHEN g.status = 'open' AND g.deadline <= ?2 THEN 'checking' ELSE g.status END AS status`;
  const [hosting, joined] = await c.db.batch([
    c.db.prepare(`SELECT ${columns} FROM groups g JOIN users u ON u.id = g.host_id WHERE g.host_id = ?1 ORDER BY g.id DESC LIMIT 50`).bind(c.user.id, c.now),
    c.db.prepare(`SELECT ${columns} FROM orders o JOIN groups g ON g.id = o.group_id JOIN users u ON u.id = g.host_id WHERE o.user_id = ?1 AND g.host_id <> ?1 ORDER BY g.id DESC LIMIT 50`).bind(c.user.id, c.now),
  ]);
  return { hosting: await withAmounts(c.db, hosting.results), joined: await withAmounts(c.db, joined.results) };
}

// ---------- 開團與跟團 ----------

export async function create(c) {
  const g = groupInput(c.body, c.now);
  const wishId = c.body.wishId === undefined ? null : integer(c.body.wishId, "許願編號", 1, 1e12);
  const { id } = await c.db
    .prepare(
      `INSERT INTO groups (host_id, title, store, store_url, category, area, description, ship_fee, free_over, split, max_members, deadline, pickup_place, pay_info, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(c.user.id, g.title, g.store, g.storeUrl, g.category, g.area, g.description, g.shipFee, g.freeOver, g.split, g.maxMembers, g.deadline, g.pickupPlace, g.payInfo, c.now)
    .first();
  if (wishId) {
    const wish = await c.db.prepare("UPDATE wishes SET group_id = ? WHERE id = ? AND group_id IS NULL RETURNING title, user_id").bind(id, wishId).first();
    if (wish) {
      const { results } = await c.db.prepare("SELECT user_id FROM wish_votes WHERE wish_id = ?").bind(wishId).all();
      const fans = [wish.user_id, ...results.map((row) => row.user_id)].filter((user) => user !== c.user.id);
      if (fans.length) await c.db.batch(notify(c.db, fans, `你許願的「${wish.title}」有人開團了`, `/g/${id}`, c.now));
    }
  }
  return { status: 201, body: { id } };
}

export async function edit(c) {
  const { group, isHost, orders } = await load(c, c.id);
  if (!isHost) throw deny("只有主揪可以修改");
  if (group.status !== "open") throw conflict("截止之後就不能修改了");
  const now = {
    description: text(c.body.description, "說明", 1000, { required: false, lines: true }),
    deadline: checkDeadline(c.body.deadline, c.now),
    pickupPlace: text(c.body.pickupPlace, "取貨地點", 100),
    payInfo: text(c.body.payInfo, "付款方式", 200, { lines: true }),
  };
  const members = orders.map((order) => order.user_id).filter((id) => id !== c.user.id);
  await c.db.batch([
    c.db.prepare("UPDATE groups SET description = ?, deadline = ?, pickup_place = ?, pay_info = ? WHERE id = ? AND status = 'open'").bind(now.description, now.deadline, now.pickupPlace, now.payInfo, group.id),
    ...notify(c.db, members, `「${group.title}」的內容有更新，請看一下截止時間和取貨地點`, `/g/${group.id}`, c.now),
  ]);
  return {};
}

export async function join(c) {
  const items = itemsInput(c.body.items);
  const note = text(c.body.note, "備註", 100, { required: false });
  const { group, mine: before, isHost } = await load(c, c.id);
  if (group.hidden) throw conflict("這個團已被管理員下架");
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 10_000).padStart(4, "0");
  // 條件直接寫進 SQL：就算兩個人同時搶最後一個名額，或剛好截止，也不會多收
  const open = "g.id = ?1 AND g.status = 'open' AND g.deadline > ?3";
  const results = await c.db.batch([
    c.db.prepare(
      `INSERT OR IGNORE INTO orders (group_id, user_id, pickup_code, created_at)
       SELECT g.id, ?2, ?4, ?3 FROM groups g WHERE ${open} AND (SELECT COUNT(*) FROM orders WHERE group_id = g.id) < g.max_members`,
    ).bind(group.id, c.user.id, c.now, code),
    c.db.prepare(`DELETE FROM items WHERE order_id = (SELECT o.id FROM orders o JOIN groups g ON g.id = o.group_id WHERE ${open} AND o.user_id = ?2)`).bind(group.id, c.user.id, c.now),
    ...items.map((item) =>
      c.db.prepare(
        `INSERT INTO items (order_id, name, url, price, qty) SELECT o.id, ?4, ?5, ?6, ?7 FROM orders o JOIN groups g ON g.id = o.group_id WHERE ${open} AND o.user_id = ?2`,
      ).bind(group.id, c.user.id, c.now, item.name, item.url, item.price, item.qty),
    ),
    c.db.prepare("UPDATE orders SET note = ? WHERE group_id = ? AND user_id = ? AND EXISTS (SELECT 1 FROM groups WHERE id = group_id AND status = 'open' AND deadline > ?)").bind(note, group.id, c.user.id, c.now),
  ]); // prettier-ignore
  if (results[2].meta.changes === 0) throw conflict(group.status === "open" && group.deadline > c.now ? "這個團已經額滿" : "這個團已經截止");
  if (!before && !isHost) await c.db.batch(notify(c.db, [group.host_id], `${c.user.name} 加入了「${group.title}」`, `/g/${group.id}`, c.now));
  return { status: before ? 200 : 201, body: {} };
}

export async function leave(c) {
  const { group, mine: order } = await load(c, c.id);
  if (!order) throw new HttpError(404, "你沒有跟這個團");
  const guard = "(SELECT id FROM orders WHERE id = ? AND EXISTS (SELECT 1 FROM groups WHERE id = group_id AND status = 'open' AND deadline > ?))";
  const [, removed] = await c.db.batch([
    c.db.prepare(`DELETE FROM items WHERE order_id = ${guard}`).bind(order.id, c.now),
    c.db.prepare(`DELETE FROM orders WHERE id = ${guard}`).bind(order.id, c.now),
  ]);
  if (!removed.meta.changes) throw conflict("截止之後不能退出，請留言和主揪討論");
  if (group.host_id !== c.user.id) await c.db.batch(notify(c.db, [group.host_id], `${c.user.name} 退出了「${group.title}」`, `/g/${group.id}`, c.now));
  return {};
}

// ---------- 主揪推進流程 ----------

export async function advance(c) {
  const action = c.params[1];
  const { group, orders, isHost, bill } = await load(c, c.id);
  if (!isHost) throw deny("只有主揪可以操作");
  const to = nextStatus(group.status, action);
  const run = [];
  const change = { sql: "status = ?", values: [to] };
  const others = orders.filter((order) => order.user_id !== group.host_id);
  let message = "";
  let audience = others.filter(active);

  if (action === "bill") {
    // 對單完成：鎖定實際運費，算出每個人要付多少
    if (!orders.some(active)) throw conflict("沒有任何可以下單的商品，請改用取消");
    const fee = integer(c.body.actualFee, "實際運費", 0, 10_000);
    const final = settle({ ...ruleOf(group), actualFee: fee }, orders);
    change.sql += ", actual_fee = ?, saved = ?";
    change.values.push(fee, final.saved);
    orders.forEach((order, i) => {
      const free = order.user_id === group.host_id || final.lines[i].due === 0;
      run.push(c.db.prepare("UPDATE orders SET ship_share = ?, due = ?, payment = ? WHERE id = ?").bind(final.lines[i].share, final.lines[i].due, free ? "confirmed" : "unpaid", order.id));
      if (order.user_id !== group.host_id) {
        const body = free ? `「${group.title}」你的商品都缺貨，這次不用付款` : `「${group.title}」對單完成，請付 ${final.lines[i].due} 元`;
        run.push(...notify(c.db, [order.user_id], body, `/g/${group.id}`, c.now));
      }
    });
    audience = [];
  }
  if (action === "recheck") {
    if (others.some((order) => active(order) && order.payment !== "unpaid")) throw conflict("已經有人付款，不能再改金額");
    change.sql += ", actual_fee = NULL, saved = 0";
    run.push(c.db.prepare("UPDATE orders SET ship_share = NULL, due = NULL, payment = 'unpaid' WHERE group_id = ?").bind(group.id));
    message = `「${group.title}」主揪要重新對單，請先不要付款`;
  }
  if (action === "ordered") {
    const eta = text(c.body.eta, "預計到貨日", 10, { required: false });
    if (eta && !/^\d{4}-\d{2}-\d{2}$/.test(eta)) throw new HttpError(400, "預計到貨日格式不對");
    change.sql += ", eta = ?";
    change.values.push(eta);
    message = `「${group.title}」已經下單${eta ? `，預計 ${eta} 到貨` : ""}`;
  }
  if (action === "arrived") {
    run.push(c.db.prepare("UPDATE orders SET picked_at = ? WHERE group_id = ? AND user_id = ?").bind(c.now, group.id, group.host_id));
    message = `「${group.title}」到貨了，請帶取貨碼去領`;
  }
  if (action === "finish") message = `「${group.title}」結束了，歡迎留下評價`;
  if (action === "cancel") {
    const reason = text(c.body.reason, "取消原因", 100);
    change.sql += ", cancel_reason = ?, saved = 0";
    change.values.push(reason);
    message = `「${group.title}」取消了：${reason}`;
    audience = others;
  }

  // 先搶狀態再做後續，避免連按兩下時重複執行
  const moved = await c.db.prepare(`UPDATE groups SET ${change.sql} WHERE id = ? AND status = ?`).bind(...change.values, group.id, group.status).run();
  if (!moved.meta.changes) throw conflict("進度剛剛已經更新，請重新整理頁面");
  if (message) run.push(...notify(c.db, audience.map((order) => order.user_id), message, `/g/${group.id}`, c.now));
  if (run.length) await c.db.batch(run);
  if (action === "arrived") await finishIfAllPicked(c, group.id);
  return { status: to, saved: bill.saved };
}

export async function setMissing(c) {
  const { group, orders, isHost } = await load(c, c.id);
  if (!isHost) throw deny("只有主揪可以標示缺貨");
  if (group.status !== "checking") throw conflict("只有對單的時候可以標示缺貨");
  const itemId = Number(c.params[1]);
  if (!orders.some((order) => order.items.some((item) => item.id === itemId))) throw new HttpError(404, "找不到這項商品");
  await c.db.prepare("UPDATE items SET missing = ? WHERE id = ?").bind(c.body.missing === true ? 1 : 0, itemId).run();
  return {};
}

// ---------- 付款與取貨 ----------
// 平台不經手金錢，只記錄雙方的確認。

export async function claimPaid(c) {
  const { group, mine: order } = await load(c, c.id);
  if (!order) throw deny("你沒有跟這個團");
  if (!["paying", "ordered", "arrived"].includes(group.status)) throw conflict("現在還不用付款");
  const { meta } = await c.db.prepare("UPDATE orders SET payment = 'claimed' WHERE id = ? AND payment = 'unpaid'").bind(order.id).run();
  if (!meta.changes) throw conflict("你已經回報過付款了");
  await c.db.batch(notify(c.db, [group.host_id], `${c.user.name} 說已付 ${order.due} 元（${group.title}），請確認收款`, `/g/${group.id}`, c.now));
  return {};
}

export async function confirmPaid(c) {
  const { group, orders, isHost } = await load(c, c.id);
  if (!isHost) throw deny("只有主揪可以確認收款");
  if (!["paying", "ordered", "arrived"].includes(group.status)) throw conflict("目前不是收款階段");
  const order = orders.find((item) => item.id === Number(c.params[1]));
  if (!order) throw new HttpError(404, "找不到這位團員");
  const received = c.body.received === true;
  const { meta } = await c.db
    .prepare(`UPDATE orders SET payment = ? WHERE id = ? AND payment IN ('claimed', 'unpaid') AND payment <> ?`)
    .bind(received ? "confirmed" : "unpaid", order.id, received ? "confirmed" : "unpaid")
    .run();
  if (!meta.changes) throw conflict("這筆款項的狀態已經更新過了");
  const body = received ? `主揪已確認收到你的 ${order.due} 元（${group.title}）` : `主揪沒有收到你的款項（${group.title}），請再確認一次`;
  await c.db.batch(notify(c.db, [order.user_id], body, `/g/${group.id}`, c.now));
  return {};
}

/** 有人一直不付款時，主揪可以把他移出，其他人的金額不變，少收的運費由主揪吸收 */
export async function drop(c) {
  const { group, orders, isHost, bill } = await load(c, c.id);
  if (!isHost) throw deny("只有主揪可以移出團員");
  if (group.status !== "paying") throw conflict("只有收款中可以移出沒付款的團員");
  const index = orders.findIndex((item) => item.id === Number(c.params[1]));
  const order = orders[index];
  if (!order || order.user_id === group.host_id) throw new HttpError(404, "找不到這位團員");
  const { meta } = await c.db.prepare("UPDATE orders SET ship_share = 0, due = 0, payment = 'confirmed' WHERE id = ? AND payment = 'unpaid' AND due > 0").bind(order.id).run();
  if (!meta.changes) throw conflict("他已經回報付款，不能移出");
  await c.db.batch([
    c.db.prepare("UPDATE items SET missing = 1 WHERE order_id = ?").bind(order.id),
    c.db.prepare("UPDATE groups SET saved = MAX(0, saved - ?) WHERE id = ?").bind(bill.lines[index].alone, group.id),
    ...notify(c.db, [order.user_id], `你沒有在期限內付款，主揪已把你移出「${group.title}」`, `/g/${group.id}`, c.now),
  ]);
  return {};
}

export async function refunded(c) {
  const { group, mine: order, isHost } = await load(c, c.id);
  if (!order || isHost) throw deny("你沒有跟這個團");
  if (group.status !== "cancelled") throw conflict("這個團沒有取消");
  const { meta } = await c.db.prepare("UPDATE orders SET payment = 'refunded' WHERE id = ? AND payment IN ('claimed', 'confirmed') AND due > 0").bind(order.id).run();
  if (!meta.changes) throw conflict("沒有需要退款的款項");
  await c.db.batch(notify(c.db, [group.host_id], `${c.user.name} 已收到退款（${group.title}）`, `/g/${group.id}`, c.now));
  return {};
}

export async function pickup(c) {
  const { group, orders, isHost } = await load(c, c.id);
  if (!isHost) throw deny("只有主揪可以核對取貨碼");
  if (group.status !== "arrived") throw conflict("貨還沒到");
  const order = orders.find((item) => item.id === Number(c.params[1]));
  if (!order) throw new HttpError(404, "找不到這位團員");
  if (order.picked_at) throw conflict("這位團員已經取貨了");
  if (order.payment !== "confirmed") throw conflict("還沒確認收款，請先確認再交貨");
  if (order.pickup_code !== String(c.body.code ?? "").trim()) throw new HttpError(400, "取貨碼不對");
  await c.db.prepare("UPDATE orders SET picked_at = ? WHERE id = ? AND picked_at IS NULL").bind(c.now, order.id).run();
  return { done: await finishIfAllPicked(c, group.id) };
}

async function finishIfAllPicked(c, id) {
  const { group, orders } = await load(c, id);
  if (group.status !== "arrived" || orders.some((order) => active(order) && !order.picked_at)) return false;
  const { meta } = await c.db.prepare("UPDATE groups SET status = 'done' WHERE id = ? AND status = 'arrived'").bind(id).run();
  if (meta.changes) {
    const everyone = orders.filter(active).map((order) => order.user_id);
    if (everyone.length) await c.db.batch(notify(c.db, everyone, `「${group.title}」所有人都取貨了，歡迎留下評價`, `/g/${id}`, c.now));
  }
  return true;
}

// ---------- 互動 ----------

export async function comment(c) {
  const body = text(c.body.body, "留言", 300, { lines: true });
  const { group, orders, isHost } = await load(c, c.id);
  const audience = isHost ? orders.map((order) => order.user_id) : [group.host_id];
  await c.db.batch([
    c.db.prepare("INSERT INTO comments (group_id, user_id, body, created_at) VALUES (?, ?, ?, ?)").bind(group.id, c.user.id, body, c.now),
    ...notify(c.db, audience.filter((id) => id !== c.user.id), `${c.user.name} 在「${group.title}」留言`, `/g/${group.id}`, c.now),
  ]);
  return { status: 201, body: {} };
}

export async function review(c) {
  const stars = integer(c.body.stars, "星數", 1, 5);
  const body = text(c.body.body, "評語", 100, { required: false });
  const to = integer(c.body.to, "評價對象", 1, 1e12);
  const { group, orders, isHost, mine: order } = await load(c, c.id);
  const finished = group.status === "done";
  const allowed = isHost
    ? finished && orders.some((item) => item.user_id === to && to !== group.host_id && active(item))
    : to === group.host_id && order && active(order) && (finished || order.picked_at);
  if (!allowed) throw deny("完成取貨之後，主揪和團員才能互相評價");
  const { meta } = await c.db.prepare("INSERT OR IGNORE INTO reviews VALUES (?, ?, ?, ?, ?, ?)").bind(group.id, c.user.id, to, stars, body, c.now).run();
  if (!meta.changes) throw conflict("你已經評價過了");
  return { status: 201, body: {} };
}

export async function report(c) {
  const reason = text(c.body.reason, "檢舉原因", 200, { lines: true });
  const { group, isHost } = await load(c, c.id);
  if (isHost) throw deny("不能檢舉自己的團");
  const { meta } = await c.db.prepare("INSERT OR IGNORE INTO reports (group_id, user_id, reason, created_at) VALUES (?, ?, ?, ?)").bind(group.id, c.user.id, reason, c.now).run();
  if (!meta.changes) throw conflict("你已經檢舉過這個團");
  return { status: 201, body: {} };
}

export const TRUST = `SELECT
  (SELECT COUNT(*) FROM groups WHERE host_id = ?1 AND status = 'done') AS hosted,
  (SELECT COUNT(*) FROM groups WHERE host_id = ?1 AND status = 'cancelled') AS cancelled,
  (SELECT COUNT(*) FROM orders o JOIN groups g ON g.id = o.group_id WHERE o.user_id = ?1 AND g.host_id <> ?1 AND o.picked_at IS NOT NULL) AS joinedDone,
  (SELECT COUNT(*) FROM reviews WHERE to_id = ?1) AS reviewCount,
  (SELECT ROUND(AVG(stars), 1) FROM reviews WHERE to_id = ?1) AS stars`;
