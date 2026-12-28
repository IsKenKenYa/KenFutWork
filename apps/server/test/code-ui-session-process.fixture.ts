import { once } from "node:events";
import { createCodeUiHttpFixture } from "../src/features/code-ui/code-ui-http.fixture.js";

// 让真实模型客户端始终运行在 Node 中，界面的 JSDOM 只在测试进程内加载。
if (!process.send) throw new Error("会话测试服务需要由测试进程启动");
const disconnected = once(process, "disconnect");
const fixture = await createCodeUiHttpFixture();
try {
  const { baseUrl, origin, cookie } = fixture;
  if (process.connected) process.send({ baseUrl, origin, cookie });
  await disconnected;
} finally {
  await fixture.close();
}
