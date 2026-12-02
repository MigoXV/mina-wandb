export function WorkspaceMark({ size = 24 }: { size?: number }) {
  return (
    <svg className="workspace-mark" width={size} height={size} viewBox="0 0 96 96" aria-hidden="true">
      <path d="M12 50h32v32H12z" fill="var(--text-primary)" />
      <path d="M38 12h32v32H38z" fill="var(--workspace-mark-accent)" />
      <circle cx="82" cy="18" r="6" fill="var(--text-primary)" />
    </svg>
  );
}
