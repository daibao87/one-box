// 逛團、團的內容、開團與修改。
import { go, render, session } from "./app.js";
import { MAX_ITEMS } from "./rules.js";
import { api, ApiError, ask, boxChart, busy, button, dateTime, field, h, localInput, money, select, settle, shipText, STATUS, timeLeft, toast } from "./ui.js";

// ---------- 逛團 ----------

export function card(group) {
  return h("li", { className: "card" },
    h("a", { href: `/g/${group.id}` }, h("h3", {}, group.title)),
    h("p", { className: "from" }, `${group.store}，${group.area}取貨`),
    boxChart(group),
    h("p", { className: "ship" }, shipText(group)),
    h("dl", {},
      h("div", {}, h("dt", {}, group.status === "open" ? "截止" : "進度"), h("dd", {}, group.status === "open" ? timeLeft(group.deadline) : STATUS[group.status])),
      h("div", {}, h("dt", {}, "人數"), h("dd", {}, `${group.amounts.length} / ${group.maxMembers}`)),
      h("div", {}, h("dt", {}, "已省運費"), h("dd", {}, money(group.saved))))); // prettier-ignore
}

export async function home() {
  const query = new URLSearchParams(location.search);
  const [stats, first] = await Promise.all([api("GET", "/stats"), api("GET", `/groups?${query}`)]);
  const list = h("ul", { className: "cards" }, first.groups.map(card));
  let page = 0;
  const more = button("看更多團", async () => {
    page += 1;
    query.set("page", page);
    const next = await api("GET", `/groups?${query}`);
    list.append(...next.groups.map(card));
    more.hidden = !next.more;
  });
  more.hidden = !first.more;

  const search = (event) => {
    event.preventDefault();
    const values = [...new FormData(event.currentTarget.closest("form"))].filter(([, value]) => value);
    go(`/?${new URLSearchParams(values)}`);
  };
  const filter = (name, label, options) => {
    const input = select(name, options, query.get(name) ?? "");
    input.ariaLabel = label;
    input.addEventListener("change", search);
    return input;
  };
  const filtered = ["q", "category", "area"].some((key) => query.get(key));

  return [
    h("section", { className: "hero" },
      h("h1", {}, h("span", {}, "離島運費，"), h("span", {}, "併成一箱大家分")),
      h("p", {}, "找到想買同一家店的人，湊到免運門檻。運費怎麼分、誰付了款、貨到了沒，平台幫你記好。"),
      stats.done > 0 && h("p", { className: "proof" }, `已完成 ${stats.done} 團，一共省下 ${money(stats.saved)}運費`)),
    h("form", { className: "filters", role: "search", onsubmit: search },
      h("input", { type: "search", name: "q", value: query.get("q") ?? "", placeholder: "找商店或團名", ariaLabel: "找商店或團名", maxLength: 40 }),
      filter("category", "分類", [["", "所有分類"], ...session.options.categories]),
      filter("area", "取貨鄉鎮", [["", "所有鄉鎮"], ...session.options.areas]),
      filter("sort", "排序", [["", "快截止的先看"], ["near", "快免運的先看"], ["new", "最新的先看"]]),
      h("button", { type: "submit" }, "搜尋")),
    first.groups.length
      ? list
      : h("div", { className: "empty" }, h("p", {}, filtered ? "沒有符合條件的團。" : "目前沒有進行中的團。"),
          h("div", { className: "row" }, filtered && h("a", { className: "button", href: "/" }, "清除條件"), h("a", { className: "button", href: "/wishes" }, "去許願池許願"))),
    h("div", { className: "row" }, more),
  ]; // prettier-ignore
}

// ---------- 團的內容 ----------

const PAYMENT = { unpaid: "還沒付款", claimed: "已回報付款", confirmed: "已收款", refunded: "已退款" };
const PATH = ["open", "checking", "paying", "ordered", "arrived", "done"];

export async function groupPage(id) {
  const group = await api("GET", `/groups/${id}`);
  const post = (path, body, message) => async () => {
    await api("POST", `/groups/${id}${path}`, body);
    if (message) toast(message);
    await render();
  };
  const names = group.orders.map((order) => order.name ?? "團員");
  const amounts = group.orders.map((order) => order.subtotal);
  const chart = { ...group, amounts, names, mine: group.orders.findIndex((order) => order.mine) };

  return [
    h("div", { className: "title" },
      h("h1", {}, group.title),
      h("p", {}, `${group.category}，在${group.area}取貨。商店：`, group.storeUrl ? h("a", { href: group.storeUrl, target: "_blank", rel: "noopener nofollow ugc" }, group.store) : group.store),
      group.hidden && h("p", { className: "alert" }, "這個團已被管理員下架，外人看不到。")),
    h("section", { className: "bigbox" },
      boxChart(chart),
      h("div", { className: "figures" },
        h("p", { className: "ship" }, shipText(chart)),
        h("p", {}, `${group.status === "open" ? "目前" : "商品"}合計 ${money(group.total)}，運費 ${money(group.fee)}。${group.saved && group.status !== "cancelled" ? `比各買各的省下 ${money(group.saved)}。` : ""}`))),
    group.status !== "cancelled"
      ? h("ol", { className: "path", ariaLabel: "進度" }, PATH.map((key, i) => h("li", { className: i < PATH.indexOf(group.status) ? "past" : "", ariaCurrent: key === group.status ? "step" : null }, STATUS[key])))
      : h("p", { className: "alert" }, `這個團已取消：${group.cancelReason}`),
    h("div", { className: "columns" },
      h("div", {}, group.isHost ? hostPanel(group, id, post) : null, memberPanel(group, id, post), comments(group, post)),
      h("aside", {}, facts(group), reviewPanel(group, post), !group.isHost && session.user && !group.reported && report(id))),
  ]; // prettier-ignore
}

function facts(group) {
  const { host } = group;
  return h("section", { className: "sheet" },
    h("h2", {}, "團的資訊"),
    h("dl", { className: "facts" },
      h("dt", {}, "主揪"), h("dd", {}, h("a", { href: `/u/${host.id}` }, host.name), h("small", {}, `完成 ${host.hosted} 團，取消 ${host.cancelled} 團${host.stars ? `，評價 ${host.stars} 顆星` : "，還沒有評價"}`)),
      h("dt", {}, "截止"), h("dd", {}, dateTime(group.deadline), group.status === "open" && h("small", {}, timeLeft(group.deadline))),
      h("dt", {}, "人數"), h("dd", {}, `${group.orders.length} / ${group.maxMembers}`),
      h("dt", {}, "商店運費"), h("dd", {}, money(group.shipFee), h("small", {}, group.freeOver ? `滿 ${money(group.freeOver)}免運` : "沒有免運門檻")),
      h("dt", {}, "怎麼分"), h("dd", {}, group.split === "amount" ? "依購買金額比例" : "每人平均"),
      group.eta && [h("dt", {}, "預計到貨"), h("dd", {}, group.eta)],
      h("dt", {}, "取貨地點"), h("dd", {}, group.pickupPlace ?? h("small", {}, "跟團後才會顯示")),
      h("dt", {}, "付款方式"), h("dd", { className: "pre" }, group.payInfo ?? h("small", {}, "跟團後才會顯示"))),
    group.description && h("p", { className: "pre" }, group.description),
    group.isHost && group.status === "open" && h("a", { className: "button", href: `/g/${group.id}/edit` }, "修改內容")); // prettier-ignore
}

function memberPanel(group, id, post) {
  const mine = group.orders.find((order) => order.mine);
  if (group.status === "open") {
    if (!session.user) {
      return h("section", { className: "sheet" }, h("h2", {}, "我要跟團"), h("p", {}, "登入後就能填想買的東西，並即時看到要分多少運費。"), h("a", { className: "button primary", href: `/login?next=/g/${id}` }, "登入跟團"));
    }
    if (!mine && group.orders.length >= group.maxMembers) return h("section", { className: "sheet" }, h("h2", {}, "已經額滿"), h("p", {}, "可以留言請主揪留意有沒有人退出，或去許願池許願。"));
    return orderForm(group, id, mine);
  }
  if (!mine) return group.isHost ? null : h("section", { className: "sheet" }, h("h2", {}, "已經截止"), h("p", {}, "這個團不再收單。"), h("a", { className: "button", href: "/" }, "看其他團"));

  const nothing = mine.due === 0 && mine.items.every((item) => item.missing);
  const owes = !group.isHost && !nothing;
  return h("section", { className: "sheet" },
    h("h2", {}, "我的訂單"),
    itemTable(mine),
    nothing
      ? h("p", {}, "你的商品這次都不會買，不用付款。")
      : h("p", { className: "due" }, group.isHost ? "你的部分是 " : group.status === "checking" ? "估計要付 " : "要付 ", h("strong", {}, money(mine.due)), `，其中運費 ${money(mine.share)}`),
    group.status === "checking" && owes && h("p", {}, "主揪正在對單，金額確定後會通知你，現在還不用付款。"),
    owes && ["paying", "ordered", "arrived"].includes(group.status) && [
      h("p", {}, `付款狀態：${PAYMENT[mine.payment]}`),
      mine.payment === "unpaid" && button("我付款了", post("/paid", {}, "已通知主揪確認收款"), "primary"),
    ],
    owes && group.status === "arrived" && (mine.picked
      ? h("p", {}, "你已經取貨了。")
      : h("p", { className: "code" }, "取貨碼", h("strong", {}, mine.pickupCode), h("small", {}, "拿到貨的時候再給主揪看"))),
    owes && group.status === "cancelled" && ["claimed", "confirmed"].includes(mine.payment) && [
      h("p", {}, "你付過款，請向主揪拿回退款。"),
      button("我收到退款了", post("/refunded", {}, "已記錄退款"), "primary"),
    ]); // prettier-ignore
}

const itemTable = (order, extra) =>
  h("ul", { className: "items" }, order.items.map((item) =>
    h("li", { className: item.missing ? "missing" : "" },
      h("span", {}, item.url ? h("a", { href: item.url, target: "_blank", rel: "noopener nofollow ugc" }, item.name) : item.name, item.missing && "（缺貨）"),
      h("span", {}, `${item.price.toLocaleString("zh-TW")} × ${item.qty}`), extra?.(item))),
    order.note && h("li", { className: "note" }, `備註：${order.note}`)); // prettier-ignore

function orderForm(group, id, mine) {
  const rows = h("div", { className: "rows" });
  const estimate = h("p", { className: "due", ariaLive: "polite" });
  const others = group.orders.filter((order) => !order.mine).map((order, i) => ({ id: i, items: [{ price: order.subtotal, qty: 1 }] }));

  const read = () => [...rows.children].map((row) => {
    const value = (name) => row.querySelector(`[name=${name}]`).value;
    return { name: value("name"), url: value("url"), price: Number(value("price")), qty: Number(value("qty")) };
  }); // prettier-ignore
  const update = () => {
    const items = read().filter((item) => item.price > 0 && item.qty > 0);
    const bill = settle({ ...group, actualFee: null }, [...others, { id: "me", items }]);
    const me = bill.lines.at(-1);
    estimate.replaceChildren(
      me.subtotal ? h("span", {}, "估計要付 ", h("strong", {}, money(me.due)), `，其中運費 ${money(me.share)}。自己買的話運費是 ${money(me.alone)}。`) : "填入單價和數量，就會算出你要分多少運費。",
    );
  };
  const add = (item = {}) => {
    const row = h("fieldset", {},
      h("legend", {}, "商品"),
      field("名稱與規格", h("input", { name: "name", value: item.name ?? "", required: true, maxLength: 80 })),
      field("單價", h("input", { name: "price", type: "number", inputMode: "numeric", min: 1, max: 100000, step: 1, value: item.price ?? "", required: true })),
      field("數量", h("input", { name: "qty", type: "number", inputMode: "numeric", min: 1, max: 99, step: 1, value: item.qty ?? 1, required: true })),
      field("商品網址（可不填）", h("input", { name: "url", type: "url", value: item.url ?? "", maxLength: 500 })),
      h("button", { type: "button", className: "remove", onclick: () => (rows.children.length > 1 ? row.remove() : toast("至少要有一項商品", true), update()) }, "移除這項")); // prettier-ignore
    rows.append(row);
  };
  (mine?.items.length ? mine.items : [{}]).forEach(add);
  const note = h("input", { name: "note", value: mine?.note ?? "", maxLength: 100 });
  update();

  return h("form", {
    className: "sheet order",
    oninput: update,
    onsubmit: busy(async () => {
      await api("PUT", `/groups/${id}/order`, { items: read(), note: note.value });
      toast(mine ? "訂單已更新" : "跟團成功");
      await render();
    }),
  },
    h("h2", {}, mine ? "修改我的訂單" : group.isHost ? "我也要買" : "我要跟團"),
    rows,
    h("button", { type: "button", onclick: () => (rows.children.length < MAX_ITEMS ? add() : toast(`最多 ${MAX_ITEMS} 項`, true)) }, "再加一項"),
    field("給主揪的備註（可不填）", note),
    estimate,
    h("div", { className: "row" },
      h("button", { type: "submit", className: "primary" }, mine ? "儲存訂單" : "送出訂單"),
      mine && button("退出這個團", async () => {
        if (!(await ask({ title: "退出這個團？", note: "你的商品會從箱子裡拿掉，截止前都可以再加入。", submit: "退出", danger: true }))) return;
        await api("DELETE", `/groups/${id}/order`);
        toast("已退出");
        await render();
      }))); // prettier-ignore
}

// ---------- 主揪的操作 ----------

function hostPanel(group, id, post) {
  const { status } = group;
  const cancel = button("取消這個團", async () => {
    const paid = group.orders.some((order) => !order.mine && order.due > 0 && ["claimed", "confirmed"].includes(order.payment));
    const answer = await ask({ title: "取消這個團？", note: paid ? "已經有人付款，取消後你必須自己退款給他們。" : "取消後不能恢復，團員都會收到通知。", fields: [field("原因（團員會看到）", h("input", { name: "reason", required: true, maxLength: 100 }))], submit: "取消這個團", danger: true });
    if (answer) await post("/steps/cancel", answer, "已取消")();
  }, "quiet"); // prettier-ignore

  const next = {
    open: () => [h("p", {}, "把這一頁的網址傳給朋友，湊滿就能提早截止。"), button("提早截止，開始對單", async () => {
      if (!group.orders.length) throw new ApiError("還沒有人跟團");
      if (await ask({ title: "現在截止？", note: "截止後團員不能再改訂單。", submit: "截止" })) await post("/steps/close")();
    }, "primary")],
    checking: () => [
      h("p", {}, "到商店把東西放進購物車。沒貨的先標缺貨，再填結帳頁顯示的運費，平台會算出每個人要付多少。"),
      button("對單完成，通知付款", async () => {
        const answer = await ask({
          title: "填入實際運費", note: `目前合計 ${money(group.total)}，依商店規則估計運費 ${money(group.fee)}。`,
          fields: [field("結帳頁顯示的運費", h("input", { name: "fee", type: "number", min: 0, max: 10000, step: 1, value: group.fee, required: true }))], submit: "通知付款",
        });
        if (answer) await post("/steps/bill", { actualFee: Number(answer.fee) }, "已通知團員付款")();
      }, "primary"),
    ],
    paying: () => {
      const waiting = group.orders.filter((order) => order.payment !== "confirmed").length;
      const short = group.fee - group.orders.reduce((sum, order) => sum + order.share, 0);
      return [
        h("p", {}, waiting ? `還有 ${waiting} 人沒有完成付款，建議收齊再下單。` : "款項都收齊了，可以去商店下單。"),
        short > 0 && h("p", { className: "alert" }, `移出團員後，有 ${money(short)}運費沒有人分攤，要由你負擔。`),
        button("我已經下單", async () => {
          const answer = await ask({ title: "確認已經下單", note: waiting ? `還有 ${waiting} 人沒有完成付款，你要先幫他們墊。` : "", fields: [field("預計到貨日（可不填）", h("input", { name: "eta", type: "date" }))], submit: "已下單" });
          if (answer) await post("/steps/ordered", answer, "已通知團員")();
        }, "primary"),
        group.orders.every((order) => order.mine || order.due === 0 || order.payment === "unpaid") && button("重新對單", post("/steps/recheck", {}, "已回到對單")),
      ];
    },
    ordered: () => [h("p", {}, "貨到了就按下面的按鈕，團員會收到通知。"), button("貨到了，通知取貨", post("/steps/arrived", {}, "已通知團員取貨"), "primary")],
    arrived: () => [h("p", {}, "交貨時請團員出示取貨碼。全部取完會自動結束。"), button("直接結束這個團", async () => {
      if (await ask({ title: "還有人沒取貨，要結束嗎？", note: "結束後不能再核對取貨碼。", submit: "結束" })) await post("/steps/finish")();
    })],
  }[status]; // prettier-ignore

  return h("section", { className: "sheet host" },
    h("h2", {}, "主揪工作台"),
    next?.(),
    ["checking", "paying"].includes(status) && shoppingList(group),
    h("h3", {}, "團員"),
    group.orders.length ? h("ul", { className: "members" }, group.orders.map((order) => memberRow(order, group, id, post))) : h("p", {}, "還沒有人跟團。你也可以在下面先填自己要買的。"),
    ["open", "checking", "paying", "ordered"].includes(status) && cancel); // prettier-ignore
}

function memberRow(order, group, id, post) {
  const path = `/orders/${order.id}`;
  const collecting = ["paying", "ordered", "arrived"].includes(group.status) && !order.mine && order.due > 0;
  const mark = (item) => group.status === "checking" && button(item.missing ? "恢復" : "標缺貨", post(`/items/${item.id}/missing`, { missing: !item.missing }), "small");
  return h("li", {},
    h("div", { className: "row between" }, h("a", { href: `/u/${order.userId}` }, order.name),
      h("span", {}, group.status === "open" ? `商品 ${money(order.subtotal)}` : `應付 ${money(order.due)}（運費 ${order.share}）`)),
    itemTable(order, mark),
    (collecting || (group.status === "cancelled" && order.due > 0 && !order.mine)) && h("p", { className: `pay ${order.payment}` }, PAYMENT[order.payment], order.picked && "，已取貨"),
    collecting && h("div", { className: "row" },
      order.payment !== "confirmed" && button("確認收到款項", post(`${path}/payment`, { received: true }, "已確認收款"), "small"),
      order.payment === "claimed" && button("沒有收到", post(`${path}/payment`, { received: false }, "已請他再確認"), "small"),
      order.payment === "unpaid" && group.status === "paying" && button("移出", async () => {
        if (await ask({ title: `移出 ${order.name}？`, note: "其他人的金額不變，少收的運費由你負擔。", submit: "移出", danger: true })) await post(`${path}/drop`, {}, "已移出")();
      }, "small quiet"),
      group.status === "arrived" && order.payment === "confirmed" && !order.picked && button("核對取貨碼", async () => {
        const answer = await ask({ title: `${order.name} 的取貨碼`, fields: [field("4 位數字", h("input", { name: "code", inputMode: "numeric", pattern: "\\d{4}", maxLength: 4, required: true, autocomplete: "off" }))], submit: "核對" });
        if (answer) await post(`${path}/pickup`, answer, "已取貨")();
      }, "small primary"))); // prettier-ignore
}

/** 把同樣的商品合併，主揪照著放進購物車就好 */
function shoppingList(group) {
  const merged = new Map();
  for (const item of group.orders.flatMap((order) => order.items).filter((item) => !item.missing)) {
    const key = JSON.stringify([item.name, item.url, item.price]);
    merged.set(key, { ...item, qty: item.qty + (merged.get(key)?.qty ?? 0) });
  }
  const lines = [...merged.values()].map((item) => `${item.name}　${item.price} 元 × ${item.qty}${item.url ? `　${item.url}` : ""}`);
  return h("details", {}, h("summary", {}, `下單清單（${merged.size} 種）`), h("pre", {}, lines.join("\n")),
    button("複製清單", async () => {
      await navigator.clipboard.writeText(lines.join("\n")).catch(() => {
        throw new ApiError("瀏覽器不允許複製，請自己選取文字");
      });
      toast("已複製");
    }, "small")); // prettier-ignore
}

// ---------- 留言、評價、檢舉 ----------

function comments(group, post) {
  const input = h("textarea", { name: "body", rows: 2, maxLength: 300, required: true });
  return h("section", { className: "sheet" },
    h("h2", {}, "留言"),
    group.comments.length ? h("ul", { className: "comments" }, group.comments.map((item) =>
      h("li", {}, h("p", {}, h("a", { href: `/u/${item.userId}` }, item.name), item.userId === group.host.id && "（主揪）", h("small", {}, dateTime(item.at))), h("p", { className: "pre" }, item.body)))) : h("p", {}, "還沒有留言。"),
    session.user ? h("form", { onsubmit: busy(() => post("/comments", { body: input.value })()) }, field("問主揪或團員", input, "每個人都看得到，請不要留電話或帳號。"), h("button", { type: "submit" }, "留言")) : null); // prettier-ignore
}

function reviewPanel(group, post) {
  const mine = group.orders.find((order) => order.mine);
  const people = group.isHost
    ? group.status === "done" ? group.orders.filter((order) => !order.mine && order.due > 0).map((order) => ({ id: order.userId, name: order.name })) : []
    : mine && mine.due > 0 && (group.status === "done" || mine.picked) ? [group.host] : [];
  const left = people.filter((person) => !group.reviewed.includes(person.id));
  if (!left.length) return null;
  return h("section", { className: "sheet" }, h("h2", {}, "留下評價"), left.map((person) => {
    const stars = select("stars", [["5", "5 顆星，很好"], ["4", "4 顆星"], ["3", "3 顆星，普通"], ["2", "2 顆星"], ["1", "1 顆星，很差"]]);
    const body = h("input", { name: "body", maxLength: 100 });
    return h("form", { onsubmit: busy(() => post("/reviews", { to: person.id, stars: Number(stars.value), body: body.value }, "謝謝你的評價")()) },
      field(`給 ${person.name} 的星數`, stars), field("評語（可不填）", body), h("button", { type: "submit" }, "送出評價"));
  })); // prettier-ignore
}

const report = (id) =>
  button("檢舉這個團", async () => {
    const answer = await ask({ title: "檢舉這個團", fields: [field("哪裡有問題", h("textarea", { name: "reason", rows: 3, required: true, maxLength: 200 }))], submit: "送出檢舉" });
    if (!answer) return;
    await api("POST", `/groups/${id}/reports`, answer);
    toast("已送給管理員處理");
    await render();
  }, "quiet"); // prettier-ignore

// ---------- 開團與修改 ----------

export async function createGroup() {
  const { categories, areas } = session.options;
  const query = new URLSearchParams(location.search);
  const start = new Date();
  start.setDate(start.getDate() + 3);
  start.setHours(20, 0, 0, 0);
  const input = (name, props) => h("input", { name, required: true, ...props });
  const free = input("freeOver", { type: "number", min: 1, max: 1000000, step: 1, required: false });

  return h("form", {
    className: "sheet narrow",
    onsubmit: busy(async (form) => {
      const data = Object.fromEntries(new FormData(form));
      const { id } = await api("POST", "/groups", {
        ...data,
        shipFee: Number(data.shipFee),
        freeOver: data.freeOver ? Number(data.freeOver) : null,
        maxMembers: Number(data.maxMembers),
        deadline: new Date(data.deadline).getTime(),
        wishId: query.has("wish") ? Number(query.get("wish")) : undefined,
      });
      toast("開團成功，接著填你自己要買的東西");
      await go(`/g/${id}`);
      scrollTo(0, 0);
    }),
  },
    h("h1", {}, "我要開團"),
    h("p", {}, "你會負責下單、收款和發貨。平台不開放菸、酒、藥品和生鮮。"),
    field("標題", input("title", { maxLength: 40, value: query.get("title") ?? "", placeholder: "例如：毛球選物貓砂團" })),
    h("div", { className: "pair" },
      field("商店名稱", input("store", { maxLength: 30, value: query.get("store") ?? "" })),
      field("商店網址（可不填）", input("storeUrl", { type: "url", required: false, maxLength: 500, value: query.get("storeUrl") ?? "" }))),
    h("div", { className: "pair" }, field("分類", select("category", categories)), field("取貨鄉鎮", select("area", areas, query.get("area")))),
    h("div", { className: "pair" },
      field("寄到這裡的運費", input("shipFee", { type: "number", min: 0, max: 10000, step: 1 }), "只買一件時，商店要收多少運費"),
      field("滿多少元免運（可不填）", free, "商店沒有免運就留空")),
    h("div", { className: "pair" },
      field("運費怎麼分", select("split", [["amount", "依購買金額比例"], ["equal", "每人平均"]])),
      field("人數上限", input("maxMembers", { type: "number", min: 2, max: 50, step: 1, value: 10 }))),
    field("截止時間", input("deadline", { type: "datetime-local", value: localInput(start.getTime()) })),
    field("取貨地點", input("pickupPlace", { maxLength: 100 }), "只有團員看得到。請約在公共場所，不要寫住家門牌。"),
    field("付款方式", h("textarea", { name: "payInfo", rows: 2, required: true, maxLength: 200 }), "只有團員看得到，例如：取貨前當面付現。"),
    field("說明（可不填）", h("textarea", { name: "description", rows: 4, maxLength: 1000 })),
    h("button", { type: "submit", className: "primary" }, "開團")); // prettier-ignore
}

export async function editGroup(id) {
  const group = await api("GET", `/groups/${id}`);
  if (!group.isHost || group.status !== "open") return h("p", { className: "empty" }, "這個團現在不能修改。", h("a", { href: `/g/${id}` }, "回到這個團"));
  return h("form", {
    className: "sheet narrow",
    onsubmit: busy(async (form) => {
      const data = Object.fromEntries(new FormData(form));
      await api("PATCH", `/groups/${id}`, { ...data, deadline: new Date(data.deadline).getTime() });
      toast("已更新，團員會收到通知");
      await go(`/g/${id}`);
    }),
  },
    h("h1", {}, "修改內容"),
    h("p", {}, "商店、運費和分攤方式開團後不能改，避免團員看到的條件前後不同。"),
    field("截止時間", h("input", { name: "deadline", type: "datetime-local", required: true, value: localInput(group.deadline) })),
    field("取貨地點", h("input", { name: "pickupPlace", required: true, maxLength: 100, value: group.pickupPlace })),
    field("付款方式", h("textarea", { name: "payInfo", rows: 2, required: true, maxLength: 200, value: group.payInfo })),
    field("說明（可不填）", h("textarea", { name: "description", rows: 4, maxLength: 1000, value: group.description })),
    h("div", { className: "row" }, h("button", { type: "submit", className: "primary" }, "儲存"), h("a", { className: "button", href: `/g/${id}` }, "不改了"))); // prettier-ignore
}
