export type Template = () => Promise<unknown>;
const templates = import.meta.glob("./visual-specs/*.json", { import: "default" });

// A Run may choose a bundled template by name. It cannot supply executable specifications.
export function localTemplate(id: string): Template | undefined {
  return /^[a-zA-Z0-9_/-]+$/.test(id) ? templates[`./visual-specs/${id.replaceAll("/", "__")}.json`] : undefined;
}
