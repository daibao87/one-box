// 團以外的功能：許願池、個人頁、通知、統計與管理員後台。
import { notify, TRUST } from "./groups.js";
import { AREAS, HttpError, integer, link, oneOf, text } from "../public/rules.js";

export async function stats(c) {
  return c.db.prepare(
    `SELECT COUNT(*) AS done, COALESCE(SUM(saved), 0) AS saved,
       (SELECT COUNT(*) FROM groups g JOIN users u ON u.id = g.host_id WHERE g.status = 'open' AND g.deadline > ? AND g.hidden = 0 AND u.suspended = 0) AS open
     FROM groups WHERE status = 'done'`,
  ).bind(c.now).first(); // prettier-ignore
}

export async function profile(c) {
  const [users, trust, reviews] = await c.db.batch([
    c.db.prepare("SELECT id, name, created_at AS since, suspended FROM users WHERE id = ?").bind(c.id),
    c.db.prepare(TRUST).bind(c.id),
    c.db.prepare(
      `SELECT r.stars, r.body, r.created_at AS at, u.name AS fromName, g.title, (g.host_id = r.to_id) AS asHost
       FROM reviews r JOIN users u ON u.id = r.from_id JOIN groups g ON g.id = r.group_id WHERE r.to_id = ? ORDER BY r.created_at DESC LIMIT 50`,
    ).bind(c.id),
  ]); // prettier-ignore
  const user = users.results[0];
  if (!user) throw new HttpError(404, "找不到這位使用者");
  return { ...user, suspended: Boolean(user.suspended), ...trust.results[0], reviews: reviews.results.map((r) => ({ ...r, asHost: Boolean(r.asHost) })) };
}

// ---------- 許願池 ----------

export async function wishes(c) {
  const { results } = await c.db.prepare(
    `SELECT w.id, w.title, w.store, w.store_url AS storeUrl, w.area, w.note, w.group_id AS groupId, w.user_id AS userId, u.name, w.created_at AS at,
       (SELECT COUNT(*) FROM wish_votes WHERE wish_id = w.id) + 1 AS people,
       EXISTS (SELECT 1 FROM wish_votes WHERE wish_id = w.id AND user_id = ?) AS voted
     FROM wishes w JOIN users u ON u.id = w.user_id WHERE u.suspended = 0
     ORDER BY w.group_id IS NOT NULL, people DESC, w.id DESC LIMIT 60`,
  ).bind(c.user?.id ?? 0).all(); // prettier-ignore
  return { wishes: results.map((w) => ({ ...w, voted: Boolean(w.voted) })) };
}

export async function addWish(c) {
  const wish = [
    c.user.id,
    text(c.body.title, "想買的東西", 40),
    text(c.body.store, "商店名稱", 30),
    link(c.body.storeUrl, "商店網址"),
    oneOf(c.body.area, "取貨鄉鎮", AREAS),
    text(c.body.note, "備註", 100, { required: false }),
    c.now,
  ];
  const row = await c.db.prepare("INSERT INTO wishes (user_id, title, store, store_url, area, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id").bind(...wish).first();
  return { status: 201, body: row };
}

export async function voteWish(c) {
  const wish = await c.db.prepare("SELECT user_id, group_id FROM wishes WHERE id = ?").bind(c.id).first();
  if (!wish) throw new HttpError(404, "找不到這個願望");
  if (wish.user_id === c.user.id) throw new HttpError(409, "這是你自己的願望");
  if (wish.group_id) throw new HttpError(409, "已經有人開團了，直接去跟團吧");
  const sql = c.body.want === true ? "INSERT OR IGNORE INTO wish_votes VALUES (?, ?)" : "DELETE FROM wish_votes WHERE wish_id = ? AND user_id = ?";
  await c.db.prepare(sql).bind(c.id, c.user.id).run();
  return {};
}

export async function removeWish(c) {
  const { meta } = await c.db.prepare("DELETE FROM wishes WHERE id = ? AND user_id = ?").bind(c.id, c.user.id).run();
  if (!meta.changes) throw new HttpError(404, "找不到你的這個願望");
  return {};
}

// ---------- 通知 ----------

export async function notifications(c) {
  const { results } = await c.db.prepare("SELECT id, body, link, is_read AS isRead, created_at AS at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50").bind(c.user.id).all();
  return { notifications: results.map((n) => ({ ...n, isRead: Boolean(n.isRead) })) };
}

export async function readNotifications(c) {
  // 只標示到畫面上看過的那一則，避免漏看剛剛才來的通知
  await c.db.prepare("UPDATE notifications SET is_read = 1 WHERE user_id = ? AND id <= ?").bind(c.user.id, integer(c.body.upTo, "通知編號", 0, 1e15)).run();
  return {};
}

// ---------- 管理員 ----------

export async function reports(c) {
  const { results } = await c.db.prepare(
    `SELECT r.id, r.reason, r.created_at AS at, r.group_id AS groupId, g.title, g.host_id AS hostId, h.name AS hostName, h.suspended, u.name AS reporter
     FROM reports r JOIN groups g ON g.id = r.group_id JOIN users h ON h.id = g.host_id JOIN users u ON u.id = r.user_id
     WHERE r.result = '' ORDER BY r.id`,
  ).all(); // prettier-ignore
  return { reports: results.map((r) => ({ ...r, suspended: Boolean(r.suspended) })) };
}

export async function resolveReport(c) {
  const result = oneOf(c.body.result, "處理方式", ["hidden", "dismissed"]);
  const row = await c.db.prepare("SELECT r.group_id, g.title, g.host_id FROM reports r JOIN groups g ON g.id = r.group_id WHERE r.id = ? AND r.result = ''").bind(c.id).first();
  if (!row) throw new HttpError(404, "找不到這筆檢舉，或已經處理過了");
  if (result === "dismissed") {
    await c.db.prepare("UPDATE reports SET result = 'dismissed' WHERE id = ?").bind(c.id).run();
    return {};
  }
  await c.db.batch([
    c.db.prepare("UPDATE groups SET hidden = 1 WHERE id = ?").bind(row.group_id),
    c.db.prepare("UPDATE reports SET result = 'hidden' WHERE group_id = ? AND result = ''").bind(row.group_id),
    ...notify(c.db, [row.host_id], `「${row.title}」被檢舉，管理員已下架`, `/g/${row.group_id}`, c.now),
  ]);
  return {};
}

export async function suspend(c) {
  if (c.id === c.user.id) throw new HttpError(409, "不能停權自己");
  const on = c.body.suspended === true;
  const { meta } = await c.db.prepare("UPDATE users SET suspended = ? WHERE id = ?").bind(on ? 1 : 0, c.id).run();
  if (!meta.changes) throw new HttpError(404, "找不到這位使用者");
  if (on) await c.db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(c.id).run();
  return {};
}
