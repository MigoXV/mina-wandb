import { test, expect, type Page } from "@playwright/test";

const home = "/?entity=demo&project=speech";
const runs = home + "&projectView=comparison";
const click = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();

test("跨页选择、对比、看板与返回", async ({page}) => {
  await page.goto(runs);
  await expect(page.locator(".rb-footer")).toContainText("30 / 45");
  await page.getByLabel("选择 sample-44").check();
  await click(page, "加载更多");
  await expect(page.locator(".rb-footer")).toContainText("45 / 45");
  await page.locator(".rb-scroll").evaluate(el => el.scrollTop = 1100);
  await page.getByLabel("选择 sample-10").check();
  const offset = await page.locator(".rb-scroll").evaluate(el => el.scrollTop);
  await click(page, "比较差异");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("优于基线");
  await dialog.getByLabel("基线").selectOption("sample-10");
  await dialog.getByLabel("只看差异").check();
  await expect(dialog).toContainText("+3.40 个百分点");
  await dialog.getByText("在工作台查看").click();
  await expect(page.locator(".desktop-runs .run-counter")).toContainText("绘图 2 条");
  await expect(page.locator(".desktop-runs .run-row").nth(1).locator(".run-visibility")).toHaveAttribute("aria-pressed","true");
  await page.goBack();
  await expect(page.locator(".rb-footer")).toContainText("45 / 45");
  await expect(page.locator(".rb-selection")).toContainText("已选 2");
  await expect.poll(() => page.locator(".rb-scroll").evaluate(el => el.scrollTop)).toBe(offset);
  await page.locator('[data-run="sample-10"] a').click();
  await expect(page.getByRole("navigation",{name:"运行详情"}).getByRole("link")).toHaveCount(4);
  await page.getByRole("link",{name:"返回运行列表"}).click();
  await expect(page.getByLabel("选择 sample-10")).toBeChecked();
});

test("搜索只定位运行，显式应用和撤销曲线范围", async ({page}) => {
  await page.goto(home);
  const search = page.getByRole("searchbox", {name:"搜索运行"});
  await search.fill("sample-03");
  await expect(page.locator(".desktop-runs .run-counter")).toContainText("匹配 1 条 · 绘图 45 条");
  await click(page, "仅显示匹配项");
  await expect(page.locator(".desktop-runs .run-counter")).toContainText("绘图 1 条");
  await click(page, "恢复原范围");
  await expect(page.locator(".desktop-runs .run-counter")).toContainText("绘图 45 条");
  await expect(page.locator(".chart-grid").first()).toBeVisible();
});

test("工程字段、筛选、分组、默认视图和导出", async ({page}) => {
  await page.goto(runs);
  await click(page, "列设置");
  await page.getByPlaceholder("搜索字段").fill("batch_size");
  await page.getByRole("checkbox", {name:/batch_size/}).check();
  await click(page, "应用");
  await expect(page.locator("thead")).toContainText("batch_size");
  await click(page, "筛选");
  await page.getByLabel("筛选字段").selectOption("best:val/wer");
  await page.getByLabel("条件", {exact:true}).selectOption("lt");
  await page.getByLabel("条件值").fill("0.006");
  await click(page, "应用筛选");
  await expect(page.locator(".rb-footer")).toContainText("5 / 5");
  await click(page, "分组");
  await page.getByLabel("分组字段").selectOption("config:seed");
  await click(page, "应用");
  await expect(page.locator(".rb-group")).toHaveCount(3);
  await click(page, "保存视图");
  await page.getByLabel("视图名称").fill("我的验证集");
  await page.getByLabel("设为默认视图").check();
  await click(page, "保存");
  await expect(page.getByLabel("运行视图")).toHaveValue("我的验证集");
  await page.reload();
  await expect(page.locator(".rb-group")).toHaveCount(3);
  await click(page, "导出");
  const download = page.waitForEvent("download");
  await click(page, "导出 CSV");
  expect((await download).suggestedFilename()).toBe("runs.csv");
});

test("浅色深色桌面与窄屏回归", async ({page}, info) => {
  await page.goto(runs);
  const table = page.getByRole("table",{name:"实验运行"});
  await expect(table).toContainText("4.50%");
  const size = await table.boundingBox();
  await info.attach("白垣", {body: await page.screenshot(), contentType:"image/png"});
  await click(page, "切换苍渊");
  expect(await table.boundingBox()).toEqual(size);
  await page.setViewportSize({width:390,height:844});
  await expect(page.locator("thead th")).toHaveCount(3);
  await expect(table).toContainText("4.50%");
  expect(await page.locator(".rb-scroll").evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await info.attach("苍渊移动", {body: await page.screenshot(), contentType:"image/png"});
  await page.getByRole("link",{name:"工程概览"}).click();
  await expect(page.locator(".overview-stats")).toContainText("45");
  await expect(page.locator(".overview-best")).toContainText("0.10%");
});

test("批量添加标签、归档与恢复", async ({page}) => {
  await page.goto(runs);
  await page.getByLabel("选择 sample-41").check();
  await click(page, "批量操作");
  await page.getByLabel("标签", {exact:true}).fill("验证");
  await click(page, "确认");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByLabel("选择 sample-41").check();
  await click(page, "批量操作");
  await page.getByLabel("批量操作类型").selectOption("archive");
  await click(page, "确认");
  await expect(page.locator(".rb-footer")).toContainText("/ 44");
  await click(page, "筛选");
  await page.getByLabel("归档状态").selectOption("archived");
  await click(page, "应用筛选");
  await page.getByLabel("选择 sample-41").check();
  await click(page, "批量操作");
  await page.getByLabel("批量操作类型").selectOption("restore");
  await click(page, "确认");
  await expect(page.locator(".rb-footer")).toContainText("0 / 0");
});

test("接收中的实验独立刷新历史和 SDK 摘要", async ({page, request}) => {
  const init = await request.post("/graphql", {data:{operationName:"UpsertBucket",variables:{
    name:"live01",entity:"demo",project:"live",displayName:"live",
  }}});
  expect(init.ok()).toBeTruthy();
  const stream = "/files/demo/live/live01/file_stream";
  const send = async (offset:number, score:number) => {
    const response = await request.post(stream, {data:{files:{
      "wandb-history.jsonl":{offset,content:[JSON.stringify({score})]},
    }}});
    expect(response.ok()).toBeTruthy();
  };
  await send(0, 0.3);
  await request.put("/mina/api/v1/projects/demo/live/metric-settings", {data:{
    primary:"score",unit:"percent",direction:"max",precision:1,
  }});
  await page.goto("/?entity=demo&project=live&projectView=comparison");
  await expect(page.locator('[data-run="live01"]')).toContainText("30.0%");
  await send(1, 0.5);
  await expect(page.locator('[data-run="live01"]')).toContainText("50.0%");
  await page.locator('[data-run="live01"] a').click();
  await page.getByRole("link",{name:"概览",exact:true}).click();
  await request.post(stream,{data:{files:{"wandb-summary.json":{content:['{"score":0.77}']}}}});
  await expect(page.locator(".run-overview")).toContainText("77.0%");
  await expect(page.locator(".run-overview")).toContainText("50.0%");
});

test("Mina 旧挂载路径只使用既有接口", async ({ page }) => {
  const requests:string[] = [];
  await page.route("**/visual-engine/**", async route => {
    const url = route.request().url();
    if (url.includes("/api/v1/")) requests.push(url);
    const target = url.replace("/visual-engine/api/v1/", "/mina/api/v1/").replace("/visual-engine/","/");
    if (url.endsWith("/events")) return route.abort();
    await route.continue({ url:target });
  });
  await page.goto("/visual-engine" + runs);
  await expect(page.locator(".run-comparison")).toContainText("已加载 30 条");
  expect(requests.some(r => /run-fields|runs\/query/.test(r))).toBeFalsy();
});
