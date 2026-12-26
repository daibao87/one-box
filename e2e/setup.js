// 所有 e2e 測試共用一個全新的本機服務，跑完就關掉。
import { startServer } from "../test/server.js";

export default async function setup() {
  const server = await startServer();
  process.env.ONE_BOX_URL = server.url;
  return () => server.stop();
}
