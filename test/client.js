// 測試用的使用者：記住自己的 cookie，像瀏覽器一樣呼叫 API。
import assert from "node:assert/strict";

export const PASSWORD = "box-box-box";
let count = 0;

export class Client {
  constructor(url) {
    this.url = url;
    this.cookie = "";
  }

  async send(method, path, body, headers = {}) {
    const response = await fetch(this.url + path, {
      method,
      headers: { ...(method !== "GET" && { "Content-Type": "application/json" }), ...(this.cookie && { Cookie: this.cookie }), ...headers },
      body: method === "GET" ? undefined : typeof body === "string" ? body : JSON.stringify(body ?? {}),
    });
    const cookie = response.headers.get("Set-Cookie");
    if (cookie) this.cookie = cookie.split(";")[0];
    return { status: response.status, body: await response.json(), headers: response.headers };
  }

  /** 預期成功 */
  async ok(method, path, body) {
    const result = await this.send(method, path, body);
    assert.ok(result.status < 300, `${method} ${path} → ${result.status} ${JSON.stringify(result.body)}`);
    return result.body;
  }

  /** 預期被拒絕，並檢查狀態碼與訊息 */
  async no(status, method, path, body, message = /./) {
    const result = await this.send(method, path, body);
    assert.equal(result.status, status, `${method} ${path} → ${result.status} ${JSON.stringify(result.body)}`);
    assert.match(result.body.error, message);
  }

  async inbox() {
    return (await this.ok("GET", "/api/notifications")).notifications.map((item) => item.body);
  }
}

export async function newUser(url, name = "小明") {
  count += 1;
  const client = new Client(url);
  client.username = `user_${process.pid}_${count}`;
  client.id = (await client.ok("POST", "/api/register", { username: client.username, password: PASSWORD, name })).id;
  return client;
}

export const groupBody = (extra = {}) => ({
  title: "貓砂併箱", store: "毛球選物", storeUrl: "https://shop.example/", category: "寵物", area: "金寧鄉", description: "",
  shipFee: 200, freeOver: 1000, split: "amount", maxMembers: 5, deadline: Date.now() + 3_600_000, pickupPlace: "宿舍一樓交誼廳", payInfo: "當面付現",
  ...extra,
}); // prettier-ignore

export const items = (...prices) => ({ items: prices.map((price, i) => ({ name: `商品${i + 1}`, price, qty: 1 })), note: "" });
