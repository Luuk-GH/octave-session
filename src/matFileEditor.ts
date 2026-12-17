// What VS Code opens for a .mat file. Dragged into the editor area or double-clicked in the Explorer (as in MATLAB's
// Current Folder browser), it is loaded into Octave and the tab closes. A single click only previews a file, and loading
// would overwrite variables, so that shows a page with a Load button. This is the way to load by dragging from VS Code's
// own Explorer: [traced, VS Code 1.150] its drags never reach the Command Window webview, with or without Shift.
import * as path from 'path';
import * as vscode from 'vscode';
import { loadMatFiles } from './loadMat';
import { SessionManager } from './session';

export const MAT_EDITOR = 'octave.matFile';

const isMatTab = (t: vscode.Tab) => t.input instanceof vscode.TabInputCustom && t.input.viewType === MAT_EDITOR && t.input.uri.scheme === 'file';
/** Opened to stay, not as a preview. With previews off a single click does that too, so then nothing loads by itself. */
const opened = (t: vscode.Tab) => isMatTab(t) && !t.isPreview
  && vscode.workspace.getConfiguration('workbench.editor').get<boolean>('enablePreview', true);

export function registerMatFileEditor(session: SessionManager): vscode.Disposable {
  const load = async (uri: vscode.Uri, tabs: vscode.Tab[]) => {
    try { await session.show(true); } catch { return; }   // Octave did not start (said so): the page stays, with its button
    loadMatFiles(session, [uri]);
    await vscode.window.tabGroups.close(tabs, true);
  };
  // Once per opened tab: after a failed try (Octave did not start) only the button loads, not a later switch to the tab.
  const tried = new Set<string>();
  const check = (tabs: readonly vscode.Tab[]) => {
    for (const t of tabs.filter(opened)) {
      const uri = (t.input as vscode.TabInputCustom).uri;
      if (tried.has(uri.toString())) { continue; }
      tried.add(uri.toString());
      void load(uri, [t]);
    }
  };
  const tabsOf = (uri: vscode.Uri) => vscode.window.tabGroups.all.flatMap(g => g.tabs)
    .filter(t => isMatTab(t) && (t.input as vscode.TabInputCustom).uri.toString() === uri.toString());

  const provider: vscode.CustomReadonlyEditorProvider = {
    openCustomDocument: uri => ({ uri, dispose: () => undefined }),
    resolveCustomEditor: (doc, panel) => {
      panel.webview.options = { enableScripts: true };
      panel.webview.html = page(path.basename(doc.uri.fsPath), doc.uri.scheme === 'file');
      panel.webview.onDidReceiveMessage(() => load(doc.uri, tabsOf(doc.uri)));
      check(tabsOf(doc.uri));   // opening this file may be what started the extension: no tab event then
    },
  };
  return vscode.Disposable.from(
    vscode.window.registerCustomEditorProvider(MAT_EDITOR, provider, { supportsMultipleEditorsPerDocument: true }),
    vscode.window.tabGroups.onDidChangeTabs(e => {
      for (const t of e.closed.filter(isMatTab)) { tried.delete((t.input as vscode.TabInputCustom).uri.toString()); }
      check([...e.opened, ...e.changed]);
    }));
}

function page(name: string, canLoad: boolean): string {
  const nonce = Math.random().toString(36).slice(2);
  const text = name.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
  body { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; height: 90vh; text-align: center; }
  h1 { font-size: 1.3em; font-weight: 600; margin: 0; }
  p { color: var(--vscode-descriptionForeground); margin: 0; max-width: 32em; line-height: 1.5; }
  button { font: inherit; color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: 0; border-radius: 2px; padding: 6px 14px; cursor: pointer; }
  button:hover { background: var(--vscode-button-hoverBackground); }
</style></head><body>
<h1>${text}</h1>
${canLoad ? `<button id="load">Load into Octave</button>
<p>Double-click the file in the Explorer, or drag it into the editor area, to load it directly.</p>
<script nonce="${nonce}">const vscode = acquireVsCodeApi(); document.getElementById('load').onclick = () => vscode.postMessage('load');</script>` : '<p>Octave data file</p>'}
</body></html>`;
}
