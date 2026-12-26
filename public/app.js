// 進入點：網址對應到頁面、上方選單、登入狀態。
import { createGroup, editGroup, groupPage, home } from "./groups.js";
import { adminPage, inboxPage, loginPage, minePage, profilePage, rulesPage, wishesPage } from "./people.js";
import { api, h, toast } from "./ui.js";

export const session = { user: null, unread: 0, options: null };

// 需要登入的頁面加上 user: true
const ROUTES = [
  [/^\/$/, home],
  [/^\/g\/(\d+)$/, groupPage],
  [/^\/g\/(\d+)\/edit$/, editGroup, true],
  [/^\/new$/, createGroup, true],
  [/^\/wishes$/, wishesPage],
  [/^\/mine$/, minePage, true],
  [/^\/inbox$/, inboxPage, true],
  [/^\/u\/(\d+)$/, profilePage],
  [/^\/admin$/, adminPage, true],
  [/^\/rules$/, rulesPage],
  [/^\/(login|register)$/, loginPage],
];

export function go(path, { replace = false } = {}) {
  history[replace ? "replaceState" : "pushState"](null, "", path);
  return render();
}

export async function refreshSession() {
  const { user, unread = 0 } = await api("GET", "/me");
  Object.assign(session, { user, unread });
  drawTop();
}

function drawTop() {
  const { user, unread } = session;
  const item = (path, label) => h("a", { href: path, ariaCurrent: location.pathname === path ? "page" : null }, label);
  document.querySelector("#top").replaceChildren(
    h("a", { className: "logo", href: "/" }, h("img", { src: "/icon.svg", alt: "", width: 30, height: 30 }), "併一箱"),
    h("nav", { ariaLabel: "主選單" },
      item("/", "逛團"), item("/wishes", "許願池"), user && item("/mine", "我的團"),
      user?.isAdmin && item("/admin", "管理"),
      user && item("/inbox", unread ? `通知 ${unread}` : "通知")),
    h("div", { className: "who" },
      user ? [h("a", { href: `/u/${user.id}` }, user.name), h("button", { type: "button", onclick: logout }, "登出")] : h("a", { href: "/login" }, "登入"),
      h("a", { className: "button primary", href: "/new" }, "我要開團")),
  ); // prettier-ignore
}

async function logout() {
  await api("POST", "/logout");
  await refreshSession();
  await go("/");
}

let turn = 0;
export async function render() {
  const mine = (turn += 1);
  const main = document.querySelector("#main");
  const found = ROUTES.map(([pattern, page, user]) => ({ page, user, match: location.pathname.match(pattern) })).find((route) => route.match);
  try {
    session.options ??= await api("GET", "/options");
    await refreshSession();
    if (found?.user && !session.user) return go(`/login?next=${encodeURIComponent(location.pathname + location.search)}`, { replace: true });
    const content = found ? await found.page(...found.match.slice(1)) : h("p", { className: "empty" }, "沒有這個頁面。", h("a", { href: "/" }, "回到逛團"));
    if (mine !== turn) return; // 等資料的時候使用者已經換頁
    main.replaceChildren(...[content].flat().filter(Boolean));
    document.title = main.querySelector("h1") ? `${main.querySelector("h1").textContent}｜併一箱` : "併一箱";
  } catch (error) {
    if (mine !== turn) return;
    if (!error.status) console.error(error);
    main.replaceChildren(h("div", { className: "empty" }, h("p", {}, error.message), h("a", { href: "/" }, "回到逛團")));
  }
}

// 站內連結不重新載入整頁
document.addEventListener("click", (event) => {
  const link = event.target.closest?.("a[href^='/']");
  if (!link || event.defaultPrevented || event.button || event.ctrlKey || event.metaKey || event.shiftKey || link.target) return;
  event.preventDefault();
  go(link.getAttribute("href")).then(() => {
    scrollTo(0, 0);
    document.querySelector("#main").focus({ preventScroll: true });
  });
});
addEventListener("popstate", render);
setInterval(() => session.user && !document.hidden && refreshSession().catch(() => {}), 60_000);

render().catch((error) => toast(error.message, true));
