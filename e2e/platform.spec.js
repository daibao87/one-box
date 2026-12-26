// e2e 測試：用無頭瀏覽器扮演主揪與團員，從畫面操作整個平台。
import { expect, test } from "@playwright/test";

const PASSWORD = "box-box-box";
let count = 0;

/** 每個人用獨立的瀏覽器環境，cookie 不會互相影響 */
async function person(browser, info, name) {
  const context = await browser.newContext({ ...info.project.use, baseURL: process.env.ONE_BOX_URL });
  const page = await context.newPage();
  page.problems = [];
  page.on("pageerror", (error) => page.problems.push(String(error)));
  count += 1;
  await page.goto("/register");
  await page.getByLabel("暱稱").fill(name);
  await page.getByLabel("帳號").fill(`e${info.workerIndex}_${Date.now() % 1e8}_${count}`);
  await page.getByLabel("密碼").fill(PASSWORD);
  await page.getByRole("button", { name: "註冊" }).click();
  await expect(page.getByRole("button", { name: "登出" })).toBeVisible();
  return page;
}

async function openGroup(page, { title, fee = "200", free = "1000" }) {
  await page.getByRole("link", { name: "我要開團" }).click();
  await page.getByLabel("標題").fill(title);
  await page.getByLabel("商店名稱").fill("毛球選物");
  await page.getByLabel("寄到這裡的運費").fill(fee);
  await page.getByLabel("滿多少元免運（可不填）").fill(free);
  await page.getByLabel("取貨地點").fill("圖書館門口");
  await page.getByLabel("付款方式").fill("當面付現");
  await page.getByRole("button", { name: "開團", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  return new URL(page.url()).pathname;
}

async function order(page, path, items) {
  await page.goto(path);
  for (const [i, [name, price, qty = 1]] of items.entries()) {
    if (i) await page.getByRole("button", { name: "再加一項" }).click();
    const row = page.getByRole("group", { name: "商品" }).nth(i);
    await row.getByLabel("名稱與規格").fill(name);
    await row.getByLabel("單價").fill(String(price));
    await row.getByLabel("數量").fill(String(qty));
  }
}

const toast = (page, message) => expect(page.getByRole("status")).toHaveText(message);

test("開團、跟團、對單、付款、取貨到評價", async ({ browser }, info) => {
  test.setTimeout(90_000);
  const [host, amy, ben] = [await person(browser, info, "阿海"), await person(browser, info, "小艾"), await person(browser, info, "阿本")];
  const title = `貓砂團 ${info.project.name}`;
  const path = await openGroup(host, { title });

  await order(amy, path, [["貓砂", 300, 2], ["罐頭", 50, 2]]);
  // 送出前就能看到試算，和自己買比較
  await expect(amy.getByText("估計要付")).toContainText("900 元，其中運費 200 元。自己買的話運費是 200 元");
  await amy.getByRole("button", { name: "送出訂單" }).click();
  await toast(amy, "跟團成功");
  await expect(amy.getByText("再 300 元就免運")).toBeVisible();
  await expect(amy.getByText("圖書館門口")).toBeVisible();

  await order(ben, path, [["貓砂", 300]]);
  await expect(ben.getByText("估計要付")).toContainText("300 元，其中運費 0 元");
  await expect(ben.getByText("圖書館門口")).toHaveCount(0);
  await ben.getByRole("button", { name: "送出訂單" }).click();
  await expect(ben.getByText("已經免運")).toBeVisible();

  // 主揪對單：罐頭缺貨，實際運費 60 元
  await host.goto(path);
  await host.getByRole("button", { name: "提早截止" }).click();
  await host.getByRole("dialog").getByRole("button", { name: "截止" }).click();
  await host.getByRole("listitem").filter({ hasText: /^罐頭/ }).getByRole("button", { name: "標缺貨" }).click();
  await expect(host.getByRole("button", { name: "恢復" })).toBeVisible();
  await host.getByText("下單清單").click();
  await expect(host.locator("pre")).toHaveText("貓砂　300 元 × 3");
  await host.getByRole("button", { name: "對單完成" }).click();
  await host.getByLabel("結帳頁顯示的運費").fill("60");
  await host.getByRole("button", { name: "通知付款", exact: true }).click();
  await toast(host, "已通知團員付款");

  // 小艾從通知進來付款：600 + 60 × 600/900
  await amy.getByRole("link", { name: "許願池", exact: true }).click();
  await amy.getByRole("link", { name: /^通知/ }).click();
  await amy.getByRole("link", { name: /請付 640 元/ }).click();
  await amy.getByRole("button", { name: "我付款了" }).click();
  await expect(amy.getByText("付款狀態：已回報付款")).toBeVisible();

  await host.reload();
  for (const name of ["小艾", "阿本"]) {
    const row = host.locator(".members > li").filter({ hasText: name });
    await row.getByRole("button", { name: "確認收到款項" }).click();
    await expect(row.getByText("已收款")).toBeVisible();
  }
  await expect(host.getByText("款項都收齊了")).toBeVisible();
  await host.getByRole("button", { name: "我已經下單" }).click();
  await host.getByRole("dialog").getByRole("button", { name: "已下單" }).click();
  await host.getByRole("button", { name: "貨到了" }).click();
  await toast(host, "已通知團員取貨");

  // 取貨碼要真的從團員的手機看到，主揪輸入才會通過
  for (const [page, name] of [[amy, "小艾"], [ben, "阿本"]]) {
    await page.goto(path);
    const code = await page.locator(".code strong").textContent();
    expect(code).toMatch(/^\d{4}$/);
    const row = host.locator(".members > li").filter({ hasText: name });
    await row.getByRole("button", { name: "核對取貨碼" }).click();
    await host.getByLabel("4 位數字").fill(code);
    await host.getByRole("button", { name: "核對", exact: true }).click();
    await toast(host, "已取貨");
    await expect(row.getByRole("button", { name: "核對取貨碼" })).toHaveCount(0);
  }
  await expect(host.getByRole("list", { name: "進度" }).locator("[aria-current=step]")).toHaveText("已完成");

  await amy.reload();
  await amy.getByLabel("評語（可不填）").fill("對單很清楚");
  await amy.getByRole("button", { name: "送出評價" }).click();
  await toast(amy, "謝謝你的評價");
  await amy.getByRole("link", { name: "阿海", exact: true }).first().click();
  await expect(amy.getByText("對單很清楚")).toBeVisible();
  await expect(amy.getByText("5 顆星", { exact: true })).toBeVisible();
  await expect(amy.locator("main")).not.toContainText(/false|undefined|null|NaN/);
  for (const page of [host, amy, ben]) expect(page.problems).toEqual([]);
});

test("許願之後有人開團，許願的人收到通知", async ({ browser }, info) => {
  const [fan, host] = [await person(browser, info, "小魚"), await person(browser, info, "美玲")];
  const wish = `除濕盒 ${info.project.name}`;
  await fan.getByRole("link", { name: "許願池", exact: true }).click();
  await fan.getByLabel("想買的東西").fill(wish);
  await fan.getByLabel("商店名稱").fill("日日生活");
  await fan.getByRole("button", { name: "許願", exact: true }).click();
  await toast(fan, "許願成功，有人開團會通知你");

  await host.goto("/wishes");
  const item = host.getByRole("listitem").filter({ hasText: wish });
  await item.getByRole("button", { name: "我也想要" }).click();
  await expect(item.locator("strong")).toHaveText("2");
  await item.getByRole("link", { name: "我來開團" }).click();
  await expect(host.getByLabel("標題")).toHaveValue(`${wish}團`);
  await expect(host.getByLabel("商店名稱")).toHaveValue("日日生活");
  await host.getByLabel("寄到這裡的運費").fill("150");
  await host.getByLabel("取貨地點").fill("車站");
  await host.getByLabel("付款方式").fill("當面付現");
  await host.getByRole("button", { name: "開團", exact: true }).click();
  await toast(host, "開團成功，接著填你自己要買的東西");

  await fan.goto("/inbox");
  await fan.getByRole("link", { name: /有人開團了/ }).click();
  await expect(fan.getByRole("heading", { level: 1 })).toHaveText(`${wish}團`);
});

test("沒登入可以逛，跟團時先登入再回到同一團", async ({ browser, page }, info) => {
  const host = await person(browser, info, "阿海");
  const path = await openGroup(host, { title: "訪客看得到的團" });
  await page.goto(process.env.ONE_BOX_URL + path);
  await expect(page.getByText("跟團後才會顯示")).toHaveCount(2);
  await page.getByRole("link", { name: "登入跟團" }).click();
  await page.getByRole("link", { name: "註冊" }).click();
  await page.getByLabel("暱稱").fill("新朋友");
  await page.getByLabel("帳號").fill(`v${info.workerIndex}_${Date.now() % 1e9}`);
  await page.getByLabel("密碼").fill(PASSWORD);
  await page.getByRole("button", { name: "註冊" }).click();
  await expect(page).toHaveURL(process.env.ONE_BOX_URL + path);
  await expect(page.getByRole("button", { name: "送出訂單" })).toBeVisible();
});

test("使用者輸入的 HTML 只會當成文字顯示", async ({ browser }, info) => {
  const host = await person(browser, info, "<b>壞</b>");
  const path = await openGroup(host, { title: "<img src=x onerror=alert(1)>" });
  host.on("dialog", () => host.problems.push("跳出了 alert"));
  await order(host, path, [["<script>alert(2)</script>", 10]]);
  await host.getByRole("button", { name: "送出訂單" }).click();
  await toast(host, "跟團成功");
  await expect(host.getByRole("heading", { level: 1 })).toHaveText("<img src=x onerror=alert(1)>");
  await expect(host.locator("main img, main script")).toHaveCount(0);
  expect(host.problems).toEqual([]);
});

test("搜尋會更新網址，重新整理後條件還在；各頁都不會左右捲動", async ({ browser }, info) => {
  const host = await person(browser, info, "阿海");
  const title = `找得到我 ${info.project.name}`;
  await openGroup(host, { title });
  await host.goto("/");
  await host.getByRole("searchbox").fill(title);
  await host.getByRole("button", { name: "搜尋" }).click();
  await expect(host.locator(".card")).toHaveCount(1);
  await host.reload();
  await expect(host.getByRole("searchbox")).toHaveValue(title);
  await expect(host.locator(".card")).toHaveCount(1);
  await host.getByLabel("取貨鄉鎮").selectOption("烏坵鄉");
  await expect(host.getByText("沒有符合條件的團")).toBeVisible();
  for (const path of ["/", "/new", "/wishes", "/mine", "/inbox", "/rules", "/login", "/nothing"]) {
    await host.goto(path);
    await expect(host.locator("main")).not.toHaveText("載入中");
    expect(await host.evaluate(() => document.documentElement.scrollWidth - innerWidth), path).toBeLessThanOrEqual(0);
  }
});
