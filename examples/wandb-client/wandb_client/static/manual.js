const byId = (id) => document.getElementById(id);
const status = byId("manual-status");
const start = byId("manual-start");
const log = byId("manual-log");
const finish = byId("manual-finish");
const projectName = byId("manual-project-name");
const increment = byId("manual-step-increment");
const views = [
  [byId("show-checks"), byId("checks-view")],
  [byId("show-manual"), byId("manual-view")],
];
const labels = {
  start: "正在创建 Project 并启动 SDK…",
  log: "正在上报并核对这一条日志…",
  finish: "SDK 正在同步剩余日志并结束 Run…",
};
let config;
let busy = false;

async function request(action) {
  const response = await fetch(action ? `/api/manual/${action}` : "/api/manual", action ? {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(action === "start" ? { name: projectName.value || null }
      : action === "log" ? { increment: Number(increment.value) } : {}),
  } : undefined);
  const body = await response.json();
  if (!response.ok) throw new Error(body.detail || "夹具请求失败");
  return body;
}

function render(state) {
  const active = state.status === "active";
  const needsRestart = active && state.step === undefined;
  projectName.disabled = active;
  start.hidden = active;
  log.hidden = finish.hidden = !active;
  increment.disabled = needsRestart;
  start.disabled = !config?.has_admin;
  switch (state.status) {
    case "active":
      status.textContent = state.count === 0 ? "Run 已启动，可以上报第一条日志。"
        : state.confirmed_step === state.step
          ? `已上报 ${state.count} 条，当前步数 ${state.step}，最新记录已从目标服务读回。`
          : `已向 SDK 提交 ${state.count} 条，当前步数 ${state.step}，目标服务暂未返回最新记录。`;
      break;
    case "finished":
      status.textContent = `Run 已结束，目标服务已确认 ${state.count} 条日志。`;
      break;
    case "failed":
      status.textContent = `${state.message}。可开始新的 Run。`;
      break;
    default:
      status.textContent = config?.has_admin ? "点击「开始」创建 Project。"
        : "手动上报需要在启动夹具时配置 MINA_WANDB_ADMIN_KEY。";
  }
  if (needsRestart) status.textContent = `当前 Run 已上报 ${state.count} 条，步长为 1。结束后重启夹具即可调整步长。`;
  const links = byId("manual-links");
  links.replaceChildren();
  for (const [label, url] of [["查看 Project", state.project_url], ["查看 Run", state.run_url]]) {
    if (!url) continue;
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.textContent = label;
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    item.append(link);
    links.append(item);
  }
  byId("manual-sample").hidden = !state.sample;
  const metrics = byId("manual-metrics");
  metrics.replaceChildren();
  for (const [name, value] of Object.entries(state.sample ?? {})) {
    const label = document.createElement("dt");
    const number = document.createElement("dd");
    label.textContent = name;
    number.textContent = value;
    metrics.append(label, number);
  }
}

async function refresh() {
  try {
    const state = await request();
    if (!busy) render(state);
  } catch {
    if (!busy) status.textContent = "无法读取手动上报状态。请重新打开此页重试。";
  }
}

async function perform(action, control) {
  if (busy || !config?.has_admin) return;
  if (action === "start" && !projectName.reportValidity()) {
    projectName.focus();
    status.textContent = "Project 名称仅可包含英文字母、数字、下划线和短横线。";
    return;
  }
  if (action === "log" && !increment.reportValidity()) {
    increment.focus();
    status.textContent = "请输入有效的正整数步长。";
    return;
  }
  busy = true;
  for (const button of [start, log, finish]) button.setAttribute("aria-disabled", "true");
  status.textContent = labels[action];
  try {
    render(await request(action));
  } catch (error) {
    try { render(await request()); } catch { /* Keep the last known state. */ }
    status.textContent = `${error.message}。可重新打开此页核对 Run 状态。`;
  } finally {
    for (const button of [start, log, finish]) button.removeAttribute("aria-disabled");
    if (control.hidden) (log.hidden ? start : log).focus();
    busy = false;
  }
}

for (const [button, panel] of views) {
  button.addEventListener("click", () => {
    for (const [control, view] of views) {
      const selected = control === button;
      control.setAttribute("aria-pressed", selected);
      view.hidden = !selected;
    }
    if (panel.id === "manual-view" && !busy) void refresh();
  });
}

start.addEventListener("click", () => perform("start", start));
log.addEventListener("click", () => perform("log", log));
finish.addEventListener("click", () => perform("finish", finish));

export function setManualConfig(value) {
  config = value;
  byId("manual-target").textContent = value.target;
  if (!byId("manual-view").hidden && !busy) void refresh();
}
