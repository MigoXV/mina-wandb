import { createContext } from "react";

export type ProjectAccess = { can_save: boolean; can_delete: boolean };
export const ProjectPermissions = createContext<ProjectAccess>({ can_save: true, can_delete: true });
