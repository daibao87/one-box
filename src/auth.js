// 帳號：密碼用 PBKDF2 加鹽雜湊；登入後發一組隨機 token，資料庫只存它的雜湊。
import { account, HttpError, text } from "../public/rules.js";

const SESSION_DAYS = 14;
const COOKIE = "one_box";
const MAX_FAILURES = 5;
const FAILURE_WINDOW = 15 * 60_000;

const encoder = new TextEncoder();
const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
const randomHex = (size) => hex(crypto.getRandomValues(new Uint8Array(size)));
const sha256 = async (value) => hex(await crypto.subtle.digest("SHA-256", encoder.encode(value)));

export async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", salt: encoder.encode(salt), iterations: 100_000, hash: "SHA-256" }, key, 256));
}

const sameHash = (a, b) => crypto.subtle.timingSafeEqual(encoder.encode(a), encoder.encode(b));

function cookie(request, value, maxAge) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

const tokenOf = (request) => request.headers.get("Cookie")?.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]{64})`))?.[1];

export async function currentUser({ request, db, now }) {
  const token = tokenOf(request);
  if (!token) return null;
  return db
    .prepare(
      `SELECT u.id, u.username, u.name, u.is_admin AS isAdmin FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ? AND u.suspended = 0`,
    )
    .bind(await sha256(token), now)
    .first();
}

async function openSession({ request, db, now }, userId) {
  const token = randomHex(32);
  await db.batch([
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").bind(await sha256(token), userId, now + SESSION_DAYS * 86_400_000),
  ]);
  return { "Set-Cookie": cookie(request, token, SESSION_DAYS * 86_400) };
}

export async function register(c) {
  const { username, password } = account(c.body);
  const name = text(c.body.name, "暱稱", 12);
  const salt = randomHex(16);
  const row = await c.db
    .prepare("INSERT OR IGNORE INTO users (username, name, salt, hash, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id")
    .bind(username, name, salt, await hashPassword(password, salt), c.now)
    .first();
  if (!row) throw new HttpError(409, "這個帳號已經有人使用");
  return { status: 201, headers: await openSession(c, row.id), body: { id: row.id, name } };
}

export async function login(c) {
  const username = String(c.body.username ?? "").trim().slice(0, 20);
  const password = String(c.body.password ?? "").slice(0, 100);
  const who = `${username.toLowerCase()}|${c.request.headers.get("CF-Connecting-IP") ?? ""}`;
  const failures = await c.db.prepare("SELECT COUNT(*) AS n FROM login_failures WHERE who = ? AND at > ?").bind(who, c.now - FAILURE_WINDOW).first("n");
  if (failures >= MAX_FAILURES) throw new HttpError(429, "錯誤次數太多，請 15 分鐘後再試");

  const user = await c.db.prepare("SELECT id, name, salt, hash, suspended FROM users WHERE username = ?").bind(username).first();
  // 帳號不存在時也算一次雜湊，讓回應時間看不出帳號是否存在
  const hash = await hashPassword(password, user?.salt ?? "no-such-user");
  if (!user || !sameHash(hash, user.hash)) {
    await c.db.batch([
      c.db.prepare("DELETE FROM login_failures WHERE at <= ?").bind(c.now - FAILURE_WINDOW),
      c.db.prepare("INSERT INTO login_failures VALUES (?, ?)").bind(who, c.now),
    ]);
    throw new HttpError(401, "帳號或密碼不對");
  }
  if (user.suspended) throw new HttpError(403, "這個帳號已被停權");
  await c.db.prepare("DELETE FROM login_failures WHERE who = ?").bind(who).run();
  return { headers: await openSession(c, user.id), body: { id: user.id, name: user.name } };
}

export async function logout(c) {
  const token = tokenOf(c.request);
  if (token) await c.db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  return { headers: { "Set-Cookie": cookie(c.request, "", 0) }, body: {} };
}

export async function me(c) {
  if (!c.user) return { user: null };
  const unread = await c.db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND is_read = 0").bind(c.user.id).first("n");
  return { user: { ...c.user, isAdmin: Boolean(c.user.isAdmin) }, unread };
}
