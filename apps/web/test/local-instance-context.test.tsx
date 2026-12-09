import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LOCAL_ACCESS_LOST_EVENT } from "../src/lib/local-access";
import {
  LocalInstanceBoundary,
  LocalInstanceProvider,
  useLocalInstance,
} from "../src/lib/local-instance-context";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});
function Work() {
  const { instance } = useLocalInstance();
  return <div>{instance?.instanceId}</div>;
}
function renderInstance() {
  return render(
    <LocalInstanceProvider>
      <LocalInstanceBoundary>
        <Work />
      </LocalInstanceBoundary>
    </LocalInstanceProvider>,
  );
}
const instance = {
  instanceId: "11111111-1111-4111-8111-111111111111",
  dataDir: "/data",
};

it("缺少接入Cookie展示桌面连接指引，不挂载工作台或跳登录", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        { error: { message: "本机接入未授权。" } },
        { status: 401 },
      ),
    ),
  );
  renderInstance();
  expect(await screen.findByText("连接本机工作台")).toBeTruthy();
  expect(screen.getByText(/选择“在浏览器打开”/)).toBeTruthy();
  expect(screen.queryByText(instance.instanceId)).toBeNull();
});

it("服务故障可重试，恢复后只暴露实例元数据", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ error: { message: "数据库不可用。" } }, { status: 503 }),
    )
    .mockResolvedValueOnce(Response.json(instance));
  vi.stubGlobal("fetch", fetch);
  renderInstance();
  expect(await screen.findByText("本机服务不可用")).toBeTruthy();
  expect(screen.queryByText(/选择“在浏览器打开”/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新连接" }));
  expect(await screen.findByText(instance.instanceId)).toBeTruthy();
});

it("运行中连接被撤销会卸载工作台，不继续以旧身份消费", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(instance)),
  );
  renderInstance();
  await screen.findByText(instance.instanceId);
  fireEvent(window, new Event(LOCAL_ACCESS_LOST_EVENT));
  await waitFor(() =>
    expect(screen.queryByText(instance.instanceId)).toBeNull(),
  );
  expect(screen.getByText("连接本机工作台")).toBeTruthy();
});

it("失效票据触发断连后已清掉hash，点「重新连接」不再重复提交死票据", async () => {
  window.history.replaceState(null, "", "/workbench#connect=dead-ticket");
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        { error: { message: "连接票据已过期或已使用，请重新从桌面打开。" } },
        { status: 401 },
      ),
    )
    .mockResolvedValueOnce(
      Response.json(
        { error: { message: "本机接入未授权。" } },
        { status: 401 },
      ),
    )
    .mockResolvedValueOnce(Response.json(instance));
  vi.stubGlobal("fetch", fetch);

  renderInstance();
  expect(
    await screen.findByText("连接票据已过期或已使用，请重新从桌面打开。"),
  ).toBeTruthy();
  expect(window.location.hash).toBe("");

  fireEvent.click(screen.getByRole("button", { name: "重新连接" }));
  expect(await screen.findByText(instance.instanceId)).toBeTruthy();
  // 第三次调用必须直连 /api/instance，不能再次提交已失效的 /api/local-access/connect。
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(String(fetch.mock.calls[2]?.[0])).toContain("/api/instance");
});
