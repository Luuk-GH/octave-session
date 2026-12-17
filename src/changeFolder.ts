// Change Octave's current folder from the Command Window's title bar: the folder of the open file, the workspace
// folders, the folder above, or any other. Runs cd in the Command Window, as if typed.
import * as path from 'path';
import * as vscode from 'vscode';
import { octaveLiteral } from './helpers';
import { SessionManager } from './session';

/** A folder for a view's title: its last two parts, where the difference is (`…\project\data`). */
export function shortFolder(folder: string | undefined): string | undefined {
  if (!folder) { return undefined; }
  const parts = folder.split(/[\\/]/).filter(Boolean);
  return parts.length <= 3 ? folder : `…${path.sep}${parts.slice(-2).join(path.sep)}`;
}

export async function changeFolder(session: SessionManager): Promise<void> {
  await session.start();
  const current = await session.currentFolder();
  const items: (vscode.QuickPickItem & { folder?: string })[] = [];
  const add = (label: string, folder: string) => {
    if (!same(folder, current) && !items.some(i => same(i.folder, folder))) { items.push({ label, description: folder, folder }); }
  };
  const file = vscode.window.activeTextEditor?.document.uri;
  if (file?.scheme === 'file') { add(`$(file) Folder of ${path.basename(file.fsPath)}`, path.dirname(file.fsPath)); }
  for (const f of vscode.workspace.workspaceFolders ?? []) { if (f.uri.scheme === 'file') { add(`$(root-folder) ${f.name}`, f.uri.fsPath); } }
  if (current && path.dirname(current) !== current) { add('$(arrow-up) Folder above', path.dirname(current)); }
  items.push({ label: '$(folder-opened) Browse…' });
  const pick = await vscode.window.showQuickPick(items, { title: 'Octave: Change Current Folder', placeHolder: current });
  if (!pick) { return; }
  const folder = pick.folder ?? (await vscode.window.showOpenDialog({
    canSelectFolders: true, canSelectFiles: false, openLabel: 'Change Folder', defaultUri: current ? vscode.Uri.file(current) : undefined,
  }))?.[0]?.fsPath;
  if (folder) { await session.execute(`cd(${octaveLiteral(folder.replace(/\\/g, '/'))})`); }
}

const same = (a: string | undefined, b: string | undefined) => !!a && !!b && path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase();
