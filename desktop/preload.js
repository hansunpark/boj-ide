"use strict";
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("boj", {
  isDesktop: true,
  embedProblem: (key, id) => ipcRenderer.invoke("boj:embedProblem", key, id),
  embedWeb: (key, url) => ipcRenderer.invoke("boj:embedWeb", key, url),
  webCommand: (key, cmd, arg) => ipcRenderer.invoke("boj:webCommand", key, cmd, arg),
  reloadEmbed: (key) => ipcRenderer.invoke("boj:reloadEmbed", key),
  layout: (list) => ipcRenderer.invoke("boj:layout", list),
  closeEmbed: (key) => ipcRenderer.invoke("boj:closeEmbed", key),
  openStatus: (pid) => ipcRenderer.invoke("boj:openStatus", pid),
  meta: (id) => ipcRenderer.invoke("boj:meta", id),
  user: (force) => ipcRenderer.invoke("boj:user", force),
  auth: () => ipcRenderer.invoke("boj:auth"),
  login: (which) => ipcRenderer.invoke("boj:login", which),
  logout: () => ipcRenderer.invoke("boj:logout"),
  submit: (args) => ipcRenderer.invoke("boj:submit", args),
  overlayBounds: (rect) => ipcRenderer.invoke("boj:overlayBounds", rect),
  closeOverlay: () => ipcRenderer.invoke("boj:closeOverlay"),
  openExternal: (url) => ipcRenderer.invoke("boj:openExternal", url),
  onEvent: (cb) => ipcRenderer.on("boj:event", (_e, ev) => cb(ev)),
});
