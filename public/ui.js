// 共用的小工具：建立元素、呼叫 API、格式化、對話框、箱子圖。
import { settle } from "./rules.js";

/** 建立元素。文字一律當成純文字放進去，使用者輸入的 HTML 不會被執行。 */
export function h(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node && key !== "list" && key !== "form") node[key] = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat(9).filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

export class ApiError extends Error {}

export async function api(method, path, body) {
  let response;
  try {
    response = await fetch(`/api${path}`, method === "GET" ? {} : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
  } catch {
    throw new ApiError("連不上伺服器，請檢查網路後再試");
  }
  const data = await response.json().catch(() => ({ error: "伺服器回應異常，請稍後再試" }));
  if (!response.ok) throw Object.assign(new ApiError(data.error), { status: response.status });
  return data;
}

let timer;
export function toast(message, isError = false) {
  const box = document.querySelector("#toast");
  box.textContent = message;
  box.className = isError ? "show error" : "show";
  clearTimeout(timer);
  timer = setTimeout(() => (box.className = ""), isError ? 6000 : 3500);
}

/** 包住按鈕或表單要做的事：執行中不能重複按，失敗就顯示原因 */
export const busy = (work) => async (event) => {
  event.preventDefault();
  const target = event.currentTarget;
  const button = target.tagName === "FORM" ? (event.submitter ?? target.querySelector("button[type=submit]")) : target;
  if (button.disabled) return;
  button.disabled = true;
  try {
    await work(target);
  } catch (error) {
    if (!(error instanceof ApiError)) console.error(error);
    toast(error instanceof ApiError || error.status ? error.message : "發生錯誤，請重新整理頁面", true);
  } finally {
    button.disabled = false;
  }
};

export const money = (value) => `${value.toLocaleString("zh-TW")} 元`;
export const dateTime = (ms) => new Date(ms).toLocaleString("zh-TW", { month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });
export const day = (ms) => new Date(ms).toLocaleDateString("zh-TW");

export function timeLeft(ms) {
  const minutes = Math.ceil((ms - Date.now()) / 60_000);
  if (minutes <= 0) return "已截止";
  if (minutes < 60) return `剩 ${minutes} 分鐘`;
  if (minutes < 48 * 60) return `剩 ${Math.floor(minutes / 60)} 小時`;
  return `剩 ${Math.floor(minutes / 1440)} 天`;
}

/** 轉成 datetime-local 輸入框要的當地時間格式 */
export function localInput(ms) {
  const date = new Date(ms);
  return new Date(ms - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export const STATUS = { open: "跟團中", checking: "對單中", paying: "收款中", ordered: "已下單", arrived: "可取貨", done: "已完成", cancelled: "已取消" };

export const button = (label, onclick, className = "") => h("button", { type: "button", className, onclick: busy(onclick) }, label);

let fieldId = 0;
export function field(label, input, hint) {
  fieldId += 1;
  input.id = `f${fieldId}`;
  if (hint) input.setAttribute("aria-describedby", `${input.id}h`);
  return h("div", { className: "field" }, h("label", { htmlFor: input.id }, label), input, hint && h("small", { id: `${input.id}h` }, hint));
}

export const select = (name, options, value) =>
  h("select", { name }, options.map((option) => {
    const [key, label] = Array.isArray(option) ? option : [option, option];
    return h("option", { value: key, selected: key === value }, label);
  })); // prettier-ignore

/** 跳出對話框問資料。取消回傳 null，否則回傳 FormData 轉成的物件。 */
export function ask({ title, note, fields = [], submit, danger }) {
  return new Promise((resolve) => {
    let answer = null;
    const dialog = h("dialog", { onclose: () => (dialog.remove(), resolve(answer)) },
      h("form", {
        onsubmit: (event) => {
          event.preventDefault();
          answer = Object.fromEntries(new FormData(event.currentTarget));
          dialog.close();
        },
      },
        h("h2", {}, title), note && h("p", {}, note), fields,
        h("div", { className: "row end" }, h("button", { type: "button", onclick: () => dialog.close() }, "返回"), h("button", { type: "submit", className: danger ? "danger" : "primary" }, submit)))); // prettier-ignore
    document.body.append(dialog);
    dialog.showModal();
  });
}

/**
 * 箱子圖：每個色塊是一個人的金額，虛線是免運門檻。
 * names 有給的話（大圖）會在色塊上寫名字。
 */
export function boxChart({ amounts, freeOver, names, mine = -1 }) {
  const total = amounts.reduce((a, b) => a + b, 0);
  const scale = Math.max(total, freeOver ?? 0, 1);
  const label = `${amounts.length} 人合計 ${money(total)}${freeOver === null ? "" : `，免運門檻 ${money(freeOver)}`}`;
  const inside = h("div", { className: "inside" }, amounts.map((amount, i) => {
    const block = h("i", { className: i === mine ? "mine" : "", title: `${names?.[i] ?? "團員"} ${money(amount)}` }, names && amount / scale > 0.12 ? names[i] : "");
    block.style.width = `${(amount / scale) * 100}%`;
    return block;
  })); // prettier-ignore
  const chart = h("div", { className: `box${names ? " large" : ""}${freeOver !== null && total >= freeOver ? " full" : ""}`, role: "img", ariaLabel: label }, inside);
  if (freeOver !== null) {
    const line = h("b", {}, h("span", {}, `免運 ${freeOver.toLocaleString("zh-TW")}`));
    line.style.left = `${(freeOver / scale) * 100}%`;
    inside.append(line);
  }
  return chart;
}

export const shipText = ({ status, total, toFree, fee, amounts }) =>
  status === "cancelled" ? "沒有下單" : status !== "open" && fee === 0 ? "這箱免運" : status !== "open" || toFree === null ? `運費 ${money(fee)}，${amounts.length || 1} 人一起分` : toFree === 0 ? "已經免運" : total ? `再 ${money(toFree)}就免運` : `湊 ${money(toFree)}就免運`;

export { settle };
