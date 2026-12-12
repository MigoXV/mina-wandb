import type { Run } from "./api";

export const runStateLabels: Record<Run["state"], string> = {
  registered: "等待指标",
  receiving: "接收中",
  finished: "已完成",
  failed: "已失败",
};
