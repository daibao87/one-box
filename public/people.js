// 登入、我的團、許願池、通知、個人頁、管理與平台規則。
import { go, refreshSession, render, session } from "./app.js";
import { card } from "./groups.js";
import { api, ask, busy, button, dateTime, day, field, h, select, toast } from "./ui.js";

export async function loginPage(kind) {
  const next = new URLSearchParams(location.search).get("next") ?? "/";
  // 只接受站內路徑，避免登入後被帶去別的網站
  const target = /^\/(?![/\\])/.test(next) ? next : "/";
  const signup = kind === "register";
  const other = `/${signup ? "login" : "register"}?next=${encodeURIComponent(target)}`;
  return h("form", {
    className: "sheet narrow small-form",
    onsubmit: busy(async (form) => {
      await api("POST", `/${kind}`, Object.fromEntries(new FormData(form)));
      await go(target, { replace: true });
    }),
  },
    h("h1", {}, signup ? "註冊" : "登入"),
    signup && field("暱稱", h("input", { name: "name", required: true, maxLength: 12, autocomplete: "nickname" }), "團員和主揪會看到這個名字，不必用真名。"),
    field("帳號", h("input", { name: "username", required: true, maxLength: 20, autocomplete: "username", autocapitalize: "none", spellcheck: false }), signup && "3 到 20 個英文字母、數字或底線"),
    field("密碼", h("input", { name: "password", type: "password", required: true, minLength: signup ? 8 : 1, maxLength: 100, autocomplete: signup ? "new-password" : "current-password" }), signup && "至少 8 個字元。目前沒有忘記密碼的功能，請記好。"),
    h("button", { type: "submit", className: "primary" }, signup ? "註冊" : "登入"),
    h("p", {}, signup ? "已經有帳號了？" : "還沒有帳號？", h("a", { href: other }, signup ? "登入" : "註冊"))); // prettier-ignore
}

export async function minePage() {
  const { hosting, joined } = await api("GET", "/mine");
  const part = (title, groups, empty) => h("section", {}, h("h2", {}, title), groups.length ? h("ul", { className: "cards" }, groups.map(card)) : h("p", {}, empty));
  return [h("h1", {}, "我的團"), part("我開的團", hosting, "你還沒有開過團。"), part("我跟的團", joined, "你還沒有跟過團。")];
}

export async function wishesPage() {
  const { wishes } = await api("GET", "/wishes");
  const me = session.user?.id;
  const login = `/login?next=/wishes`;
  const item = (wish) => {
    const start = `/new?${new URLSearchParams({ wish: wish.id, title: `${wish.title}團`, store: wish.store, storeUrl: wish.storeUrl, area: wish.area })}`;
    return h("li", { className: "wish" },
      h("p", { className: "count" }, h("strong", {}, wish.people), "人想要"),
      h("div", {}, h("h3", {}, wish.title), h("p", {}, `${wish.store}，${wish.area}取貨`), wish.note && h("p", {}, wish.note), h("small", {}, `${wish.name}，${day(wish.at)}`)),
      h("div", { className: "row" },
        wish.groupId ? h("a", { className: "button primary", href: `/g/${wish.groupId}` }, "已開團，去看看") : [
          wish.userId === me ? button("收回願望", async () => (await api("DELETE", `/wishes/${wish.id}`), render()), "quiet")
          : me ? button(wish.voted ? "取消想要" : "我也想要", async () => (await api("POST", `/wishes/${wish.id}/vote`, { want: !wish.voted }), render()))
          : h("a", { className: "button", href: login }, "我也想要"),
          h("a", { className: "button primary", href: start }, "我來開團"),
        ])); // prettier-ignore
  };
  const form = me
    ? h("form", {
        className: "sheet",
        onsubmit: busy(async (target) => {
          await api("POST", "/wishes", Object.fromEntries(new FormData(target)));
          toast("許願成功，有人開團會通知你");
          await render();
        }),
      },
        h("h2", {}, "我想買"),
        h("div", { className: "pair" }, field("想買的東西", h("input", { name: "title", required: true, maxLength: 40 })), field("商店名稱", h("input", { name: "store", required: true, maxLength: 30 }))),
        h("div", { className: "pair" }, field("商店網址（可不填）", h("input", { name: "storeUrl", type: "url", maxLength: 500 })), field("取貨鄉鎮", select("area", session.options.areas))),
        field("備註（可不填）", h("input", { name: "note", maxLength: 100 })),
        h("button", { type: "submit", className: "primary" }, "許願"))
    : h("p", {}, h("a", { href: login }, "登入"), "後就能許願。"); // prettier-ignore
  return [
    h("h1", {}, "許願池"),
    h("p", {}, "想買但不想自己開團？先許願。越多人想要，越容易有人開團。"),
    wishes.length ? h("ul", { className: "wishes" }, wishes.map(item)) : h("p", { className: "empty" }, "還沒有願望，當第一個許願的人吧。"),
    form,
  ];
}

export async function inboxPage() {
  const { notifications } = await api("GET", "/notifications");
  if (notifications.some((item) => !item.isRead)) {
    await api("POST", "/notifications/read", { upTo: notifications[0].id });
    await refreshSession();
  }
  return [
    h("h1", {}, "通知"),
    notifications.length
      ? h("ul", { className: "inbox" }, notifications.map((item) => h("li", { className: item.isRead ? "" : "unread" }, h("a", { href: item.link }, item.body), h("small", {}, dateTime(item.at)))))
      : h("p", { className: "empty" }, "目前沒有通知。"),
  ];
}

export async function profilePage(id) {
  const user = await api("GET", `/users/${id}`);
  const stat = (label, value) => h("div", {}, h("dt", {}, label), h("dd", {}, value));
  return [
    h("h1", {}, user.name),
    user.suspended && h("p", { className: "alert" }, "這個帳號已被停權。"),
    h("p", {}, `${day(user.since)} 加入`),
    h("dl", { className: "stats" }, stat("完成開團", user.hosted), stat("取消開團", user.cancelled), stat("完成跟團", user.joinedDone), stat("平均評價", user.stars ? `${user.stars} 顆星` : "還沒有")),
    h("h2", {}, `收到的評價（${user.reviewCount}）`),
    user.reviews.length
      ? h("ul", { className: "comments" }, user.reviews.map((item) => h("li", {}, h("p", {}, `${item.fromName}：${item.stars} 顆星`, h("small", {}, `${item.asHost ? "當主揪" : "當團員"}，「${item.title}」`)), item.body && h("p", {}, item.body))))
      : h("p", {}, "還沒有人留下評價。"),
  ];
}

export async function adminPage() {
  const { reports } = await api("GET", "/admin/reports");
  const resolve = (id, result, message) => async () => {
    await api("POST", `/admin/reports/${id}`, { result });
    toast(message);
    await render();
  };
  return [
    h("h1", {}, "待處理的檢舉"),
    reports.length ? h("ul", { className: "wishes" }, reports.map((item) => h("li", { className: "sheet" },
      h("h2", {}, h("a", { href: `/g/${item.groupId}` }, item.title)),
      h("p", { className: "pre" }, item.reason),
      h("p", {}, h("small", {}, `${item.reporter} 在 ${dateTime(item.at)} 檢舉，主揪是 ${item.hostName}`)),
      h("div", { className: "row" },
        button("下架這個團", resolve(item.id, "hidden", "已下架"), "danger"),
        button("沒有問題", resolve(item.id, "dismissed", "已結案")),
        button(item.suspended ? "解除停權" : "停權主揪", async () => {
          if (!item.suspended && !(await ask({ title: `停權 ${item.hostName}？`, note: "他會立刻被登出，進行中的團也會從清單消失。", submit: "停權", danger: true }))) return;
          await api("POST", `/admin/users/${item.hostId}`, { suspended: !item.suspended });
          toast(item.suspended ? "已解除停權" : "已停權");
          await render();
        }, "quiet"))))) : h("p", { className: "empty" }, "目前沒有待處理的檢舉。"),
  ]; // prettier-ignore
}

export const rulesPage = () =>
  h("article", { className: "sheet narrow" },
    h("h1", {}, "平台規則"),
    h("h2", {}, "錢怎麼走"), h("p", {}, "平台不代收款項，只記錄「團員說付了」和「主揪說收到了」。付款前請先看主揪的完成次數和評價。"),
    h("h2", {}, "運費怎麼算"), h("p", {}, "合計達到免運門檻就不收運費；沒達到時，依開團時選的方式分攤。除不盡的 1 元會分給小數比較大的人，加起來一定等於實際運費。"),
    h("h2", {}, "什麼時候可以反悔"), h("p", {}, "截止前可以自由修改或退出。截止後請留言和主揪討論。"),
    h("h2", {}, "不能開的團"), h("p", {}, "菸、酒、藥品、生鮮、二手轉賣和任何違法商品。看到可疑的團請按檢舉。"),
    h("h2", {}, "你的資料"), h("p", {}, "平台只需要帳號、暱稱和密碼，不收真名、電話或信箱。取貨地點和付款方式只有團員看得到，買了什麼只有你和主揪看得到。")); // prettier-ignore
