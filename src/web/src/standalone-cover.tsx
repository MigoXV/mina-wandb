import type { ReactNode } from "react";
import { WorkspaceMark } from "./charts/logo";
import { projectDirectoryHref } from "./navigation";
import { WorkspaceLink } from "./workspace-link";
import "./standalone-cover.css";

export function StandaloneCover({ themeControl }: { themeControl: ReactNode }) {
  return <main className="standalone-cover" aria-labelledby="cover-title">
    <header className="cover-header">
      <div>Mina W&amp;B</div>
      {themeControl}
    </header>
    <div className="cover-intro">
      <h1 id="cover-title">训练可视化</h1>
      <p>项目、运行与指标</p>
      <WorkspaceLink className="cover-entry primary-button" href={projectDirectoryHref}>
        <span>进入项目目录</span>
      </WorkspaceLink>
    </div>
    <div className="cover-mark"><WorkspaceMark size={130} /></div>
  </main>;
}
