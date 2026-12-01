import { setManualConfig } from "./manual.js";

const byId = (id) => document.getElementById(id);
const form = byId("settings");
const params = byId("parameters");
const submit = byId("submit");
const status = byId("status");
const results = byId("results");
const theme = byId("theme");
const stateLabel = { pass: "通过", fail: "失败", skip: "跳过" };
let config;
let jobId;
let stopping = false;
let running = false;

async function stopTest() {
  if (stopping) return;
  stopping = true;
  submit.disabled = true;
  submit.textContent = "正在停止…";
  setStatus("正在停止测试并同步已上报的数据…");
  if (!jobId) return;
  await sendStop();
}

async function sendStop() {
  try {
    const response = await fetch(`/api/checks/${jobId}/stop`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    });
    if (!response.ok && response.status !== 404) throw new Error("stop");
  } catch {
    stopping = false;
    submit.disabled = false;
    submit.textContent = "停止测试";
    setStatus("停止请求失败，请重试。", true);
  }
}

function applyTheme(value) {
  document.documentElement.dataset.theme = value;
  theme.textContent = value === "vallum" ? "切换苍渊" : "切换白垣";
}

try {
  applyTheme(localStorage.getItem("wandb-fixture-theme") === "abyssus" ? "abyssus" : "vallum");
} catch {
  applyTheme("vallum");
}

theme.addEventListener("click", () => {
  const value = document.documentElement.dataset.theme === "vallum" ? "abyssus" : "vallum";
  applyTheme(value);
  try { localStorage.setItem("wandb-fixture-theme", value); } catch { /* Theme still works in this tab. */ }
});

function updateMode() {
  submit.textContent = "运行测试";
  byId("mode-note").textContent = config.has_admin
    ? "创建一个测试 Project 和 Run，验证官方 SDK 的上报数据能否从服务端读回。"
    : "完整测试需要在启动夹具时配置 MINA_WANDB_ADMIN_KEY。";
}

function setStatus(message, error = false) {
  status.textContent = message;
  status.toggleAttribute("data-error", error);
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function renderCheck(check) {
  const row = element("details", undefined, "check");
  const head = element("summary");
  const state = element("span", stateLabel[check.status], "state");
  state.dataset.state = check.status;
  head.append(element("span", check.label), state);
  const detail = element("div", undefined, "check-detail");
  detail.append(element("p", `${check.message} · ${check.elapsed_ms} ms`));
  if (check.requests.length) {
    const requests = element("ul", undefined, "requests");
    for (const request of check.requests) {
      const item = element("li");
      item.append(element("code", `${request.method} ${request.path}`),
        element("small", `预期 HTTP ${request.expected_status} · 实际 ${request.actual_status ?? "未收到响应"} · ${request.elapsed_ms} ms`));
      requests.append(item);
    }
    detail.append(requests);
  }
  row.append(head, detail);
  return row;
}

function render(report) {
  const counts = { pass: 0, fail: 0, skip: 0 };
  const groups = new Map();
  for (const check of report.checks) {
    counts[check.status] += 1;
    if (!groups.has(check.group)) groups.set(check.group, []);
    groups.get(check.group).push(check);
  }
  setStatus(`通过 ${counts.pass} 项 · 失败 ${counts.fail} 项 · 跳过 ${counts.skip} 项 · ${(report.elapsed_ms / 1000).toFixed(2)} 秒`, counts.fail > 0);
  results.append(element("p", `${report.mode === "full" ? "完整" : "只读"} · ${report.target}`, "report-meta"));
  for (const [label, checks] of groups) {
    const group = element("section", undefined, "group");
    group.append(element("h3", label), ...checks.map(renderCheck));
    results.append(group);
  }
  if (report.artifacts.length) {
    const group = element("section", undefined, "group");
    const links = element("ul", undefined, "artifacts");
    for (const artifact of report.artifacts) {
      const item = element("li");
      const link = element("a", artifact.label);
      link.href = artifact.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      item.append(link);
      links.append(item);
    }
    group.append(element("h3", "在目标服务中查看"), links);
    results.append(group);
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (running) {
    await stopTest();
    return;
  }
  const projectName = byId("test-project-name");
  const input = { mode: "full", interval: Number(byId("test-interval").value),
    steps: Number(byId("test-steps").value), project_name: projectName.value || null };
  params.disabled = true;
  running = true;
  submit.textContent = "停止测试";
  jobId = undefined;
  stopping = false;
  results.replaceChildren();
  byId("live-samples").replaceChildren();
  byId("live-section").hidden = true;
  results.setAttribute("aria-busy", "true");
  setStatus("正在检查目标服务…");
  try {
    const response = await fetch("/api/checks/stream", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      setStatus(typeof body.detail === "string" ? body.detail : `夹具请求失败（HTTP ${response.status}），可重新运行。`, true);
      return;
    }
    if (!response.body) throw new Error("无法读取实时结果");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let complete = false;
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        if (!line) continue;
        const event = JSON.parse(line);
        if (event.type === "started") {
          jobId = event.id;
          if (stopping) void sendStop();
        } else if (event.type === "case" && event.status === "running" && !stopping) {
          setStatus(`正在检查 ${event.group} · ${event.label}…`);
        } else if (event.type === "sample") {
          byId("live-section").hidden = false;
          const sample = event.sample;
          const row = element("tr");
          row.append(element("th", String(sample["trainer/global_step"])),
            element("td", String(sample["train/loss"])),
            element("td", String(sample["eval/score"])));
          row.firstChild.scope = "row";
          byId("live-samples").append(row);
          if (!stopping) setStatus(`SDK 已提交 ${byId("live-samples").children.length} / ${input.steps} 条，正在等待后续上报…`);
        } else if (event.type === "artifact") {
          const link = element("a", event.label);
          link.href = event.url;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          const item = element("div");
          item.append(link);
          results.append(item);
        } else if (event.type === "complete") {
          results.replaceChildren();
          render(event.report);
          complete = true;
        } else if (event.type === "stopped") {
          setStatus(`测试已停止，已提交 ${byId("live-samples").children.length} 条 SDK 日志。`);
          complete = true;
        } else if (event.type === "error") {
          throw new Error(event.message);
        }
      }
      if (done) break;
    }
    if (!complete) throw new Error("测试连接中断");
  } catch {
    setStatus("测试连接中断或未收到报告。可重新运行测试。", true);
  } finally {
    results.removeAttribute("aria-busy");
    params.disabled = false;
    running = false;
    submit.disabled = false;
    jobId = undefined;
    updateMode();
  }
});

async function loadConfig() {
  const response = await fetch("/api/config", { cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  config = await response.json();
  byId("target").textContent = config.target;
  params.disabled = !config.has_admin;
  submit.disabled = !config.has_admin;
  updateMode();
  try { setManualConfig(config); }
  catch (error) { console.error("手动上报界面初始化失败", error); }
}

loadConfig().catch((error) => {
  byId("target").textContent = "读取失败";
  setStatus(`无法读取夹具配置（${error.message}），请检查夹具服务后刷新页面。`, true);
});
