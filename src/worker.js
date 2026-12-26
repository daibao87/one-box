// 進入點：比對路徑、檢查登入、統一錯誤格式。
import * as auth from "./auth.js";
import * as community from "./community.js";
import * as groups from "./groups.js";
import { AREAS, CATEGORIES, HttpError } from "../public/rules.js";

const MAX_BODY = 32 * 1024;

// [方法, 路徑, 誰可以用, 處理函式]。路徑裡的 :n 是數字，會依序放進 c.params。
const ROUTES = [
  ["GET", "/api/options", "all", () => ({ categories: CATEGORIES, areas: AREAS })],
  ["GET", "/api/stats", "all", community.stats],
  ["POST", "/api/register", "all", auth.register],
  ["POST", "/api/login", "all", auth.login],
  ["POST", "/api/logout", "all", auth.logout],
  ["GET", "/api/me", "all", auth.me],
  ["GET", "/api/mine", "user", groups.mine],
  ["GET", "/api/groups", "all", groups.list],
  ["POST", "/api/groups", "user", groups.create],
  ["GET", "/api/groups/:n", "all", groups.detail],
  ["PATCH", "/api/groups/:n", "user", groups.edit],
  ["PUT", "/api/groups/:n/order", "user", groups.join],
  ["DELETE", "/api/groups/:n/order", "user", groups.leave],
  ["POST", "/api/groups/:n/steps/:word", "user", groups.advance],
  ["POST", "/api/groups/:n/items/:n/missing", "user", groups.setMissing],
  ["POST", "/api/groups/:n/paid", "user", groups.claimPaid],
  ["POST", "/api/groups/:n/orders/:n/payment", "user", groups.confirmPaid],
  ["POST", "/api/groups/:n/orders/:n/pickup", "user", groups.pickup],
  ["POST", "/api/groups/:n/orders/:n/drop", "user", groups.drop],
  ["POST", "/api/groups/:n/refunded", "user", groups.refunded],
  ["POST", "/api/groups/:n/comments", "user", groups.comment],
  ["POST", "/api/groups/:n/reviews", "user", groups.review],
  ["POST", "/api/groups/:n/reports", "user", groups.report],
  ["GET", "/api/users/:n", "all", community.profile],
  ["GET", "/api/wishes", "all", community.wishes],
  ["POST", "/api/wishes", "user", community.addWish],
  ["POST", "/api/wishes/:n/vote", "user", community.voteWish],
  ["DELETE", "/api/wishes/:n", "user", community.removeWish],
  ["GET", "/api/notifications", "user", community.notifications],
  ["POST", "/api/notifications/read", "user", community.readNotifications],
  ["GET", "/api/admin/reports", "admin", community.reports],
  ["POST", "/api/admin/reports/:n", "admin", community.resolveReport],
  ["POST", "/api/admin/users/:n", "admin", community.suspend],
].map(([method, path, access, handler]) => ({
  method,
  access,
  handler,
  pattern: new RegExp(`^${path.replaceAll(":n", "(\\d{1,12})").replaceAll(":word", "([a-z]{1,20})")}$`),
}));

async function readBody(request) {
  // 只收 JSON，並檢查來源網站：別的網站無法替使用者送出表單
  if (!request.headers.get("Content-Type")?.startsWith("application/json")) throw new HttpError(415, "請使用 JSON 格式");
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY) throw new HttpError(413, "內容太長");
  const raw = await request.text();
  if (raw.length > MAX_BODY) throw new HttpError(413, "內容太長");
  try {
    const body = JSON.parse(raw);
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch {
    // 下面統一回報
  }
  throw new HttpError(400, "內容不是正確的 JSON 物件");
}

async function handle(request, env) {
  const url = new URL(request.url);
  const matches = ROUTES.filter((route) => route.pattern.test(url.pathname));
  if (!matches.length) throw new HttpError(404, "沒有這個網址");
  const route = matches.find((item) => item.method === request.method);
  if (!route) throw new HttpError(405, "不支援這個方法");

  const params = url.pathname.match(route.pattern).slice(1);
  const c = { request, db: env.DB, now: Date.now(), query: url.searchParams, params, id: Number(params[0]), body: {} };
  if (request.method !== "GET") {
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) throw new HttpError(403, "不接受其他網站送來的要求");
    c.body = await readBody(request);
  }
  c.user = await auth.currentUser(c);
  if (route.access !== "all" && !c.user) throw new HttpError(401, "請先登入");
  if (route.access === "admin" && !c.user.isAdmin) throw new HttpError(403, "只有管理員可以使用");

  const result = await route.handler(c);
  // 處理函式可以直接回傳資料，或回傳 { status, headers, body } 指定更多細節
  const full = result && "body" in result && typeof result.body === "object" ? result : { body: result };
  return Response.json(full.body, { status: full.status ?? 200, headers: { "Cache-Control": "no-store", ...full.headers } });
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (error) {
      if (error instanceof HttpError) return Response.json({ error: error.message }, { status: error.status, headers: { "Cache-Control": "no-store" } });
      console.error(JSON.stringify({ message: "unexpected error", path: new URL(request.url).pathname, error: String(error?.stack ?? error) }));
      return Response.json({ error: "伺服器發生錯誤，請稍後再試" }, { status: 500 });
    }
  },

  async scheduled(_event, env) {
    const closed = await groups.closeExpired(env.DB, Date.now());
    console.log(JSON.stringify({ message: "closed expired groups", closed }));
  },
};
