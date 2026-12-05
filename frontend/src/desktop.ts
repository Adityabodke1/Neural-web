// Bridge exposed by the Electron desktop shell (desktop/electron/preload.cjs).
// In a normal browser this is undefined and the web UI keeps working as-is.

export interface DesktopInfo {
  name: string;
  version: string;
  platform: string;
  arch: string;
  dataDir: string;
  backendUrl: string;
  isDesktop: boolean;
}

export interface NeuralDesktopApi {
  isDesktop: true;
  platform: string;
  info: () => Promise<DesktopInfo>;
  chooseFolder: (initial?: string) => Promise<string>;
  openDataFolder: () => Promise<string>;
  openExternal: (url: string) => Promise<boolean>;
  captureScreen: () => Promise<string>;
  winMinimize: () => Promise<void>;
  winToggleMaximize: () => Promise<boolean>;
  winClose: () => Promise<void>;
  winIsMaximized: () => Promise<boolean>;
}

declare global {
  interface Window {
    neural?: NeuralDesktopApi;
  }
}

export const desktop: NeuralDesktopApi | undefined =
  typeof window !== "undefined" ? window.neural : undefined;

export const isDesktop = Boolean(desktop?.isDesktop);
