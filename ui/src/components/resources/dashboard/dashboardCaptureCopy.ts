import { createContext, useContext } from "react";

const DashboardCaptureCopy = createContext(false);
export const DashboardCaptureCopyProvider = DashboardCaptureCopy.Provider;

export function useDashboardCaptureCopy(): boolean {
  return useContext(DashboardCaptureCopy);
}
