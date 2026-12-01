import { useId, useRef, useState, type FormEvent } from "react";
import { api, ApiError, type Project } from "./api";
import { Modal } from "./dialogs";
import "./project-create.css";

const projectKey = /^[A-Za-z0-9_-]{1,128}$/;
const keyHint = "可使用英文字母、数字、短横线和下划线，最多 128 个字符。";

export function ProjectCreateDrawer({ entities, onClose, onSave }: {
  entities: string[]; onClose: () => void; onSave: (project: Project) => void;
}) {
  const id = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const [entity, setEntity] = useState("mina");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; duplicate: boolean }>();
  const validEntity = projectKey.test(entity);
  const validName = projectKey.test(name);
  const invalidEntity = !!entity && !validEntity;
  const invalidName = (!!name && !validName) || !!error?.duplicate;
  const canCreate = validEntity && validName && !busy;

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canCreate) return;
    const form = new FormData(event.currentTarget);
    const description = String(form.get("description") ?? "").trim();
    setError(undefined);
    setBusy(true);
    try {
      const project = await api<Project>("/projects", {
        method: "POST", body: JSON.stringify({ entity, project: name, description }),
      });
      onSave(project);
    } catch (cause) {
      setError({
        message: cause instanceof Error ? cause.message : "请求失败",
        duplicate: cause instanceof ApiError && cause.status === 409,
      });
    } finally {
      setBusy(false);
    }
  }

  return <Modal title="新建工程" className="project-create-drawer" closeDisabled={busy}
    initialFocus={nameInput} onClose={onClose}>
    <form className="project-create-form" aria-busy={busy} onSubmit={event => void create(event)}>
      <div className="project-create-fields">
        <div className="project-create-field">
          <label htmlFor={id + "-entity"}>归属 Entity</label>
          <input id={id + "-entity"} name="entity" list={id + "-entities"} value={entity}
            onChange={event => { setEntity(event.target.value); setError(undefined); }}
            aria-invalid={invalidEntity} aria-describedby={invalidEntity ? id + "-entity-hint" : undefined}
            autoCapitalize="none" autoComplete="off" spellCheck={false} required maxLength={128} readOnly={busy} />
          <datalist id={id + "-entities"}>{[...new Set(["mina", ...entities])].map(value => <option key={value} value={value} />)}</datalist>
          {invalidEntity && <p id={id + "-entity-hint"} className="project-create-error">Entity 格式有误。{keyHint}</p>}
        </div>
        <div className="project-create-field">
          <label htmlFor={id + "-name"}>工程名称</label>
          <input id={id + "-name"} name="project" ref={nameInput} value={name} placeholder="例如 yolo-experiments"
            onChange={event => { setName(event.target.value); setError(undefined); }}
            aria-invalid={invalidName} aria-describedby={id + "-name-hint"}
            autoCapitalize="none" autoComplete="off" spellCheck={false} required maxLength={128} readOnly={busy} />
          <p id={id + "-name-hint"} className={invalidName ? "project-create-error" : "project-create-hint"}
            role={error?.duplicate ? "alert" : undefined}>{error?.duplicate ? error.message :
              invalidName ? `工程名称格式有误。${keyHint}` : keyHint}</p>
        </div>
        <dl className="project-create-scope">
          <dt>可见范围</dt><dd>当前 Mina 实例</dd>
        </dl>
        <div className="project-create-field">
          <label htmlFor={id + "-description"}>工程说明 <span className="project-create-hint">（可选）</span></label>
          <textarea id={id + "-description"} name="description" rows={4} maxLength={2000} readOnly={busy} />
        </div>
      </div>
      <footer className="project-create-footer">
        {error && !error.duplicate && <p className="project-create-error" role="alert">创建失败。{error.message}</p>}
        <button type="submit" className="primary-button" disabled={!canCreate}>{busy ? "正在创建…" : "创建工程"}</button>
      </footer>
    </form>
  </Modal>;
}
