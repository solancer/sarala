/**
 * Restore last session (Settings > Files > On startup).
 *
 * The desktop app keeps a small record of the workspace as it changes: the
 * sidebar folder, the file-backed tabs in order, the active one and the
 * selected sidebar tab. With "Restore last session" on, the first window
 * reopens them at launch. Only paths are kept: unsaved edits stay with
 * autosave and crash recovery (src/autosave.ts), and untitled tabs are left
 * to it too.
 *
 * The record is written whenever it changes, not at quit: Cmd+Q ends the
 * process without closing tabs one by one, so there is no reliable "last
 * moment" to save in.
 */
import { createMemo, createRoot, createSignal, on, createEffect } from "solid-js";
import {
  folderPath, openTabs, activeTabId, findTabByPath, switchTab,
  sidebarTab, setSidebarTab, SIDEBAR_TABS, type SidebarTab,
} from "./store";
import { getSetting, setSetting } from "./settings";
import { pathExists } from "./platform";
import { openFolderAt, openFileQuietly } from "./commands";

export type StartupMode = "blank" | "restore";

interface LastSession {
  folder: string | null;
  files: string[];
  active: string | null;
  sidebarTab: SidebarTab;
}

export const [startupMode, setStartupMode] = createSignal<StartupMode>("blank");

export function hydrateSessionSettings() {
  setStartupMode(getSetting<string>("startupMode", "blank") === "restore" ? "restore" : "blank");
}

export function chooseStartupMode(mode: StartupMode) {
  setStartupMode(mode);
  void setSetting("startupMode", mode);
}

let frozen = false;

/**
 * Stop recording for the rest of this window's life. Called when a window
 * closes after the unsaved-changes prompt, which removes tabs on the way out;
 * recording those removals would leave the next launch nothing to restore.
 */
export function freezeSessionRecording() {
  frozen = true;
}

/**
 * Record this window's session from now on. Only changes are written, not the
 * starting state, so a fresh window (File > New Window) doesn't wipe the
 * session of the one before it until it is actually used. Returns a disposer.
 */
export function trackSession(): () => void {
  return createRoot((dispose) => {
    const snapshot = createMemo(() => {
      const tabs = openTabs();
      const active = tabs.find((t) => t.id === activeTabId())?.filePath ?? null;
      const s: LastSession = {
        folder: folderPath(),
        files: tabs.map((t) => t.filePath).filter((p): p is string => !!p),
        active,
        sidebarTab: sidebarTab(),
      };
      return JSON.stringify(s);
    });
    createEffect(on(snapshot, (json) => {
      if (!frozen) void setSetting("lastSession", JSON.parse(json));
    }, { defer: true }));
    return dispose;
  });
}

function readLastSession(): LastSession | null {
  const raw = getSetting<Partial<LastSession> | null>("lastSession", null);
  if (!raw || typeof raw !== "object") return null;
  return {
    folder: typeof raw.folder === "string" ? raw.folder : null,
    files: Array.isArray(raw.files) ? raw.files.filter((p): p is string => typeof p === "string") : [],
    active: typeof raw.active === "string" ? raw.active : null,
    sidebarTab: (SIDEBAR_TABS as readonly unknown[]).includes(raw.sidebarTab)
      ? raw.sidebarTab as SidebarTab
      : "files",
  };
}

/**
 * Reopen the last session when the setting asks for it. Missing or
 * unreadable files and folders are skipped. `keepFocus` is a tab that should
 * stay selected afterwards (one crash recovery just brought back).
 */
export async function restoreLastSession(keepFocus?: number): Promise<void> {
  if (startupMode() !== "restore") return;
  const s = readLastSession();
  if (!s) return;
  if (s.folder && (await pathExists(s.folder))) {
    try { await openFolderAt(s.folder); } catch { /* unreadable: start without it */ }
  }
  // In order, so the tab strip comes back as it was.
  for (const path of s.files) {
    try { await openFileQuietly(path); } catch { /* skip it */ }
  }
  const focus = keepFocus ?? (s.active ? findTabByPath(s.active) : undefined);
  if (focus !== undefined && openTabs().some((t) => t.id === focus)) switchTab(focus);
  // The saved tab wins over Settings > Appearance > Sidebar opens on.
  if (s.files.length || s.folder) setSidebarTab(s.sidebarTab);
}
