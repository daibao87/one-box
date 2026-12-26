// 透過 API 建立示範資料。商店與人物都是虛構的。
// 先開一個終端機執行 npm run dev，再執行 npm run seed。只能用在本機。
const BASE = process.env.BASE ?? "http://localhost:8787";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("示範帳號的密碼是公開的，只能建立在本機");

const PASSWORD = "demo-1234";
const HOUR = 3_600_000;

async function call(user, method, path, body) {
  const response = await fetch(`${BASE}/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(user && { Cookie: user.cookie }) },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}：${data.error}`);
  return { ...data, cookie: response.headers.get("Set-Cookie")?.split(";")[0] };
}

await fetch(BASE).catch(() => {
  console.error(`連不上 ${BASE}，請先在另一個終端機執行 npm run dev`);
  process.exit(1);
});

const people = {};
for (const [username, name] of [["demo_hai", "阿海"], ["demo_ai", "小艾"], ["demo_ben", "阿本"], ["demo_mei", "美玲"], ["demo_yu", "小魚"]]) {
  people[name] = await call(null, "POST", "/register", { username, name, password: PASSWORD }).catch((error) => {
    throw new Error(`${error.message}。如果已經建立過示範資料，請刪除 .wrangler 資料夾再重來。`);
  });
}

async function group(host, info, orders) {
  const { id } = await call(people[host], "POST", "/groups", {
    storeUrl: "", description: "", split: "amount", maxMembers: 8, pickupPlace: "超市門口的長椅旁", payInfo: "取貨前當面付現", ...info, deadline: Date.now() + info.hours * HOUR,
  }); // prettier-ignore
  for (const [name, ...items] of orders) {
    await call(people[name], "PUT", `/groups/${id}/order`, { note: "", items: items.map(([item, price, qty = 1]) => ({ name: item, price, qty })) });
  }
  return id;
}
const steps = async (host, id, list) => {
  for (const [action, body] of list) await call(people[host], "POST", `/groups/${id}/steps/${action}`, body);
};
const collect = async (host, id) => {
  for (const order of (await call(people[host], "GET", `/groups/${id}`)).orders.filter((item) => !item.mine)) await call(people[host], "POST", `/groups/${id}/orders/${order.id}/payment`, { received: true });
};

// 已經完成的團
const done = await group("阿海", { title: "開學文具補貨", store: "紙上談筆", category: "書籍文具", area: "金寧鄉", shipFee: 180, freeOver: 900, hours: 24 },
  [["阿海", ["A5 筆記本", 85, 3]], ["小艾", ["中性筆 0.5 藍", 25, 8]], ["阿本", ["活頁紙", 60, 4], ["螢光筆", 35, 2]], ["美玲", ["資料夾", 45, 4]]]); // prettier-ignore
await steps("阿海", done, [["close"], ["bill", { actualFee: 0 }]]);
await collect("阿海", done);
await steps("阿海", done, [["ordered", { eta: "" }], ["arrived"]]);
for (const name of ["小艾", "阿本", "美玲"]) {
  const code = (await call(people[name], "GET", `/groups/${done}`)).orders.find((order) => order.mine);
  await call(people["阿海"], "POST", `/groups/${done}/orders/${code.id}/pickup`, { code: code.pickupCode });
}
await call(people["小艾"], "POST", `/groups/${done}/reviews`, { to: people["阿海"].id, stars: 5, body: "對單很快，金額清楚" });
await call(people["阿本"], "POST", `/groups/${done}/reviews`, { to: people["阿海"].id, stars: 4, body: "取貨時間可以多一點" });

// 進行中的團
const cat = await group("阿海", { title: "貓砂和罐頭一起買", store: "毛球選物", category: "寵物", area: "金寧鄉", shipFee: 200, freeOver: 1500, hours: 30, description: "每週三、五晚上可以取貨。\n貓砂很重，建議騎機車來載。" },
  [["阿海", ["豆腐貓砂 6L", 180, 2]], ["小艾", ["豆腐貓砂 6L", 180, 2], ["鮪魚罐頭", 42, 5]], ["阿本", ["貓抓板", 260]]]); // prettier-ignore
await call(people["美玲"], "POST", `/groups/${cat}/comments`, { body: "請問星期五幾點可以拿？" });
await call(people["阿海"], "POST", `/groups/${cat}/comments`, { body: "晚上七點到九點都可以。" });
await group("美玲", { title: "冬天發熱衣", store: "暖暖衣舖", category: "衣物", area: "金城鎮", shipFee: 150, freeOver: 2000, hours: 70 }, [["美玲", ["發熱衣 M 黑", 390, 2]], ["小魚", ["發熱衣 S 白", 390], ["毛襪", 99, 3]]]);
await group("小魚", { title: "手沖咖啡豆", store: "晨霧咖啡", category: "食品", area: "金湖鎮", shipFee: 160, freeOver: 1200, hours: 9 }, [["小魚", ["淺焙 半磅", 420]], ["美玲", ["中焙 半磅", 400]], ["阿本", ["濾掛 10 入", 390]]]);
await group("阿本", { title: "充電線與轉接頭", store: "插頭研究室", category: "3C 配件", area: "金湖鎮", shipFee: 120, freeOver: null, split: "equal", hours: 50 }, [["阿本", ["USB-C 線 1m", 199]], ["小艾", ["HDMI 轉接頭", 350]]]);

// 收款中的團：登入阿海可以練習確認收款
const paying = await group("阿海", { title: "宿舍收納箱", store: "整理日常", category: "日用品", area: "金寧鄉", shipFee: 250, freeOver: 3000, hours: 24 }, [["阿海", ["抽屜收納箱", 320, 2]], ["小艾", ["衣架 20 入", 199]], ["小魚", ["床下收納箱", 450]]]);
await steps("阿海", paying, [["close"], ["bill", { actualFee: 250 }]]);
await call(people["小艾"], "POST", `/groups/${paying}/paid`);

for (const [name, title, store, area, fans] of [["小魚", "除濕盒", "日日生活", "金寧鄉", ["小艾", "阿本", "美玲"]], ["小艾", "教科書書套", "紙上談筆", "金寧鄉", ["阿本"]]]) {
  const { id } = await call(people[name], "POST", "/wishes", { title, store, area, note: "" });
  for (const fan of fans) await call(people[fan], "POST", `/wishes/${id}/vote`, { want: true });
}
console.log(`示範資料建立完成：${BASE}\n帳號 demo_hai（主揪）、demo_ai（團員），密碼都是 ${PASSWORD}`);
