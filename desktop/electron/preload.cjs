"use strict";

const { contextBridge, ipcRenderer } = require("electron");

/**
 * Minimal, explicit bridge. The renderer never gets Node.js or the filesystem:
 * only these four capabilities.
 */
contextBridge.exposeInMainWorld("neural", {
  isDesktop: true,
  platform: process.platform,
  info: () => ipcRenderer.invoke("app:info"),
  chooseFolder: (initial) => ipcRenderer.invoke("dialog:chooseFolder", initial || ""),
  openDataFolder: () => ipcRenderer.invoke("app:openDataFolder"),
  openExternal: (url) => ipcRenderer.invoke("shell:openExternal", url),
  captureScreen: () => ipcRenderer.invoke("media:captureScreen"),
  winMinimize: () => ipcRenderer.invoke("win:minimize"),
  winToggleMaximize: () => ipcRenderer.invoke("win:toggleMaximize"),
  winClose: () => ipcRenderer.invoke("win:close"),
  winIsMaximized: () => ipcRenderer.invoke("win:isMaximized"),
});
