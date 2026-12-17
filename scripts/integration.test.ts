// End-to-end test inside a real Extension Development Host. Run: npm run test:integration
// (Starts a separate VS Code instance with its own user-data-dir, so a running VS Code is not affected.)
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import type { OctaveExtensionApi } from '../src/extension';

const EOL = '\n';
const fwd = (p: string) => p.split(path.sep).join('/');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const results: string[] = [];
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (!ok) { failures++; }
  const line = `${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`;
  results.push(line);
  console.log(line);
}
/** A measurement, not a check (kept in the result file). */
function log(line: string): void {
  results.push(`INFO  ${line}`);
  console.log(line);
}
function timeout<T>(p: Promise<T>, ms: number): Promise<T | 'timeout'> {
  return Promise.race([p, sleep(ms).then(() => 'timeout' as const)]);
}

export async function run(): Promise<void> {
  const resultFile = process.env.OCTAVE_IT_RESULT ?? path.join(os.tmpdir(), 'octave-it-result.txt');
  try {
    const ext = vscode.extensions.all.find(e => e.packageJSON?.name === 'octave-session')!;
    const api = (await ext.activate()) as OctaveExtensionApi;
    const testDir = vscode.workspace.workspaceFolders![0].uri.fsPath;
    // Most checks below drive the raw terminal; the HTML Command Window has its own block near the end.
    const cfg = vscode.workspace.getConfiguration('octave');
    await cfg.update('commandWindow.view', 'terminal', vscode.ConfigurationTarget.Global);
    const probeFile = path.join(os.tmpdir(), `octave-it-probe-${process.pid}.txt`).replace(/\\/g, '/');
    const probe = async (expr: string): Promise<string> => {
      fs.rmSync(probeFile, { force: true });
      await api.session.execute(`__f = fopen("${probeFile}", "w"); fprintf(__f, "%s", num2str(${expr})); fclose(__f); clear __f`);
      return fs.existsSync(probeFile) ? fs.readFileSync(probeFile, 'utf8') : '<no probe file>';
    };

    // F5 on a file that Octave does not find by name asks; parityTests answers it in other ways.
    api.dialogs.warning = async (_t, ...b) => b.find(x => x === 'Add to Path') ?? b[0];
    if (process.env.OCTAVE_IT_ONLY === 'parity') {  // quick runs: sections, F5 question, queue, folder, .mat files, input
      await api.session.start();
      await parityTests(api, probe);
      return;
    }
    if (process.env.OCTAVE_IT_ONLY === 'format') {  // quick runs: formatting and syntax diagnostics only
      await api.session.start();
      await formatAndDiagnosticsTests(api, probe);
      return;
    }
    if (process.env.OCTAVE_IT_ONLY === 'viewer') {  // quick runs while working on the variable viewer
      await api.session.start();
      await variableViewerTests(api, testDir);
      return;
    }

    const demo = await vscode.window.showTextDocument(vscode.Uri.file(path.join(testDir, 'sections_demo.m')));
    check('language id is octave', demo.document.languageId === 'octave', demo.document.languageId);

    // Run File
    await timeout(Promise.resolve(vscode.commands.executeCommand('octave.runFile')), 60000);
    check('Run File: script ran in base workspace', (await probe('[a b total]')) === '1  2  3', await probe('[a b total]'));

    // Run Section (cursor in the loop section, with b changed beforehand)
    await api.session.execute('clear all; b = 4;');
    demo.selection = new vscode.Selection(10, 0, 10, 0);
    await vscode.commands.executeCommand('octave.runSection');
    check('Run Section: only the cursor section ran', (await probe('total')) === '10', await probe('total'));
    check('Run Section: earlier sections not run', (await probe('exist("a")')) === '0');


    // Run Section and Advance, section navigation (sections_demo.m: markers on lines 4, 8, 15; 0-based 3, 7, 14)
    await api.session.execute('clear all; a = 1;');
    demo.selection = new vscode.Selection(4, 0, 4, 0);
    await vscode.commands.executeCommand('octave.runSectionAndAdvance');
    check('Run Section and Advance: section ran', (await probe('b')) === '2', await probe('b'));
    check('Run Section and Advance: cursor on the next section', demo.selection.active.line === 7 && demo.selection.active.character === 0, String(demo.selection.active.line));
    check('Run Section and Advance: next section not run yet', (await probe('exist("total")')) === '0');
    demo.selection = new vscode.Selection(16, 0, 16, 0);
    await api.session.execute('clear x');
    await vscode.commands.executeCommand('octave.runSectionAndAdvance');
    check('Run Section and Advance: last section runs, cursor stays', (await probe('exist("x")')) === '1' && demo.selection.active.line === 16, `${demo.selection.active.line}`);
    demo.selection = new vscode.Selection(0, 0, 0, 0);
    const gotoLines: number[] = [];
    for (const c of ['octave.nextSection', 'octave.nextSection', 'octave.nextSection', 'octave.previousSection', 'octave.previousSection', 'octave.previousSection', 'octave.previousSection']) {
      await vscode.commands.executeCommand(c);
      gotoLines.push(demo.selection.active.line);
    }
    check('section navigation: next/previous', JSON.stringify(gotoLines) === '[3,7,14,7,3,0,0]', JSON.stringify(gotoLines));

    // Explorer folder commands (paths with an apostrophe test the quoting)
    const dirA = path.join(fs.realpathSync.native(os.tmpdir()), `octave-it-dir-${process.pid}`, "it o'dir");
    const dirSub = path.join(dirA, 'sub');
    fs.mkdirSync(dirSub, { recursive: true });
    fs.writeFileSync(path.join(dirA, 'zz_itfn_a.m'), 'function r = zz_itfn_a()' + EOL + ' r = 1;' + EOL + 'end' + EOL);
    fs.writeFileSync(path.join(dirSub, 'zz_itfn_b.m'), 'function r = zz_itfn_b()' + EOL + ' r = 2;' + EOL + 'end' + EOL);
    await vscode.commands.executeCommand('octave.addFolderToPath', vscode.Uri.file(dirA));
    check('Explorer: Add Folder to Octave Path', (await probe('exist("zz_itfn_a")')) === '2' && (await probe('exist("zz_itfn_b")')) === '0');
    await vscode.commands.executeCommand('octave.addFolderAndSubfoldersToPath', vscode.Uri.file(dirA));
    check('Explorer: Add Folder and Subfolders', (await probe('exist("zz_itfn_b")')) === '2');
    await vscode.commands.executeCommand('octave.cdToFolder', vscode.Uri.file(dirSub));
    check('Explorer: Change Current Folder Here', fwd(await probe('pwd()')).toLowerCase() === fwd(dirSub).toLowerCase(), await probe('pwd()'));
    await api.session.execute(`cd("${fwd(testDir)}"); rmpath(genpath("${fwd(dirA)}"))`);
    fs.rmSync(path.dirname(dirA), { recursive: true, force: true });

    // Run Selection: single line
    await api.session.execute('a = 10;');
    demo.selection = new vscode.Selection(4, 0, 4, 10); // "b = a + 1;"
    await vscode.commands.executeCommand('octave.runSelection');
    check('Run Selection: single line', (await probe('b')) === '11', await probe('b'));

    // Run Selection: no selection -> current line
    demo.selection = new vscode.Selection(1, 3, 1, 3); // "a = 1;"
    await vscode.commands.executeCommand('octave.runSelection');
    check('Run Selection: current line when nothing selected', (await probe('a')) === '1', await probe('a'));

    // Run Selection: multi-line (goes through a temp script)
    await api.session.execute('b = 3;');
    demo.selection = new vscode.Selection(8, 0, 12, 0); // total = 0; for ... end
    await vscode.commands.executeCommand('octave.runSelection');
    check('Run Selection: multi-line block', (await probe('total')) === '6', await probe('total'));

    // Errors don't kill the session
    await vscode.window.showTextDocument(vscode.Uri.file(path.join(testDir, 'error_demo.m')));
    await vscode.commands.executeCommand('octave.runFile');
    check('session survives a script error', (await probe('1+1')) === '2');
    const hist = ((api.commandWindow as any).history as string[] | undefined) ?? [];
    check('Run File adds the script name to the command history', hist[hist.length - 1] === 'error_demo', JSON.stringify(hist.slice(-3)));

    // A figure's close button (WM_CLOSE to its window) closes it while Octave waits for a command.
    await api.session.execute('figure(1); plot(1:10); drawnow;');
    await sleep(1500);
    const pid = (api.session as any).proc?.pid as number | undefined;
    const ps = `Add-Type 'using System; using System.Runtime.InteropServices; public class W { [DllImport("user32.dll")] public static extern IntPtr PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l); }';`
      + ` $h = (Get-Process -Id ${pid}).MainWindowHandle; if ($h -ne 0) { [W]::PostMessage($h, 0x10, 0, 0) | Out-Null; 'sent' }`;
    const sent = pid ? require('child_process').execFileSync('powershell', ['-NoProfile', '-Command', ps]).toString().trim() : '';
    await sleep(1500);   // no command in between: the extension must process the figure's events by itself
    check('figure close button closes the figure', (await probe('numel(allchild(0))')) === '0', `${sent} pid=${pid}`);

    // Interrupt inside a real extension host
    await vscode.window.showTextDocument(vscode.Uri.file(path.join(testDir, 'long_loop.m')));
    const running = Promise.resolve(vscode.commands.executeCommand('octave.runFile'));
    await sleep(2500);
    const t0 = Date.now();
    await vscode.commands.executeCommand('octave.interrupt');
    const r = await timeout(running, 10000);
    check('interrupt stops a running script', r !== 'timeout', `${Date.now() - t0} ms`);
    check('workspace kept after interrupt', Number(await probe('n')) > 0, await probe('n'));

    // ---------------- Debugger ----------------
    const events: { event: string; body?: any }[] = [];
    vscode.debug.registerDebugAdapterTrackerFactory('octave', {
      createDebugAdapterTracker: () => ({ onDidSendMessage: (m: any) => { if (m.type === 'event') { events.push(m); } } }),
    });
    const waitFor = async <T>(fn: () => T | undefined | false, ms = 20000): Promise<T | undefined> => {
      const end = Date.now() + ms;
      while (Date.now() < end) { const v = fn(); if (v) { return v; } await sleep(100); }
      return undefined;
    };
    const waitForAsync = async <T>(fn: () => Promise<T | undefined>, ms = 20000): Promise<T | undefined> => {
      const end = Date.now() + ms;
      while (Date.now() < end) { const v = await fn(); if (v) { return v; } await sleep(200); }
      return undefined;
    };
    const stoppedAfter = (n: number) => waitFor(() => events.slice(n).find(e => e.event === 'stopped'));
    const demoUri = vscode.Uri.file(path.join(testDir, 'debug_demo.m'));
    const helperUri = vscode.Uri.file(path.join(testDir, 'debug_helper.m'));
    const bp = (uri: vscode.Uri, line: number) => new vscode.SourceBreakpoint(new vscode.Location(uri, new vscode.Position(line - 1, 0)));
    await api.session.execute('clear all');
    vscode.debug.addBreakpoints([bp(demoUri, 3), bp(helperUri, 4)]);
    await sleep(1000);

    // Run File stops at a breakpoint and a debug session attaches by itself
    await vscode.window.showTextDocument(demoUri);
    let n = events.length;
    void vscode.commands.executeCommand('octave.runFile');
    let ev = await stoppedAfter(n);
    const ds = await waitFor(() => vscode.debug.activeDebugSession?.type === 'octave' && vscode.debug.activeDebugSession);
    check('debugger: Run File stops at a breakpoint and attaches', !!ev && !!ds, JSON.stringify(ev));
    check('debugger: stop reason is breakpoint', ev?.body?.reason === 'breakpoint', ev?.body?.reason);
    if (ds) {
      let st = await ds.customRequest('stackTrace', { threadId: 1 });
      check('debugger: top frame is debug_demo line 3', st.stackFrames[0]?.name === 'debug_demo' && st.stackFrames[0]?.line === 3
        && /debug_demo\.m$/.test(st.stackFrames[0]?.source?.path ?? ''), JSON.stringify(st.stackFrames[0]));
      check('debugger: helper frames are hidden', !st.stackFrames.some((f: any) => f.name.startsWith('__vsc_')), st.stackFrames.map((f: any) => f.name).join(','));

      n = events.length;
      await ds.customRequest('next', { threadId: 1 });
      ev = await stoppedAfter(n);
      st = await ds.customRequest('stackTrace', { threadId: 1 });
      check('debugger: step over', ev?.body?.reason === 'step' && st.stackFrames[0]?.line === 4, `${ev?.body?.reason} line ${st.stackFrames[0]?.line}`);

      n = events.length;
      await ds.customRequest('continue', { threadId: 1 });
      ev = await stoppedAfter(n);
      st = await ds.customRequest('stackTrace', { threadId: 1 });
      const [top, caller] = st.stackFrames;
      check('debugger: continue stops in the function', top?.name === 'debug_helper' && top?.line === 4 && caller?.name === 'debug_demo' && caller?.line === 7,
        st.stackFrames.map((f: any) => `${f.name}:${f.line}`).join(','));

      const vars = async (frameId: number) => {
        const sc = await ds.customRequest('scopes', { frameId });
        return (await ds.customRequest('variables', { variablesReference: sc.scopes[0].variablesReference })).variables as any[];
      };
      const local = await vars(top.id);
      check('debugger: function variables', ['m', 'scale', 'x'].every(v => local.some(x => x.name === v)), local.map(v => `${v.name}=${v.value}`).join(' '));
      const outer = await vars(caller.id);
      const s = outer.find(v => v.name === 's');
      check('debugger: caller frame variables', !!s && outer.some(v => v.name === 'b' && v.value === '[1 2 3;4 5 6]'), outer.map(v => `${v.name}=${v.value}`).join(' '));
      const kids = s ? (await ds.customRequest('variables', { variablesReference: s.variablesReference })).variables as any[] : [];
      check('debugger: struct fields expand', kids.some(k => k.name === 'value' && k.value === '42'), kids.map(k => `${k.name}=${k.value}`).join(' '));
      const local2 = await vars(top.id);  // switch back to the top frame
      check('debugger: switching frames back', local2.some(v => v.name === 'scale'), local2.map(v => v.name).join(','));

      const hover = await ds.customRequest('evaluate', { expression: 'scale', frameId: top.id, context: 'hover' });
      check('debugger: hover', hover.result === '2', JSON.stringify(hover));
      const watch = await ds.customRequest('evaluate', { expression: 'm(2,3)', frameId: top.id, context: 'watch' });
      check('debugger: watch expression', watch.result === '6', JSON.stringify(watch));
      const repl = await ds.customRequest('evaluate', { expression: 'scale * 3', frameId: top.id, context: 'repl' });
      check('debugger: debug console evaluates in the frame', /ans = 6/.test(repl.result), JSON.stringify(repl));
      const sc = await ds.customRequest('scopes', { frameId: top.id });
      await ds.customRequest('variables', { variablesReference: sc.scopes[0].variablesReference });
      const set = await ds.customRequest('setVariable', { variablesReference: sc.scopes[0].variablesReference, name: 'scale', value: '5' });
      check('debugger: set variable', set.value === '5', JSON.stringify(set));

      const ended = new Promise<void>(res => { const d = vscode.debug.onDidTerminateDebugSession(() => { d.dispose(); res(); }); });
      await ds.customRequest('continue', { threadId: 1 });
      check('debugger: session ends when the program finishes', (await timeout(ended, 15000)) !== 'timeout');
      check('debugger: changed variable was used', (await probe('total')) === '105', await probe('total'));
    }

    // Launch configuration (F5 from Run and Debug), then Stop
    vscode.debug.removeBreakpoints(vscode.debug.breakpoints.filter(b => (b as vscode.SourceBreakpoint).location?.uri.fsPath === demoUri.fsPath));
    await sleep(500);
    n = events.length;
    const started = await vscode.debug.startDebugging(vscode.workspace.workspaceFolders![0],
      { type: 'octave', request: 'launch', name: 'it', program: demoUri.fsPath });
    ev = await stoppedAfter(n);
    const ds2 = vscode.debug.activeDebugSession;
    const st2 = ds2 ? await ds2.customRequest('stackTrace', { threadId: 1 }) : undefined;
    check('debugger: launch stops in the function breakpoint', started && st2?.stackFrames[0]?.name === 'debug_helper', JSON.stringify(st2?.stackFrames[0]));
    if (ds2) {
      const ended = new Promise<void>(res => { const d = vscode.debug.onDidTerminateDebugSession(() => { d.dispose(); res(); }); });
      await vscode.debug.stopDebugging(ds2);
      await timeout(ended, 10000);
      await waitFor(() => api.session.state === 'idle', 5000);
      check('debugger: Stop quits debugging (dbquit)', api.session.state === 'idle', api.session.state);    }

    // Stepping past the last line ends the run instead of stopping in the Run File helper
    vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
    vscode.debug.addBreakpoints([bp(demoUri, 12)]);
    await sleep(500);
    await vscode.window.showTextDocument(demoUri);
    n = events.length;
    void vscode.commands.executeCommand('octave.runFile');
    await stoppedAfter(n);
    const ds3 = await waitFor(() => vscode.debug.activeDebugSession?.type === 'octave' && vscode.debug.activeDebugSession);
    if (ds3) {
      const ended = new Promise<void>(res => { const d = vscode.debug.onDidTerminateDebugSession(() => { d.dispose(); res(); }); });
      for (let i = 0; i < 3 && vscode.debug.activeDebugSession === ds3; i++) {
        n = events.length;
        try { await ds3.customRequest('next', { threadId: 1 }); } catch { break; }  // session already gone
        const e = await waitFor(() => events.slice(n).find(x => x.event === 'stopped' || x.event === 'terminated'), 5000);
        if (e?.event === 'terminated') { break; }
      }
      const done = await timeout(ended, 10000);
      check('debugger: stepping off the end finishes the run', done !== 'timeout' && api.session.state === 'idle',
        `${done} ${api.session.state}; stopped in: ${events.slice(n).filter(e => e.event === 'stopped').length}`);
    } else {
      check('debugger: stepping off the end finishes the run', false, 'no debug session');
    }

    // Without breakpoints Run File just runs
    vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
    await sleep(500);
    n = events.length;
    await vscode.window.showTextDocument(demoUri);
    await timeout(Promise.resolve(vscode.commands.executeCommand('octave.runFile')), 30000);
    check('debugger: no stop without breakpoints', !events.slice(n).some(e => e.event === 'stopped') && (await probe('total')) === '42', await probe('total'));

    // Run to Cursor: VS Code adds a temporary breakpoint (setBreakpoints while stopped), continues, then removes it
    vscode.debug.addBreakpoints([bp(demoUri, 3)]);
    await sleep(1000);
    const rtcEditor = await vscode.window.showTextDocument(demoUri);
    n = events.length;
    void vscode.commands.executeCommand('octave.runFile');
    ev = await stoppedAfter(n);
    check('run to cursor: first stop at the breakpoint', !!ev && ev.body?.reason === 'breakpoint');
    const rtcDs = await waitFor(() => vscode.debug.activeDebugSession?.type === 'octave' && vscode.debug.activeDebugSession);
    if (rtcDs) {
      rtcEditor.selection = new vscode.Selection(9, 0, 9, 0);   // "a = a + k;" in the loop (line 10)
      n = events.length;
      await vscode.commands.executeCommand('editor.debug.action.runToCursor');
      ev = await stoppedAfter(n);
      const st = await rtcDs.customRequest('stackTrace', { threadId: 1 });
      check('run to cursor: stops at the cursor line', !!ev && st.stackFrames[0]?.name === 'debug_demo' && st.stackFrames[0]?.line === 10, `${JSON.stringify(ev?.body)} ${JSON.stringify(st.stackFrames[0])}`);
      check('run to cursor: a = 1 so far', (await probe('a')) === '1', await probe('a'));
      await sleep(1000);
      check('run to cursor: temporary breakpoint removed', !api.session.breakpoints.has(demoUri.fsPath, 10) && api.session.breakpoints.has(demoUri.fsPath, 3));
      // Continue must now run to the end instead of stopping in the loop again
      const rtcEnded = new Promise<void>(res => { const d = vscode.debug.onDidTerminateDebugSession(() => { d.dispose(); res(); }); });
      n = events.length;
      await rtcDs.customRequest('continue', { threadId: 1 });
      check('run to cursor: continue finishes the run', (await timeout(rtcEnded, 15000)) !== 'timeout' && !events.slice(n).some(e => e.event === 'stopped'));
    } else {
      check('run to cursor: debug session attached', false);
    }
    vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
    await waitFor(() => api.session.state === 'idle', 8000);

    // An edited and saved file runs its new content right away
    const staleUri = vscode.Uri.file(path.join(testDir, 'it_stale_tmp.m'));
    fs.writeFileSync(staleUri.fsPath, 'stale_v = 1;\n');
    const staleDoc = await vscode.window.showTextDocument(staleUri);
    await vscode.commands.executeCommand('octave.runFile');
    await staleDoc.edit(e => e.replace(new vscode.Range(0, 0, 1, 0), 'stale_v = 2;\n'));
    await vscode.commands.executeCommand('octave.runFile');
    check('edited file runs its new content immediately', (await probe('stale_v')) === '2', await probe('stale_v'));
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    fs.rmSync(staleUri.fsPath, { force: true });

    // ---------------- Language features ----------------
    const secUri = vscode.Uri.file(path.join(testDir, 'sections_demo.m'));
    const syms = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', secUri);
    check('outline: %% sections', JSON.stringify(syms?.map(s => s.name)) === '["Second section","Third section: a loop","Plot"]',
      JSON.stringify(syms?.map(s => s.name)));
    const folds = await vscode.commands.executeCommand<vscode.FoldingRange[]>('vscode.executeFoldingRangeProvider', secUri);
    const has = (s: number, e: number) => folds?.some(f => f.start === s && f.end === e);
    check('folding: for loop and sections', !!has(9, 10) && !!has(3, 5) && !!has(7, 12), JSON.stringify(folds?.map(f => [f.start, f.end])));
    const helperSyms = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', helperUri);
    check('outline: functions with signatures', helperSyms?.length === 2 && helperSyms[0].name === 'debug_helper'
      && helperSyms[0].detail === 'out = debug_helper(x, m)' && helperSyms[1].name === 'inner',
      JSON.stringify(helperSyms?.map(s => [s.name, s.detail])));

    // ---------------- Completion and signature help ----------------
    const compUri = vscode.Uri.file(path.join(testDir, 'it_complete_tmp.m'));
    const compLines = [
      'x = linsp',                       // 0
      'v = my_test_',                    // 1
      'y = my_test_struct.al',           // 2
      'z = zeros(3, ',                   // 3
      'w = local_fn(1, ',                // 4
      'q = debug_helper(',               // 5
      'u = loc',                         // 6
      "disp('linsp",                     // 7  inside a string
      'function r = local_fn(a, b)',     // 8
      '  r = a + b;',                    // 9
      'end',                             // 10
    ];
    fs.writeFileSync(compUri.fsPath, compLines.join('\n') + '\n');
    await vscode.window.showTextDocument(compUri);
    await api.session.execute('my_test_var = 1; my_test_struct.alpha = 2;');
    const complete = async (line: number) => {
      const list = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider',
        compUri, new vscode.Position(line, compLines[line].length));
      return list?.items ?? [];
    };
    const find = (items: vscode.CompletionItem[], label: string) => items.find(i => (typeof i.label === 'string' ? i.label : i.label.label) === label);
    let items = await complete(0);
    check('completion: Octave functions', find(items, 'linspace')?.kind === vscode.CompletionItemKind.Function, `${items.length} items`);
    items = await complete(1);
    check('completion: workspace variables', find(items, 'my_test_var')?.kind === vscode.CompletionItemKind.Variable
      && !!find(items, 'my_test_struct'), items.map(i => i.label).join(','));
    items = await complete(2);
    check('completion: struct fields', find(items, 'alpha')?.kind === vscode.CompletionItemKind.Field, items.map(i => i.label).join(','));
    items = await complete(6);
    check('completion: functions in this file', find(items, 'local_fn')?.detail === 'r = local_fn(a, b)', JSON.stringify(find(items, 'local_fn')?.detail));
    items = await complete(7);
    check('completion: nothing from Octave inside strings', !find(items, 'linspace') || find(items, 'linspace')?.kind === vscode.CompletionItemKind.Text);

    const sigAt = async (line: number) => vscode.commands.executeCommand<vscode.SignatureHelp>('vscode.executeSignatureHelpProvider',
      compUri, new vscode.Position(line, compLines[line].length), compLines[line].endsWith(', ') ? ',' : '(');
    let sh = await sigAt(3);
    const shLabel = (h?: vscode.SignatureHelp) => h?.signatures[h.activeSignature]?.label;
    check('signature help: Octave function (zeros)', /zeros \(m, n/.test(shLabel(sh) ?? '') && sh?.activeParameter === 1,
      `${shLabel(sh)} param ${sh?.activeParameter} of ${sh?.signatures.length} forms`);
    sh = await sigAt(4);
    check('signature help: function in this file', shLabel(sh) === 'r = local_fn(a, b)' && sh?.activeParameter === 1, `${shLabel(sh)} ${sh?.activeParameter}`);
    sh = await sigAt(5);
    check('signature help: function file on the path', shLabel(sh) === 'out = debug_helper(x, m)' && sh?.activeParameter === 0, `${shLabel(sh)} ${sh?.activeParameter}`);

    // While a script runs, completion falls back to the cached list
    await vscode.window.showTextDocument(vscode.Uri.file(path.join(testDir, 'long_loop.m')));
    const busyRun = Promise.resolve(vscode.commands.executeCommand('octave.runFile'));
    await waitFor(() => api.session.state === 'busy', 5000);
    const t1 = Date.now();
    items = await complete(0);
    check('completion while Octave is busy: cached functions, no wait', !!find(items, 'linspace') && Date.now() - t1 < 1000,
      `${Date.now() - t1} ms, ${items.length} items, state ${api.session.state}`);
    await vscode.commands.executeCommand('octave.interrupt');
    await timeout(busyRun, 10000);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    fs.rmSync(compUri.fsPath, { force: true });

    // ---------------- Command Window Tab completion ----------------
    await api.session.execute('zz_tabtest_value = 7; zz_s.alpha_field = 3; zz_other = 1;');
    const octTerm = vscode.window.terminals.find(t => t.name === 'Octave');
    if (octTerm) {
      octTerm.sendText('zz_r1 = zz_tabt\t', false);   // unique variable
      await sleep(1000);
      octTerm.sendText(' + 1;\r', false);
      await sleep(1000);
      check('terminal Tab: completes a variable', (await probe('zz_r1')) === '8', await probe('zz_r1'));
      octTerm.sendText('zz_r2 = zz_s.alp\t', false);  // struct field
      await sleep(1000);
      octTerm.sendText(' * 2;\r', false);
      await sleep(1000);
      check('terminal Tab: completes a struct field', (await probe('zz_r2')) === '6', await probe('zz_r2'));
      octTerm.sendText('zz_r3 = zz_\t', false);       // several matches: nothing inserted, list shown
      await sleep(1000);
      octTerm.sendText('other;\r', false);
      await sleep(1000);
      check('terminal Tab: ambiguous prefix inserts nothing', (await probe('zz_r3')) === '1', await probe('zz_r3'));

      octTerm.show();
      octTerm.sendText('\x0c', false);                // Ctrl+L: clear the screen for the screenshot
      await sleep(300);
      octTerm.sendText('zz_r4 = linspa\t', false);    // function on the path
      await sleep(1000);
      octTerm.sendText('(0, 1, 3);\r', false);
      await sleep(1000);
      check('terminal Tab: completes a function', (await probe('numel(zz_r4)')) === '3', await probe('numel(zz_r4)'));
      octTerm.sendText('zz_\t', false);               // list of candidates
      await sleep(1000);
      check('terminal Tab: lists candidates', /zz_other\s+zz_r1/.test(api.session.terminalText()));
      octTerm.sendText('\x15', false);                // Ctrl+U: clear the input line
      octTerm.sendText('z = zeros(3, \t', false);     // usage of an Octave function
      await sleep(1500);
      check('terminal Tab in a call: Octave usage', api.session.terminalText().includes('x = zeros (m, n, ...)'),
        JSON.stringify(api.session.terminalText().slice(-400)));
      octTerm.sendText('\x15', false);
      octTerm.sendText('debug_helper(\t', false);     // usage of your own function
      await sleep(1500);
      check('terminal Tab in a call: own function usage', api.session.terminalText().includes('out = debug_helper(x, m)'),
        JSON.stringify(api.session.terminalText().slice(-300)));
      octTerm.sendText('\x15', false);
      const sCount = (await api.session.completeNames('s'))?.length ?? 0;
      octTerm.sendText('s\t', false);                 // many candidates: asks first
      await sleep(1500);
      const asked = api.session.terminalText().includes(`Display all ${sCount} possibilities? (y or n)`);
      check('terminal Tab: asks before listing many candidates', sCount <= 100 || asked, `${sCount} candidates`);
      octTerm.sendText('n', false);
      await sleep(300);
      octTerm.sendText('\x15', false);
      await sleep(500);
      const shot = process.env.OCTAVE_IT_SHOT;
      if (shot) {
        try {
          require('child_process').execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
            path.join(testDir, '..', 'scripts', 'capture-window.ps1'), '-Title', 'Extension Development Host', '-Out', shot], { windowsHide: true });
        } catch (e) { console.log('screenshot failed', e); }
      }
    } else {
      check('terminal Tab completion', false, 'no Octave terminal');
    }

    // ---------------- edit / open ----------------
    {
      const active = () => vscode.window.activeTextEditor?.document;
      const opened = async (cmd: string, test: (d: vscode.TextDocument) => boolean) => {
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        await api.session.execute(cmd);
        return waitFor(() => { const d = active(); return d && test(d) ? d : undefined; }, 10000);
      };
      const base = (d?: vscode.TextDocument) => d ? path.basename(d.uri.fsPath).toLowerCase() : '';
      let d = await opened('edit debug_helper', x => base(x) === 'debug_helper.m');
      check('edit NAME opens the function file', !!d, base(active()));
      d = await opened('open debug_demo', x => base(x) === 'debug_demo.m');
      check('open NAME (no .m) opens the script in the editor', !!d, base(active()));
      d = await opened('open("sections_demo.m")', x => base(x) === 'sections_demo.m');
      check('open FILE.m opens it in the editor', !!d, base(active()));
      d = await opened('edit strsplit', x => base(x) === 'strsplit.m');
      check('edit opens Octave library functions', !!d, base(active()));
      const newFile = path.join(testDir, 'zz_it_new_file.m');
      fs.rmSync(newFile, { force: true });
      d = await opened('edit zz_it_new_file', x => base(x) === 'zz_it_new_file.m');
      check('edit NEWNAME creates NAME.m in the current folder and opens it', !!d && fs.existsSync(newFile));
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      fs.rmSync(newFile, { force: true });
      d = await opened('edit', x => x.isUntitled && x.languageId === 'octave');
      check('edit without arguments opens an untitled Octave file', !!d, active()?.uri.toString());
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await api.session.execute('edit zeros');
      await sleep(500);
      check('edit of a built-in reports an error', /built-in or compiled function/.test(api.session.terminalText())
        && !active(), JSON.stringify(api.session.terminalText().slice(-200)));
      const mat = path.join(os.tmpdir(), `octave-it-${process.pid}.mat`).replace(/\\/g, '/');
      await api.session.execute(`zz_mat_value = 123; save("${mat}", "zz_mat_value"); clear zz_mat_value; open("${mat}")`);
      check('open FILE.mat still loads it (Octave\'s own open)', (await probe('zz_mat_value')) === '123', await probe('zz_mat_value'));
      await api.session.execute('clear zz_mat_value');
      fs.rmSync(mat, { force: true });
      check('no record characters reach the Command Window', !/[\x1d\x1e\x1f]/.test(api.session.terminalText()));
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    }

    // ---------------- Workspace view ----------------
    {
      await vscode.commands.executeCommand('octave.workspace.focus');
      await api.session.execute('clear all; ws_num = 42; ws_mat = magic(3); ws_s.alpha = 1; ws_s.beta = "hi"; ws_c = {1, "two"};');
      const roots = await waitForAsync(async () => {
        const r = await api.workspace.getChildren();
        return r.some((v: any) => v.name === 'ws_c') ? r : undefined;
      }, 10000) as any[] | undefined;
      const byName = (n: string) => roots?.find(v => v.name === n);
      check('workspace view: lists variables', !!roots && ['ws_num', 'ws_mat', 'ws_s', 'ws_c'].every(n => byName(n)),
        JSON.stringify(roots?.map(v => v.name)));
      check('workspace view: value, size and class', byName('ws_num')?.value === '42' && byName('ws_num')?.size === '1x1'
        && byName('ws_num')?.cls === 'double' && byName('ws_mat')?.value === '[8 1 6;3 5 7;4 9 2]', JSON.stringify(byName('ws_mat')));
      const kids = byName('ws_s') ? await api.workspace.getChildren(byName('ws_s')) : [];
      check('workspace view: struct fields expand', kids.map((k: any) => `${k.name}=${k.value}`).join(',') === 'alpha=1,beta="hi"',
        JSON.stringify(kids));
      if (process.env.OCTAVE_IT_SHOT_WS) {
        await sleep(800);
        try {
          require('child_process').execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
            path.join(testDir, '..', 'scripts', 'capture-window.ps1'), '-Title', 'Extension Development Host', '-Out', process.env.OCTAVE_IT_SHOT_WS], { windowsHide: true });
        } catch (e) { console.log('screenshot failed', e); }
      }
      await vscode.commands.executeCommand('octave.workspace.delete', byName('ws_num'));
      const after = await waitForAsync(async () => {
        const r = await api.workspace.getChildren();
        return r.length > 0 && !r.some((v: any) => v.name === 'ws_num') ? r : undefined;
      }, 10000);
      check('workspace view: Delete clears the variable and refreshes', !!after && (await probe('exist("ws_num")')) === '0');
      await api.session.execute('clear ws_mat ws_s ws_c');

      // Rename, Edit Value and Sort (input boxes are answered through the test hook)
      const asked: any[] = [];
      const answer = (text: string | undefined) => { api.workspace.testInput = o => { asked.push({ value: o.value, bad: o.validateInput?.(text ?? 'ok') }); return text; }; };
      const roots2 = async (want: (r: any[]) => boolean) => waitForAsync(async () => {
        await vscode.commands.executeCommand('octave.workspace.focus');  // the debugger may have switched the side bar
        api.workspace.invalidate();
        const r = await api.workspace.getChildren();
        return want(r) ? r : undefined;
      }, 10000) as Promise<any[] | undefined>;
      const find = (r: any[] | undefined, n: string) => r?.find(v => v.name === n);
      await api.session.execute('clear all; rn_a = 5; rn_b = [1 2 3]; rn_txt = "hello"; rn_big = zeros(20,20); rn_s.f = 1; rn_h = @(x) x + 1;');
      let r = await roots2(x => !!find(x, 'rn_h'));
      check('workspace edit: default sort is by name', r?.map(v => v.name).join(',') === 'rn_a,rn_b,rn_big,rn_h,rn_s,rn_txt', r?.map(v => v.name).join(','));

      answer('rn_c');
      await vscode.commands.executeCommand('octave.workspace.rename', find(r, 'rn_a'));
      r = await roots2(x => !!find(x, 'rn_c'));
      check('workspace edit: rename moves the value', !!r && !find(r, 'rn_a') && find(r, 'rn_c')?.value === '5' && asked[0].value === 'rn_a' && asked[0].bad === undefined,
        JSON.stringify(r?.map(v => v.name)));
      let msg: any;
      answer('rn_b');
      msg = await vscode.commands.executeCommand('octave.workspace.rename', find(r, 'rn_c'));
      check('workspace edit: rename onto an existing variable is refused', /already exists/.test(String(msg)) && /already exists/.test(asked[asked.length - 1].bad) && (await probe('rn_c')) === '5' && (await probe('rn_b')) === '1  2  3', String(msg));
      answer('while');
      msg = await vscode.commands.executeCommand('octave.workspace.rename', find(r, 'rn_c'));
      check('workspace edit: rename to a keyword is refused', /keyword/.test(String(msg)) && /keyword/.test(asked[asked.length - 1].bad) && (await probe('exist("rn_c")')) === '1', String(msg));
      check('workspace edit: Command Window echoed the rename', /rn_c = rn_a; clear rn_a/.test(api.session.terminalText()));

      answer(undefined);
      await vscode.commands.executeCommand('octave.workspace.edit', find(r, 'rn_b'));
      check('workspace edit: edit prefills the value (row vector)', asked[asked.length - 1].value === '[1 2 3]', JSON.stringify(asked[asked.length - 1]));
      await vscode.commands.executeCommand('octave.workspace.edit', find(r, 'rn_txt'));
      check('workspace edit: edit prefills char row', asked[asked.length - 1].value === '"hello"', JSON.stringify(asked[asked.length - 1]));
      await vscode.commands.executeCommand('octave.workspace.edit', find(r, 'rn_big'));
      check('workspace edit: no prefill for big matrices', asked[asked.length - 1].value === '', JSON.stringify(asked[asked.length - 1]));
      await vscode.commands.executeCommand('octave.workspace.edit', find(r, 'rn_h'));
      check('workspace edit: edit prefills function handle', asked[asked.length - 1].value === '@(x) x + 1', JSON.stringify(asked[asked.length - 1]));

      answer('[4 5 6] * 2;');
      msg = await vscode.commands.executeCommand('octave.workspace.edit', find(r, 'rn_b'));
      r = await roots2(x => find(x, 'rn_b')?.value === '[8 10 12]');
      check('workspace edit: edit value runs the expression', !!r && msg === undefined, JSON.stringify(find(r, 'rn_b')));
      answer('"new text"');
      await vscode.commands.executeCommand('octave.workspace.edit', find(r, 'rn_txt'));
      r = await roots2(x => find(x, 'rn_txt')?.value === '"new text"');
      check('workspace edit: edit char value', !!r);

      answer('no_such_function_xyz(1)');
      msg = await vscode.commands.executeCommand('octave.workspace.edit', find(r, 'rn_b'));
      check('workspace edit: invalid expression reports the error and keeps the value', /error: /.test(String(msg)) && (await probe('rn_b')) === '8  10  12', String(msg));
      answer('1 +* 2');
      msg = await vscode.commands.executeCommand('octave.workspace.edit', find(r, 'rn_b'));
      check('workspace edit: parse error keeps the value', /error: /.test(String(msg)) && (await probe('rn_b')) === '8  10  12', String(msg));
      check('workspace edit: session still works after errors', api.session.state === 'idle' && (await probe('1+1')) === '2', api.session.state);

      // Sort
      await api.session.execute('clear all; s_b = 1; s_A = [1 2 3; 4 5 6]; s_c = "abcde"; s_d = {1}; s_e = true;');
      const order = async (key: string | undefined, desc = false) => {
        await cfg.update('workspace.sort', key, vscode.ConfigurationTarget.Global);
        await vscode.commands.executeCommand(desc ? 'octave.workspace.sortDescending' : 'octave.workspace.sortAscending');
        const rr = await roots2(x => x.length === 5);
        return rr?.map(v => v.name).join(',');
      };
      check('workspace sort: name', (await order('name')) === 's_A,s_b,s_c,s_d,s_e');
      check('workspace sort: name, descending', (await order('name', true)) === 's_e,s_d,s_c,s_b,s_A');
      { const o = await order('class'); check('workspace sort: class', o === 's_d,s_c,s_A,s_b,s_e', o); }
      { const o = await order('size'); check('workspace sort: size', o === 's_b,s_d,s_e,s_c,s_A', o); }
      check('workspace sort: Octave order (none)', (await order('none')) === (await roots2(x => x.length === 5))?.map(v => v.name).join(','));
      await vscode.commands.executeCommand('octave.workspace.sort.name');
      await sleep(300);
      check('workspace sort: command writes the setting', vscode.workspace.getConfiguration('octave.workspace').get('sort') === 'name');
      await cfg.update('workspace.sort', undefined, vscode.ConfigurationTarget.Global);
      await cfg.update('workspace.sortDescending', undefined, vscode.ConfigurationTarget.Global);
      await api.session.execute('clear all');

      // Edit / rename while stopped in the debugger (variables of the current frame)
      vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
      vscode.debug.addBreakpoints([bp(helperUri, 4)]);
      await sleep(500);
      await vscode.window.showTextDocument(demoUri);
      const nEv = events.length;
      void vscode.commands.executeCommand('octave.runFile');
      await stoppedAfter(nEv);
      const dsw = await waitFor(() => vscode.debug.activeDebugSession?.type === 'octave' && vscode.debug.activeDebugSession);
      await vscode.commands.executeCommand('octave.workspace.focus');  // starting the debugger switches the side bar away
      const rd = await roots2(x => !!find(x, 'scale'));
      check('workspace edit: debugger frame variables shown', !!dsw && !!rd && !find(rd, 'b'), JSON.stringify(rd?.map(v => v.name)));
      if (dsw && rd) {
        answer('scale_new');
        await vscode.commands.executeCommand('octave.workspace.rename', find(rd, 'scale'));
        let rf = await roots2(x => !!find(x, 'scale_new'));
        check('workspace edit: rename in the debug frame', !!rf && !find(rf, 'scale') && find(rf, 'scale_new')?.value === '2', JSON.stringify(rf?.map(v => `${v.name}=${v.value}`)));
        answer('9');
        await vscode.commands.executeCommand('octave.workspace.edit', find(rf, 'scale_new'));
        rf = await roots2(x => find(x, 'scale_new')?.value === '9');
        check('workspace edit: edit value in the debug frame', !!rf && api.session.state === 'debug', api.session.state);
        answer('nope_xyz');
        msg = await vscode.commands.executeCommand('octave.workspace.edit', find(rf, 'scale_new'));
        check('workspace edit: error at the debugger prompt keeps debugging', /error: /.test(String(msg)) && api.session.state === 'debug', `${msg} ${api.session.state}`);
        const endedW = new Promise<void>(res => { const d = vscode.debug.onDidTerminateDebugSession(() => { d.dispose(); res(); }); });
        await vscode.debug.stopDebugging(dsw);
        await timeout(endedW, 10000);
        await waitFor(() => api.session.state === 'idle', 5000);
      }
      vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
      api.workspace.testInput = undefined;
      await api.session.execute('clear all');
    }

    // ---------------- MCP server ----------------
    const mcpCfg = vscode.workspace.getConfiguration('octave.mcp');
    const mcpWas = mcpCfg.inspect<boolean>('enabled')?.globalValue;
    check('mcp: off by default', api.mcp.port === undefined && mcpCfg.get('enabled') === false);
    try {
      await mcpCfg.update('enabled', true, vscode.ConfigurationTarget.Global);
      const up = await waitFor(() => !!api.mcp.port && !!api.mcp.token, 10000);
      check('mcp: server starts when the setting is enabled', !!up, `port ${api.mcp.port}`);
      if (up) {
        const url = `http://127.0.0.1:${api.mcp.port}/mcp`;
        let rid = 0;
        const rpc = async (method: string, params?: unknown): Promise<any> => {
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${api.mcp.token}` },
            body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method, params }),
          });
          return res.json();
        };
        const tool = async (name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> => {
          const r = (await rpc('tools/call', { name, arguments: args })).result;
          return { text: r?.content?.[0]?.text ?? JSON.stringify(r), isError: !!r?.isError };
        };
        const noAuth = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        check('mcp: request without token is rejected', noAuth.status === 401, String(noAuth.status));

        const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'it', version: '1' } });
        check('mcp: initialize', init.result?.protocolVersion === '2025-03-26' && init.result?.serverInfo?.name === 'octave-session'
          && !!init.result?.capabilities?.tools, JSON.stringify(init.result).slice(0, 200));
        const tools = (await rpc('tools/list')).result?.tools?.map((t: any) => t.name) ?? [];
        check('mcp: tools/list has all 9 tools', tools.length === 9 && ['octave_run', 'octave_run_file', 'octave_status', 'octave_workspace',
          'octave_get_value', 'octave_help', 'octave_interrupt', 'octave_debug', 'octave_breakpoints'].every(t => tools.includes(t)), tools.join(','));

        await tool('octave_run', { code: 'clear all' });
        let t = await tool('octave_run', { code: 'x_mcp = 6*7' });
        check('mcp: octave_run returns the output', !t.isError && /x_mcp = 42/.test(t.text), JSON.stringify(t));
        check('mcp: the run is echoed in the Command Window', api.session.terminalText().includes('x_mcp = 6*7'));
        check('mcp: variable lives in the shared session', (await probe('x_mcp')) === '42', await probe('x_mcp'));
        t = await tool('octave_run', { code: 'for i = 1:2\n  y_mcp(i) = i * 10;\nend\ndisp(y_mcp)' });
        check('mcp: octave_run multi-line code', !t.isError && /10\s+20/.test(t.text), JSON.stringify(t));
        t = await tool('octave_get_value', { expression: 'x_mcp' });
        check('mcp: octave_get_value', !t.isError && /x_mcp = 42/.test(t.text), JSON.stringify(t));
        await tool('octave_run', { code: 'ans = 555;' });
        t = await tool('octave_get_value', { expression: 'x_mcp + 1000 + 0' });
        check('mcp: octave_get_value is not echoed and leaves ans alone',
          /ans = 1042/.test(t.text) && !api.session.terminalText().includes('+ 1000') && (await probe('ans')) === '555', JSON.stringify(t));
        t = await tool('octave_get_value', { expression: 'no_such_variable_mcp' });
        check('mcp: octave_get_value error', t.isError && /no_such_variable_mcp/.test(t.text), JSON.stringify(t));
        t = await tool('octave_workspace');
        check('mcp: octave_workspace lists variables', !t.isError && /x_mcp \| double \| 1x1 \| 42/.test(t.text) && /y_mcp/.test(t.text), t.text);
        t = await tool('octave_status');
        check('mcp: octave_status idle', !t.isError && /State: idle/.test(t.text) && /Octave version: \d/.test(t.text) && /Current folder: /.test(t.text), t.text);
        t = await tool('octave_help', { name: 'zeros' });
        check('mcp: octave_help', !t.isError && /zeros \(/.test(t.text), t.text.slice(0, 200));
        t = await tool('octave_run', { code: 'error("mcp_test_failure")' });
        check('mcp: octave_run returns the error text', t.isError && /mcp_test_failure/.test(t.text), JSON.stringify(t));
        t = await tool('octave_run', { code: 'if true' });
        check('mcp: incomplete code is an error, not a stuck session', t.isError && api.session.state === 'idle', `${api.session.state} ${JSON.stringify(t)}`);
        t = await tool('octave_run_file', { path: path.join(testDir, 'nonexistent.m') });
        check('mcp: octave_run_file rejects a missing file', t.isError && /not found/i.test(t.text), t.text);
        t = await tool('octave_run_file', { path: path.join(testDir, 'README.txt') });
        check('mcp: octave_run_file rejects non-.m files', t.isError, t.text);
        t = await tool('octave_run', { code: 'x_mcp = ' });
        check('mcp: syntax error reported', t.isError && api.session.state === 'idle', JSON.stringify(t));

        // busy / timeout / interrupt
        t = await tool('octave_run', { code: 'pause(3)', timeout_seconds: 1 });
        check('mcp: timeout returns a still-running note', !t.isError && /Still running/.test(t.text) && api.session.state === 'busy', `${api.session.state} ${JSON.stringify(t)}`);
        const busyRun = await tool('octave_run', { code: 'disp(1)' });
        check('mcp: second run while busy is refused', busyRun.isError && /busy/i.test(busyRun.text), busyRun.text);
        t = await tool('octave_status');
        check('mcp: octave_status busy', /State: busy/.test(t.text), t.text);
        t = await tool('octave_interrupt');
        const idle = await waitFor(() => api.session.state === 'idle', 8000);
        const st = await tool('octave_status');
        check('mcp: octave_interrupt returns Octave to idle', !!idle && /State: idle/.test(st.text), `${t.text} / ${st.text}`);
        check('mcp: workspace survives the interrupt', (await probe('x_mcp')) === '42');

        // debugger
        const dd = path.join(testDir, 'debug_demo.m');
        t = await tool('octave_debug', { action: 'step' });
        check('mcp: octave_debug outside the debugger is an error', t.isError, t.text);
        t = await tool('octave_breakpoints', { action: 'add', file: dd, line: 3 });
        check('mcp: octave_breakpoints add', !t.isError && vscode.debug.breakpoints.some(b => (b as vscode.SourceBreakpoint).location?.uri.fsPath === dd
          && (b as vscode.SourceBreakpoint).location.range.start.line === 2), t.text);
        t = await tool('octave_breakpoints', { action: 'list' });
        check('mcp: octave_breakpoints list', /debug_demo\.m:3/.test(t.text), t.text);
        t = await tool('octave_run_file', { path: dd, timeout_seconds: 30 });
        check('mcp: octave_run_file stops at the breakpoint', !t.isError && /Stopped in the debugger at .*debug_demo\.m:3/.test(t.text) && api.session.state === 'debug', `${api.session.state} ${JSON.stringify(t)}`);
        t = await tool('octave_status');
        check('mcp: octave_status in the debugger shows the stack', /State: debug/.test(t.text) && /debug_demo.*debug_demo\.m:3/.test(t.text), t.text);
        t = await tool('octave_workspace');
        check('mcp: octave_workspace in the debugger', /\ba \|/.test(t.text) && !/\bb \|/.test(t.text), t.text);
        t = await tool('octave_debug', { action: 'step' });
        check('mcp: octave_debug step', !t.isError && /debug_demo\.m:4/.test(t.text) && api.session.state === 'debug', t.text);
        t = await tool('octave_workspace');
        check('mcp: step made the next variable visible', /\bb \|/.test(t.text), t.text);
        t = await tool('octave_debug', { action: 'quit' });
        const quitIdle = await waitFor(() => api.session.state === 'idle', 8000);
        check('mcp: octave_debug quit', !t.isError && !!quitIdle, `${api.session.state} ${t.text}`);
        await waitFor(() => !vscode.debug.activeDebugSession, 8000);
        t = await tool('octave_breakpoints', { action: 'remove', file: dd, line: 3 });
        check('mcp: octave_breakpoints remove', !t.isError && !vscode.debug.breakpoints.some(b => (b as vscode.SourceBreakpoint).location?.uri.fsPath === dd), t.text);
        t = await tool('octave_run_file', { path: dd, timeout_seconds: 30 });
        check('mcp: octave_run_file without breakpoints just runs', !t.isError && /a = 7/.test(t.text) && api.session.state === 'idle', JSON.stringify(t));
      }
    } finally {
      await mcpCfg.update('enabled', mcpWas, vscode.ConfigurationTarget.Global);
    }
    check('mcp: server stops when the setting is restored', !!(await waitFor(() => api.mcp.port === undefined, 5000)), `port ${api.mcp.port}`);

    // ---------------- Editor hover ----------------
    {
      const hdoc = await vscode.workspace.openTextDocument(path.join(testDir, 'hover_demo.m'));
      await vscode.window.showTextDocument(hdoc);
      await api.session.execute('zz_hover = ones(3, 4);');
      const hoverAt = async (lineStart: string, word: string, nth = 0): Promise<string> => {
        const line = [...Array(hdoc.lineCount).keys()].find(l => hdoc.lineAt(l).text.startsWith(lineStart))!;
        const text = hdoc.lineAt(line).text;
        let col = -1;
        for (let k = 0; k <= nth; k++) { col = text.indexOf(word, col + 1); }
        const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', hdoc.uri,
          new vscode.Position(line, col + 1));
        return (hovers ?? []).flatMap(h => h.contents.map(c => typeof c === 'string' ? c : c.value)).join('\n');
      };
      let h = await hoverAt('y = linspace', 'linspace');
      check('editor hover: builtin usage', /linspace \(\s*\w+, \w+/.test(h), h);
      check('editor hover: builtin description (Markdown)', /linearly spaced/.test(h) && /\*\w+\*/.test(h), h);
      const url = /\((command:octave\.openDocumentation\?[^ )]+) "(https:\/\/docs\.octave\.org\/[^"]+)"\)/.exec(h);
      check('editor hover: Documentation link', !!url && /^https:\/\/docs\.octave\.org\/v11\.1\.0\/\S+\.html#index-linspace$/.test(url[2]), h);
      if (url) {
        const [page, anchor] = url[2].replace(/^https:\/\/docs\.octave\.org\/[^/]+\//, '').split('#');
        const local = path.join('C:\\Program Files\\GNU Octave\\Octave-11.1.0\\mingw64\\share\\doc\\octave\\octave.html', page);
        const html = fs.existsSync(local) ? fs.readFileSync(local, 'utf8') : '';
        check('doc link: page and anchor exist in the local manual', html.includes(`id="${anchor}"`), local);
      }
      h = await hoverAt('y = linspace', 'linspace', 1);
      check('editor hover: nothing in comments', h === '', h);
      h = await hoverAt("s = 'linspace'", 'linspace');
      check('editor hover: nothing in strings', h === '', h);
      h = await hoverAt('st.linspace', 'linspace');
      check('editor hover: nothing on struct fields', h === '', h);
      h = await hoverAt('z = debug_helper', 'debug_helper');
      check('editor hover: user function usage and description',
        /out = debug_helper\s*\(x, m\)/.test(h) && /Helper for debug/.test(h), h);
      check('editor hover: user function file link, no Documentation link',
        /\[debug\\?_helper\\?\.m\]\(file:\/\/\/[^)]*debug_helper\.m/.test(h) && !/Documentation/.test(h), h);
      h = await hoverAt('w = local_twice', 'local_twice');
      check('editor hover: local function declaration', /r = local_twice\(v\)/.test(h) && /in this file/.test(h), h);
      h = await hoverAt('q = zz_hover', 'zz_hover');
      check('editor hover: workspace variable size and class', /3x4 double/.test(h), h);
      await cfg.update('editorHover', false, vscode.ConfigurationTarget.Global);
      h = await hoverAt('y = linspace', 'linspace');
      check('editor hover: off with octave.editorHover = false', h === '', h);
      await cfg.update('editorHover', undefined, vscode.ConfigurationTarget.Global);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    }

    await navigationTests(api, testDir);

    // ---------------- HTML Command Window (webview) ----------------
    {
      const cw = api.commandWindow;
      await cfg.update('commandWindow.view', 'webview', vscode.ConfigurationTarget.Global);
      await vscode.commands.executeCommand('octave.showTerminal');
      const cwReady = await waitFor(() => cw.isReady, 15000);
      check('command window: webview opens and loads', !!cwReady);
      const snap = async (): Promise<any> => cw.test({ kind: 'snapshot' });
      const type = (text: string) => cw.test({ kind: 'type', text });
      const key = (k: string) => cw.test({ kind: 'key', key: k as any });
      const until = async (f: (s: any) => boolean, ms = 10000): Promise<any> => {
        const end = Date.now() + ms;
        let s: any;
        while (Date.now() < end) { s = await snap(); if (s && f(s)) { return s; } await sleep(150); }
        return s;
      };
      // Esc closes a pop-up (completion, history, signature box) first, then clears the line.
      const clearInput = async () => { for (let i = 0; i < 5 && (await snap())?.input; i++) { await key('Escape'); } };
      const submit = async (code: string, settle: (s: any) => boolean = s => s.mode === 'ready') => {
        await type(code);
        await key('Enter');
        return until(settle, 20000);
      };

      let s = await snap();
      check('command window: replays the session so far', /sections_demo/.test(s?.text ?? ''), (s?.text ?? '').slice(0, 200));
      check('command window: ready prompt', s?.mode === 'ready' && s.prompt === '>>', JSON.stringify({ mode: s?.mode, prompt: s?.prompt }));

      await vscode.commands.executeCommand('octave.commandWindow.clear');
      s = await until(x => !x.text.trim());
      check('command window: Clear empties the output', !!s && !s.text.trim(), s?.text);

      // A command typed here runs in the shared session.
      s = await submit('zz_cw = 6*7', x => /zz_cw = 42/.test(x.text) && x.mode === 'ready');
      check('command window: Enter runs the command (echo + output)', /^>> zz_cw = 6\*7$/m.test(s?.text ?? '') && /zz_cw = 42/.test(s?.text ?? ''), s?.text);
      check('command window: same workspace as Run and the debugger', (await probe('zz_cw')) === '42');
      check('command window: input line cleared after Enter', s?.input === '');

      // Errors in red; "called from" frames and file paths are links.
      fs.writeFileSync(path.join(testDir, 'zz_cw_err.m'), 'function zz_cw_err()\n  x = 1;\n  error("cw boom %d", x);\nend\n');
      await submit('clear functions; zz_cw_err()', x => /cw boom/.test(x.text) && x.mode === 'ready');
      s = await snap();
      check('command window: errors are shown in red', /error: cw boom 1/.test(s.errorText), s.errorText);
      const frame = s.links.findIndex((l: any) => l.func === 'zz_cw_err' && l.line === 3);
      check('command window: "called from" frame is a link', frame >= 0, JSON.stringify(s.links));
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await cw.test({ kind: 'clickLink', index: frame });
      const opened = await waitFor(() => {
        const e = vscode.window.activeTextEditor;
        return e && /zz_cw_err\.m$/i.test(e.document.fileName) && e.selection.active.line === 2 ? e : undefined;
      }, 8000);
      check('command window: clicking the frame opens the file at the line', !!opened,
        `${vscode.window.activeTextEditor?.document.fileName}:${vscode.window.activeTextEditor?.selection.active.line}`);
      await submit('which zz_cw_err', x => x.mode === 'ready' && /is a function from the file/.test(x.text));
      s = await snap();
      const fileLink = s.links.findIndex((l: any) => l.file && /zz_cw_err\.m$/i.test(l.file));
      check('command window: file paths are links', fileLink >= 0, JSON.stringify(s.links.slice(-3)));
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await cw.test({ kind: 'clickLink', index: fileLink });
      check('command window: clicking a path opens it', !!(await waitFor(() => /zz_cw_err\.m$/i.test(vscode.window.activeTextEditor?.document.fileName ?? ''), 8000)));
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      fs.rmSync(path.join(testDir, 'zz_cw_err.m'), { force: true });

      // Long output is collapsed once the command finishes.
      s = await submit('disp((1:120)\')', x => /\b120\b/.test(x.text) && x.mode === 'ready');
      s = await until(x => x.collapsed > 0, 3000);
      check('command window: long output is collapsed', s?.collapsed === 1, String(s?.collapsed));
      await cw.test({ kind: 'toggleCollapse', index: 0 });
      s = await snap();
      check('command window: "Show all" expands it', s?.collapsed === 0, String(s?.collapsed));
      s = await submit('disp(1:3)');
      check('command window: short output is not collapsed', s?.collapsed === 0, String(s?.collapsed));
      // octave.commandWindow.collapseLongOutput = false: long output stays expanded (applied without reloading).
      await cfg.update('commandWindow.collapseLongOutput', false, vscode.ConfigurationTarget.Global);
      await sleep(300);
      // (not disp: the history checks below expect disp(1:3) to be the last disp command)
      s = await submit('zz_long = (1:121)\'', x => /\b121\b/.test(x.text) && x.mode === 'ready');
      await sleep(800);
      s = await snap();
      check('command window: collapseLongOutput=false keeps long output expanded', s?.collapsed === 0, String(s?.collapsed));
      await cfg.update('commandWindow.collapseLongOutput', undefined, vscode.ConfigurationTarget.Global);
      await sleep(300);
      s = await submit('zz_long = (1:122)\'', x => /\b122\b/.test(x.text) && x.mode === 'ready');
      s = await until(x => x.collapsed > 0, 3000);
      check('command window: collapsing resumes when the setting is restored', s?.collapsed === 1, String(s?.collapsed));

      // Shift+Enter: multi-line input runs as one block.
      await type('zz_s = 0;');
      await key('Shift-Enter');
      await type('for zz_k = 1:4, zz_s = zz_s + zz_k; end');
      s = await snap();
      check('command window: Shift+Enter adds a line', s?.input === 'zz_s = 0;\nfor zz_k = 1:4, zz_s = zz_s + zz_k; end', JSON.stringify(s?.input));
      await key('Enter');
      await until(x => x.mode === 'ready' && x.input === '');
      check('command window: multi-line input runs', (await probe('zz_s')) === '10', await probe('zz_s'));

      // History with octave.commandWindow.historyPopup = false: Up/Down recall on the line, filtered by the typed prefix.
      await cfg.update('commandWindow.historyPopup', false, vscode.ConfigurationTarget.Global);
      await sleep(400);
      await type('zz_c');
      await key('ArrowUp');
      s = await snap();
      check('command window: Up recalls the last command with the typed prefix', s?.input === 'zz_cw = 6*7', JSON.stringify(s?.input));
      await key('ArrowDown');
      s = await snap();
      check('command window: Down returns to the typed text', s?.input === 'zz_c', JSON.stringify(s?.input));
      await clearInput();
      await type('dis');
      await key('ArrowUp');
      s = await snap();
      check('command window: prefix filter skips other commands', s?.input === 'disp(1:3)', JSON.stringify(s?.input));
      check('command window: no history pop-up with historyPopup = false', s?.historyPopup?.length === 0, JSON.stringify(s?.historyPopup));
      await clearInput();
      await cfg.update('commandWindow.historyPopup', undefined, vscode.ConfigurationTarget.Global);
      await sleep(400);

      // Command History pop-up (default): Up lists earlier commands that start with what is typed.
      const hp = `zz_h${Date.now() % 100000}`;   // unique per run: the history is kept across runs
      for (const c of [`${hp}a = 1`, `${hp}b = 2`, `${hp}b = 2`, `${hp}c = 3`]) { await submit(c, x => x.mode === 'ready' && x.input === ''); }
      await type(hp);
      await key('ArrowUp');
      s = await snap();
      check('history pop-up: Up lists matching commands, repeats once as 2x, newest selected',
        JSON.stringify(s?.historyPopup) === JSON.stringify([`${hp}a = 1`, `2x ${hp}b = 2`, `${hp}c = 3`])
        && JSON.stringify(s?.historySelected) === JSON.stringify([`${hp}c = 3`]) && s?.input === hp,
        JSON.stringify({ rows: s?.historyPopup, sel: s?.historySelected, input: s?.input }));
      await type('b');
      s = await snap();
      check('history pop-up: typing right after Up narrows the list', JSON.stringify(s?.historyPopup) === JSON.stringify([`2x ${hp}b = 2`]) && s?.input === `${hp}b`,
        JSON.stringify({ rows: s?.historyPopup, input: s?.input }));
      await key('Escape');
      s = await snap();
      check('history pop-up: Esc closes it and keeps the line', s?.historyPopup?.length === 0 && s?.input === `${hp}b`, JSON.stringify({ rows: s?.historyPopup, input: s?.input }));
      await clearInput();

      // Shift+Up selects several; Enter runs them in order, each as its own command.
      await type(hp);
      await key('ArrowUp');
      await key('ArrowUp');
      await key('Shift-ArrowUp');
      s = await snap();
      check('history pop-up: Shift+Up selects several', JSON.stringify(s?.historySelected) === JSON.stringify([`${hp}a = 1`, `${hp}b = 2`]), JSON.stringify(s?.historySelected));
      await api.session.query(`clear ${hp}a ${hp}b`);
      await key('Enter');
      s = await until(x => x.mode === 'ready' && x.text.lastIndexOf(`>> ${hp}b = 2`) > x.text.lastIndexOf(`>> ${hp}c = 3`) && x.text.lastIndexOf(`>> ${hp}a = 1`) > x.text.lastIndexOf(`>> ${hp}c = 3`), 15000);
      const ia = s?.text.lastIndexOf(`>> ${hp}a = 1`) ?? -1, ib = s?.text.lastIndexOf(`>> ${hp}b = 2`) ?? -1;
      check('history pop-up: Enter runs the selected commands in order', ia >= 0 && ib > ia && s?.input === '' && s?.historyPopup?.length === 0, `${ia} ${ib} ${JSON.stringify(s?.input)}`);
      check('history pop-up: the commands ran in the session', (await probe(`${hp}a + 10*${hp}b`)) === '21', await probe(`${hp}a + 10*${hp}b`));

      // Right puts the selection on the line; Left too, with the cursor at the start.
      await type(hp);
      await key('ArrowUp');
      await key('ArrowUp');
      s = await snap();
      const pick = s?.historySelected?.[0];
      await key('ArrowRight');
      s = await snap();
      check('history pop-up: Right puts the selected command on the line', !!pick && s?.input === pick && s?.cursor === pick.length && s?.historyPopup?.length === 0,
        JSON.stringify({ pick, input: s?.input, cursor: s?.cursor }));
      await clearInput();
      await type(hp);
      await key('ArrowUp');
      await key('ArrowLeft');
      s = await snap();
      check('history pop-up: Left puts it on the line with the cursor at the start', s?.input === `${hp}b = 2` && s?.cursor === 0, JSON.stringify({ input: s?.input, cursor: s?.cursor }));
      await clearInput();
      // After moving with Up/Down, typing edits the selected command on the line.
      await type(hp);
      await key('ArrowUp');
      await key('ArrowUp');
      await type('0');
      s = await snap();
      check('history pop-up: typing after moving edits the command on the line', s?.input === `${hp}a = 10` && s?.historyPopup?.length === 0, JSON.stringify({ input: s?.input, rows: s?.historyPopup }));
      await clearInput();
      await type(hp);
      await key('ArrowUp');
      await key('ArrowUp');
      await key('Backspace');
      s = await snap();
      check('history pop-up: Backspace after moving edits the command', s?.input === `${hp}a = ` && s?.historyPopup?.length === 0, JSON.stringify(s?.input));
      await clearInput();
      // Down past the newest row closes it; a double-click runs a row.
      await type(hp);
      await key('ArrowUp');
      await key('ArrowDown');
      s = await snap();
      check('history pop-up: Down past the newest closes it', s?.historyPopup?.length === 0 && s?.input === hp, JSON.stringify({ rows: s?.historyPopup, input: s?.input }));
      await key('ArrowUp');
      s = await snap();
      const cRow = (s?.historyPopup ?? []).lastIndexOf(`${hp}c = 3`);
      await api.session.query(`clear ${hp}c`);
      await cw.test({ kind: 'historyClick', index: cRow, double: true });
      await until(x => x.mode === 'ready' && x.historyPopup.length === 0, 8000);
      await sleep(500);
      check('history pop-up: double-click runs the command', cRow >= 0 && (await probe(`${hp}c`)) === '3', `${cRow} ${await probe(`exist("${hp}c")`)}`);
      // A multi-line command shows as one row.
      await type(`${hp}m = 1;`);
      await key('Shift-Enter');
      await type(`${hp}m = ${hp}m + 1;`);
      await key('Enter');
      await until(x => x.mode === 'ready' && x.input === '');
      await type(`${hp}m`);
      await key('ArrowUp');
      s = await snap();
      check('history pop-up: a multi-line command is one row', JSON.stringify(s?.historyPopup) === JSON.stringify([`${hp}m = 1; …`]), JSON.stringify(s?.historyPopup));
      await key('Tab');
      s = await snap();
      check('history pop-up: Tab puts the whole multi-line command on the line', s?.input === `${hp}m = 1;\n${hp}m = ${hp}m + 1;`, JSON.stringify(s?.input));
      await clearInput();

      // Syntax highlighting in the input line.
      await type('for k = 1:3 % comment');
      s = await snap();
      check('command window: input line is syntax-highlighted', (s?.highlighted?.length ?? 0) >= 3, JSON.stringify(s?.highlighted));
      await clearInput();

      // Completion from the live session.
      await api.session.query('zz_completion_var = 1; zz_st.alpha = 1; zz_st.beta = 2;');
      await type('zz_completion_v');
      await key('Ctrl-Space');
      s = await until(x => x.completions.length > 0, 5000);
      check('command window: completion pop-up lists workspace variables', s?.completions?.includes('zz_completion_var'),
        JSON.stringify({ c: s?.completions, input: s?.input, mode: s?.mode, cwMode: cw.inputMode, state: api.session.state,
          direct: await api.session.completeNames('zz_completion_v') }));
      await key('Tab');
      s = await snap();
      check('command window: Tab accepts the completion', s?.input === 'zz_completion_var', JSON.stringify(s?.input));
      await clearInput();
      await type('zz_st.');
      await key('Ctrl-Space');
      s = await until(x => x.completions.length > 0, 5000);
      check('command window: struct fields complete', ['alpha', 'beta'].every(f => s?.completions?.includes(f)), JSON.stringify(s?.completions));
      await clearInput();

      // Help: tooltip text and the function hint while typing a call.
      const hover = await cw.test({ kind: 'hover', word: 'strsplit' });
      check('command window: help tooltip from help/which', /strsplit \(/.test(hover ?? '') && /strsplit\.m/i.test(hover ?? ''), String(hover));
      check('command window: help tooltip has a Documentation link', /Documentation/.test(hover ?? ''), String(hover));
      const userHover = await cw.test({ kind: 'hover', word: 'debug_helper' });
      check('command window: no Documentation link for your own functions', /debug_helper/.test(userHover ?? '') && !/Documentation/.test(userHover ?? ''), String(userHover));
      check('command window: help tooltip renders Texinfo (no raw @code{...})', !/@[a-z]+\{/.test(hover ?? ''), String(hover));
      await type('linspace(');
      s = await until(x => /linspace/.test(x.tooltip), 5000);
      check('command window: usage hint while typing a call', /linspace \(/.test(s?.tooltip ?? ''), s?.tooltip);

      // Signature box: usage forms, the argument at the cursor in bold, Alt+Down / a click switch forms, Esc closes.
      s = await until(x => x.signatureActive === 'start', 5000);
      check('signature box: forms from the help, first argument in bold', /linspace \(start, end/.test(s?.signature ?? '') && /^1 of \d+$/.test(s?.signatureCount ?? ''),
        JSON.stringify({ sig: s?.signature, active: s?.signatureActive, count: s?.signatureCount }));
      check('signature box: Documentation link for a builtin', s?.signatureDocLink === true);
      await type('0, ');
      s = await until(x => x.signatureActive === 'end', 5000);
      check('signature box: a comma moves the bold argument', s?.signatureActive === 'end', JSON.stringify({ sig: s?.signature, active: s?.signatureActive }));
      await type('max(1, 2), ');
      s = await until(x => x.signatureActive === 'n', 5000);
      check('signature box: nested call ignored; picks the form with enough arguments', s?.signatureActive === 'n' && /\(start, end, n\)/.test(s?.signature ?? ''),
        JSON.stringify({ sig: s?.signature, active: s?.signatureActive, count: s?.signatureCount }));
      const form1 = s?.signature, count1 = s?.signatureCount;
      await key('Alt-ArrowDown');
      s = await snap();
      check('signature box: Alt+Down shows the next form', !!s?.signature && s.signature !== form1 && s.signatureCount !== count1,
        JSON.stringify({ before: [form1, count1], after: [s?.signature, s?.signatureCount] }));
      const count2 = s?.signatureCount;
      await cw.test({ kind: 'signatureCount' });
      s = await snap();
      check('signature box: a click on "N of M" switches forms', !!s?.signatureCount && s.signatureCount !== count2, JSON.stringify([count2, s?.signature, s?.signatureCount]));
      await type('m');   // the chosen form is kept while typing in the same call
      await sleep(400);
      await key('Escape');
      s = await snap();
      check('signature box: Esc closes it and keeps the line', s?.signature === '' && s?.input === 'linspace(0, max(1, 2), m', JSON.stringify({ sig: s?.signature, input: s?.input }));
      await type(', ');
      await sleep(500);
      s = await snap();
      check('signature box: stays closed for that call', s?.signature === '', s?.signature);
      await clearInput();
      await type('max(');
      s = await until(x => /max/.test(x.signature), 5000);
      check('signature box: shows again for the next call', /max \(/.test(s?.signature ?? ''), s?.signature);
      await clearInput();
      s = await snap();
      check('signature box: closes when the call is gone', s?.signature === '', s?.signature);

      // File and folder names in path arguments, listed in Octave's current folder (folders first).
      const pathDir = path.join(fs.realpathSync.native(os.tmpdir()), `octave-it-paths-${process.pid}`);
      fs.mkdirSync(path.join(pathDir, 'alpha_dir'), { recursive: true });
      fs.mkdirSync(path.join(pathDir, 'beta_dir'), { recursive: true });
      fs.writeFileSync(path.join(pathDir, 'alpha_dir', 'inner_file.txt'), 'x');
      fs.writeFileSync(path.join(pathDir, 'alpha_file.m'), 'x = 1;\n');
      fs.writeFileSync(path.join(pathDir, 'beta.mat'), '');
      const oldCwd = await probe('pwd');
      await submit(`cd('${fwd(pathDir)}')`);
      await type("load('");
      s = await until(x => x.completions.length > 0, 5000);
      check('path completion: load(\' lists the current folder, folders first',
        JSON.stringify(s?.completions) === JSON.stringify(['alpha_dir\\', 'beta_dir\\', 'alpha_file.m', 'beta.mat']), JSON.stringify(s?.completions));
      await type('al');
      s = await until(x => x.completions.length === 2, 3000);
      check('path completion: typing narrows the list', JSON.stringify(s?.completions) === JSON.stringify(['alpha_dir\\', 'alpha_file.m']), JSON.stringify(s?.completions));
      await sleep(200);
      await key('Tab');
      s = await until(x => x.input === "load('alpha_dir\\" && x.completions.length > 0, 5000);
      check('path completion: accepting a folder lists what is inside', s?.input === "load('alpha_dir\\" && JSON.stringify(s?.completions) === JSON.stringify(['inner_file.txt']),
        JSON.stringify({ input: s?.input, c: s?.completions }));
      await sleep(200);
      await key('ArrowDown');
      await key('Enter');
      s = await snap();
      check('path completion: Enter accepts a file name picked with the arrow keys', s?.input === "load('alpha_dir\\inner_file.txt", JSON.stringify(s?.input));
      await clearInput();
      await type('cd b');
      s = await until(x => x.completions.length > 0, 5000);
      check('path completion: command syntax (cd b)', JSON.stringify(s?.completions) === JSON.stringify(['beta_dir\\', 'beta.mat']), JSON.stringify(s?.completions));
      await clearInput();
      await type('x = fileread("alpha_dir/');
      s = await until(x => x.completions.length > 0, 5000);
      check('path completion: a folder typed so far ("/" in double quotes)', JSON.stringify(s?.completions) === JSON.stringify(['inner_file.txt']), JSON.stringify(s?.completions));
      await clearInput();
      await type('cd ../octave-it-paths-');
      s = await until(x => x.completions.length > 0, 5000);
      check('path completion: relative to .. lists the parent folder', (s?.completions ?? []).includes(`octave-it-paths-${process.pid}/`), JSON.stringify((s?.completions ?? []).slice(0, 5)));
      await clearInput();
      await type("disp('al");
      await key('Ctrl-Space');
      await sleep(600);
      s = await snap();
      check('path completion: not in other functions\' strings', s?.completions?.length === 0, JSON.stringify(s?.completions));
      await clearInput();
      await submit(`cd('${fwd(oldCwd)}')`);
      fs.rmSync(pathDir, { recursive: true, force: true });

      // While a command runs: Stop is shown, Enter queues, completion is not asked.
      await type('zz_t = tic; while toc(zz_t) < 30, end');
      await key('Enter');
      s = await until(x => x.mode === 'busy');
      check('command window: busy mode shows Stop', s?.mode === 'busy' && s.stopVisible, JSON.stringify({ mode: s?.mode, stop: s?.stopVisible }));
      await type('zz_compl');
      await key('Ctrl-Space');
      await sleep(800);
      s = await snap();
      check('command window: no completion queries while busy', s?.completions?.length === 0, JSON.stringify(s?.completions));
      await clearInput();
      const ts = Date.now();
      await cw.test({ kind: 'clickStop' });
      s = await until(x => x.mode === 'ready', 10000);
      check('command window: Stop interrupts the command', s?.mode === 'ready' && !s.stopVisible, `${Date.now() - ts} ms`);

      // input(), pause and keyboard switch the input mode.
      s = await submit('zz_in = input("Value? ")', x => x.mode === 'input');
      check('command window: input() switches to input mode', s?.mode === 'input' && /Value\? $/.test(s.text), JSON.stringify(s?.text.slice(-40)));
      s = await submit('5*3', x => x.mode === 'ready');
      check('command window: the answer goes to input()', /Value\? 5\*3/.test(s?.text ?? '') && (await probe('zz_in')) === '15', JSON.stringify(s?.text.slice(-60)));
      s = await submit('pause; zz_p = 7;', x => x.mode === 'input');
      check('command window: pause waits for Enter', s?.mode === 'input');
      await key('Enter');
      await until(x => x.mode === 'ready');
      check('command window: Enter continues after pause', (await probe('zz_p')) === '7');
      s = await submit('keyboard', x => x.mode === 'debug');
      check('command window: keyboard switches to the debugger prompt', s?.mode === 'debug' && s.prompt === 'K>>', JSON.stringify({ mode: s?.mode, prompt: s?.prompt }));
      s = await submit('dbcont', x => x.mode === 'ready');
      check('command window: dbcont returns to >>', s?.mode === 'ready');
      s = await submit('zz_never = input("x? ")', x => x.mode === 'input');
      await cw.test({ kind: 'clickStop' });
      s = await until(x => x.mode === 'ready', 8000);
      check('command window: Stop while waiting for input', s?.mode === 'ready' && (await probe('exist("zz_never")')) === '0');

      // Output floods: drawn per frame in chunks, one command keeps its last 10,000 lines, Stop ends a flood at once.
      {
        type Tail = import('../src/commandWindow/protocol').Tail;
        const tail = async (): Promise<Tail> => ((await cw.test({ kind: 'tail', chars: 400 }, 30000)) as Tail | undefined)
          ?? { tail: '', marker: '', head: '', blockLines: -1, collapsed: false, skipped: '', mode: 'exited', input: '', nodes: -1, queued: -1, errorTail: '', draws: 0, drawMs: 0, drawMax: 0 };
        const tailUntil = async (f: (t: Tail) => boolean, ms: number): Promise<Tail | undefined> => {
          const end = Date.now() + ms;
          while (Date.now() < end) { const t = await tail(); if (f(t)) { return t; } await sleep(100); }
          return undefined;
        };
        const around = (text: string, at: string) => text.slice(Math.max(0, text.indexOf(at)), Math.max(0, text.indexOf(at)) + 40);
        const ping = async () => { const t0 = Date.now(); await cw.test({ kind: 'ping' }, 30000); return Date.now() - t0; };
        await vscode.commands.executeCommand('octave.commandWindow.clear');
        await tailUntil(x => x.nodes < 3, 5000);

        // 20,000 lines, then a warning and an error: all on screen quickly, capped, colours right.
        let t0 = Date.now();
        await type('for zz_k = 1:20000, disp(zz_k), end, warning("zz flood warn"); error("zz after flood")');
        await key('Enter');
        let ft = await tailUntil(x => x.mode === 'ready' && /error: zz after flood/.test(x.errorTail), 30000);
        check('flood: 20,000 lines on screen within 30 s', !!ft, `${Date.now() - t0} ms`);
        log(`flood: 20,000 lines + error on screen after ${Date.now() - t0} ms; ${ft?.nodes} elements`);
        const dropped = Number(/… ([\d,]+) earlier lines not shown/.exec(ft?.marker ?? '')?.[1].replace(/,/g, '') ?? NaN);
        check('flood: cap note counts the dropped lines', dropped >= 10000 && dropped <= 10200 && [1, 2].includes(dropped + (ft?.blockLines ?? 0) - 20000),
          `${ft?.marker} / kept ${ft?.blockLines}`);
        check('flood: first kept line follows the dropped ones', (ft?.head ?? '').startsWith(`${dropped + 1}\n`), JSON.stringify(ft?.head.slice(0, 20)));
        check('flood: last line present', /\n20000\nwarning: zz flood warn\nerror: zz after flood\n?$/.test(ft?.tail ?? ''), JSON.stringify(ft?.tail.slice(-80)));
        check('flood: error after a flood is red, the warning is not', !!ft && /error: zz after flood/.test(ft.errorTail) && !/zz flood warn/.test(ft.errorTail),
          JSON.stringify(ft?.errorTail.slice(-80)));
        check('flood: long output collapses (chunked)', ft?.collapsed === true);
        check('flood: DOM stays small (chunks, not lines)', (ft?.nodes ?? 1e9) < 500, String(ft?.nodes));

        // Lines stay contiguous across chunk boundaries (no blank line between chunks; copy uses the same text).
        await vscode.commands.executeCommand('octave.commandWindow.clear');
        s = await submit('for zz_k = 1:450, disp(zz_k), end', x => x.mode === 'ready' && /\n450\n?/.test(x.text));
        check('flood: chunk boundaries keep lines contiguous', /\n199\n200\n201\n/.test(s?.text ?? '') && /\n399\n400\n401\n/.test(s?.text ?? ''),
          JSON.stringify({ at200: around(s?.text ?? '', '\n198\n'), at400: around(s?.text ?? '', '\n398\n'), len: s?.text.length }));
        const copied = String(await cw.test({ kind: 'copyText' }));
        check('flood: copying the output keeps every line (also chunks out of view)',
          /\n199\n200\n201\n/.test(copied) && /\n399\n400\n401\n/.test(copied) && /\n449\n450\n/.test(copied),
          JSON.stringify({ at200: around(copied, '\n198\n'), at400: around(copied, '\n398\n'), len: copied.length, end: copied.slice(-20) }));

        // The webview answers while output floods, and Stop ends an endless print loop at once.
        await vscode.commands.executeCommand('octave.commandWindow.clear');
        await type(`while true, printf("endless flood line with some padding text\\n"); end`);
        await key('Enter');
        await tailUntil(x => x.mode === 'busy' && x.tail.includes('endless'), 10000);
        let worst = 0;
        for (let i = 0; i < 10; i++) { worst = Math.max(worst, await ping()); await sleep(100); }
        check('flood: webview answers within 1 s during a flood', worst < 1000, `${worst} ms`);
        log(`flood: slowest webview round trip during a flood ${worst} ms`);
        t0 = Date.now();
        await cw.test({ kind: 'clickStop' });
        ft = await tailUntil(x => x.mode === 'ready', 10000);
        check('flood: Stop returns the prompt within 10 s', !!ft, `${Date.now() - t0} ms`);
        log(`flood: prompt ${Date.now() - t0} ms after Stop`);
        check('flood: Stop shows how many lines it skipped', /… [\d,]+ lines of output skipped after Stop/.test(ft?.skipped ?? ''), JSON.stringify(ft?.skipped));
        await sleep(1000);
        const ft2 = await tail();
        check('flood: no output arrives after the prompt', ft2.tail === ft?.tail && ft2.mode === 'ready', JSON.stringify(ft2.tail.slice(-60)));
        s = await submit('zz_after = 1+1', x => x.mode === 'ready' && /zz_after = 2/.test(x.text));
        check('flood: commands run normally after Stop', /zz_after = 2/.test(s?.text ?? ''));
      }

      // Commands from the editor and the raw terminal show up here too.
      await vscode.window.showTextDocument(vscode.Uri.file(path.join(testDir, 'sections_demo.m')));
      await vscode.commands.executeCommand('octave.runFile');
      s = await until(x => /^>> sections_demo$/m.test(x.text) && x.mode === 'ready');
      check('command window: Run File is echoed here', /^>> sections_demo$/m.test(s?.text ?? ''));
      await vscode.commands.executeCommand('octave.showRawTerminal');
      const raw = await waitFor(() => vscode.window.terminals.find(tt => tt.name === 'Octave'), 8000);
      check('command window: raw terminal view still available', !!raw);
      if (raw) {
        await sleep(500);
        raw.sendText('zz_raw = 5 + 5', true);
        s = await until(x => /zz_raw = 10/.test(x.text));
        check('command window: lines typed in the raw terminal appear here', /^>> zz_raw = 5 \+ 5$/m.test(s?.text ?? '') && /zz_raw = 10/.test(s?.text ?? ''), s?.text.slice(-120));
        raw.dispose();
        await sleep(1000);
        check('command window: closing the raw terminal keeps the session', api.session.state === 'idle' && (await probe('zz_raw')) === '10', api.session.state);
      }
      s = await submit('clc', x => !/zz_raw/.test(x.text));
      check('command window: clc clears the output', !!s && !/zz_raw/.test(s.text), JSON.stringify(s?.text.slice(0, 100)));
      await cfg.update('commandWindow.view', 'terminal', vscode.ConfigurationTarget.Global);
    }

    await variableViewerTests(api, testDir);
    await parityTests(api, probe);
    await formatAndDiagnosticsTests(api, probe);

    // Restart gives a fresh workspace
    await vscode.commands.executeCommand('octave.restart');
    check('restart: fresh workspace', (await probe('exist("n")')) === '0');
  } catch (err) {
    check('no exception', false, String((err as Error).stack ?? err));
  } finally {
    results.push(failures ? `${failures} FAILED` : 'ALL PASSED');
    fs.writeFileSync(resultFile, results.join('\n') + '\n', 'utf8');
  }
  if (failures) { throw new Error(`${failures} integration checks failed`); }
}

/** Go to Definition, Find References and Rename Symbol (test/nav_demo.m, debug_helper.m and the files calling it). */
async function navigationTests(api: OctaveExtensionApi, testDir: string): Promise<void> {
  const uri = vscode.Uri.file(path.join(testDir, 'nav_demo.m'));
  const doc = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(doc);
  const at = (line: number, word: string, nth = 0) => {
    let col = -1;
    for (let k = 0; k <= nth; k++) { col = doc.lineAt(line).text.indexOf(word, col + 1); }
    return new vscode.Position(line, col + 1);
  };
  const fmt = (l: vscode.Location | vscode.LocationLink) => {
    const u = 'targetUri' in l ? l.targetUri : l.uri, r = 'targetUri' in l ? (l.targetSelectionRange ?? l.targetRange) : l.range;
    return `${path.basename(u.fsPath)}:${r.start.line}:${r.start.character}`;
  };
  const def = async (p: vscode.Position) =>
    ((await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>('vscode.executeDefinitionProvider', uri, p)) ?? []).map(fmt);
  const refs = async (p: vscode.Position) =>
    ((await vscode.commands.executeCommand<vscode.Location[]>('vscode.executeReferenceProvider', uri, p)) ?? []).map(fmt).sort();
  const err = async (p: Promise<unknown>) => { try { await p; return ''; } catch (e) { return String((e as Error).message ?? e); } };
  const rename = (p: vscode.Position, name: string) =>
    Promise.resolve(vscode.commands.executeCommand<vscode.WorkspaceEdit>('vscode.executeDocumentRenameProvider', uri, p, name));
  const edits = (e: vscode.WorkspaceEdit | undefined) =>
    (e?.entries() ?? []).flatMap(([u, es]) => es.map(x => `${path.basename(u.fsPath)}:${x.range.start.line}:${x.range.start.character}=${x.newText}`)).sort();
  const fileOps = (e: vscode.WorkspaceEdit | undefined) =>
    (((e as any)?._edits ?? []) as any[]).filter(x => x.from && x.to).map(x => `${path.basename(x.from.fsPath)}->${path.basename(x.to.fsPath)}`);

  check('definition: variable goes to its first assignment', JSON.stringify(await def(at(4, 'total', 1))) === '["nav_demo.m:2:2"]', JSON.stringify(await def(at(4, 'total', 1))));
  check('definition: local function', JSON.stringify(await def(at(4, 'nav_twice'))) === '["nav_demo.m:13:13"]', JSON.stringify(await def(at(4, 'nav_twice'))));
  check('definition: parameter', JSON.stringify(await def(at(14, 'x'))) === '["nav_demo.m:13:23"]', JSON.stringify(await def(at(14, 'x'))));
  check('definition: function file via Octave which', JSON.stringify(await def(at(8, 'debug_helper'))) === '["debug_helper.m:0:15"]', JSON.stringify(await def(at(8, 'debug_helper'))));
  check('definition: nothing for a built-in', (await def(at(10, 'numel'))).length === 0, JSON.stringify(await def(at(10, 'numel'))));

  const totalRefs = await refs(at(2, 'total'));
  check('references: variable in its own scope only (no field, string or other function)',
    JSON.stringify(totalRefs) === JSON.stringify(['nav_demo.m:2:2', 'nav_demo.m:4:12', 'nav_demo.m:4:4', 'nav_demo.m:6:12', 'nav_demo.m:8:19']), JSON.stringify(totalRefs));
  const twiceRefs = await refs(at(4, 'nav_twice'));
  check('references: local function with @handle and feval string',
    JSON.stringify(twiceRefs) === JSON.stringify(['nav_demo.m:10:14', 'nav_demo.m:13:13', 'nav_demo.m:4:20', 'nav_demo.m:9:7']), JSON.stringify(twiceRefs));
  const helperRefs = await refs(at(8, 'debug_helper'));
  check('references: function across workspace files',
    ['debug_helper.m:0:15', 'debug_demo.m:6:8', 'hover_demo.m:9:4', 'nav_demo.m:8:6'].every(x => helperRefs.includes(x)), JSON.stringify(helperRefs));

  const prep = (p: vscode.Position) => Promise.resolve(vscode.commands.executeCommand('vscode.prepareRename', uri, p));
  check('prepareRename: refuses struct fields', /field/i.test(await err(prep(at(6, 'total')))), await err(prep(at(6, 'total'))));
  check('prepareRename: refuses built-in functions', /not defined in this workspace/.test(await err(prep(at(10, 'numel')))), await err(prep(at(10, 'numel'))));
  check('prepareRename: refuses keywords', /keyword/.test(await err(prep(at(3, 'for')))), await err(prep(at(3, 'for'))));
  check('prepareRename: refuses strings', (await err(prep(at(7, 'total')))) !== '', await err(prep(at(7, 'total'))));
  const p0 = await prep(at(2, 'total')) as { range: vscode.Range; placeholder: string } | undefined;
  check('prepareRename: variable', p0?.placeholder === 'total' && p0.range.start.character === 2, JSON.stringify(p0));

  let e = await rename(at(2, 'total'), 'grand_total');
  check('rename: variable in its scope', JSON.stringify(edits(e)) === JSON.stringify(
    ['nav_demo.m:2:2', 'nav_demo.m:4:12', 'nav_demo.m:4:4', 'nav_demo.m:6:12', 'nav_demo.m:8:19'].map(x => x + '=grand_total')), JSON.stringify(edits(e)));
  check('rename: invalid new name is refused', /not a valid Octave name/.test(await err(rename(at(2, 'total'), 'end'))), await err(rename(at(2, 'total'), 'end')));
  e = await rename(at(13, 'nav_twice'), 'nav_double');
  check('rename: local function in this file only, no file rename',
    edits(e).length === 4 && edits(e).every(x => x.startsWith('nav_demo.m:') && x.endsWith('=nav_double')) && fileOps(e).length === 0, JSON.stringify([edits(e), fileOps(e)]));
  e = await rename(at(8, 'debug_helper'), 'dbg_helper2');
  const files = new Set(edits(e).map(x => x.split(':')[0]));
  check('rename: workspace function edits every caller and its function line',
    ['debug_helper.m', 'debug_demo.m', 'hover_demo.m', 'nav_demo.m'].every(f => files.has(f)) && edits(e).includes('debug_helper.m:0:15=dbg_helper2'), JSON.stringify(edits(e)));
  check('rename: workspace function renames its file', JSON.stringify(fileOps(e)) === '["debug_helper.m->dbg_helper2.m"]', JSON.stringify(fileOps(e)));

  // While Octave is busy, a function file is found in the workspace instead.
  await vscode.window.showTextDocument(vscode.Uri.file(path.join(testDir, 'long_loop.m')));
  const busyRun = Promise.resolve(vscode.commands.executeCommand('octave.runFile'));
  for (const end = Date.now() + 5000; api.session.state !== 'busy' && Date.now() < end;) { await sleep(50); }
  const t0 = Date.now();
  const busyDef = await def(at(8, 'debug_helper'));
  check('definition while Octave is busy: workspace file, no wait', JSON.stringify(busyDef) === '["debug_helper.m:0:15"]' && Date.now() - t0 < 3000,
    `${JSON.stringify(busyDef)} ${Date.now() - t0} ms, state ${api.session.state}`);
  await vscode.commands.executeCommand('octave.interrupt');
  await timeout(busyRun, 10000);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
}

/** 0.5.0: sections with their own line numbers, the F5 question, queued commands, the folder, .mat files, Enter. */
async function parityTests(api: OctaveExtensionApi, probe: (expr: string) => Promise<string>): Promise<void> {
  const cfg = vscode.workspace.getConfiguration('octave');
  await cfg.update('commandWindow.view', 'webview', vscode.ConfigurationTarget.Global);
  const cw = api.commandWindow;
  type Snap = import('../src/commandWindow/protocol').Snapshot;
  await vscode.commands.executeCommand('octave.showTerminal');
  for (let i = 0; i < 100 && !cw.isReady; i++) { await sleep(100); }
  const snap = async () => (await cw.test({ kind: 'snapshot' })) as Snap;
  const until = async (f: (s: Snap) => boolean, ms = 15000) => {
    const end = Date.now() + ms;
    let s = await snap();
    while (Date.now() < end && !(s && f(s))) { await sleep(100); s = await snap(); }
    return s;
  };
  const poll = async <T>(f: () => T | undefined | false, ms = 15000): Promise<T | undefined> => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const v = f(); if (v) { return v; } await sleep(100); }
    return undefined;
  };
  const type = (text: string) => cw.test({ kind: 'type', text });
  const key = (k: import('../src/commandWindow/protocol').TestKey) => cw.test({ kind: 'key', key: k });
  const clear = () => vscode.commands.executeCommand('octave.commandWindow.clear');
  const run = (c: string) => timeout(Promise.resolve(vscode.commands.executeCommand(c)), 30000);
  const history = () => (cw as any).history as string[];
  const dir = path.join(fs.realpathSync.native(os.tmpdir()), `octave-it-parity-${process.pid}`, 'project');
  fs.mkdirSync(dir, { recursive: true });
  const cwd0 = await probe('pwd');

  // ---- sections ----
  const file = path.join(dir, 'zz_par.m');
  fs.writeFileSync(file, [
    'p_a = 1;',                     // 1
    '%% Calls a function below',    // 2
    'p_b = p_twice(p_a)',           // 3
    'p_f = @(x) p_twice(x) + 1;',   // 4
    '%% Fails',                     // 5
    'p_c = 1;',                     // 6
    'p_d = p_missing + 1;',         // 7
    '%% Functions',                 // 8
    'function y = p_twice(x)',      // 9
    '  y = 2 * x;',                 // 10
    'end',                          // 11
  ].join(EOL) + EOL);
  const uri = vscode.Uri.file(file);
  const ed = await vscode.window.showTextDocument(uri);
  const at = (line: number) => { ed.selection = new vscode.Selection(line - 1, 0, line - 1, 0); };
  const refocus = () => vscode.window.showTextDocument(uri);
  await api.session.execute('clear all; p_a = 4;');
  at(3);
  let t0 = Date.now();
  await run('octave.runSection');
  log(`section: ran in ${Date.now() - t0} ms`);
  check('section: calls a function defined further down', (await probe('p_b')) === '8', await probe('p_b'));
  at(6);
  await refocus(); await clear();
  await run('octave.runSection');
  check('section: function handles made in a section keep working', (await probe('p_f(3)')) === '7', await probe('p_f(3)'));
  check('section: current folder is unchanged', (await probe('pwd')) === cwd0, await probe('pwd'));
  let s = await snap();
  check('section: an error names the line of the file', /zz_par_section_\d+ at line 7/.test(s.text) && !/__vsc_/.test(s.text), s.text);
  const link = s.links.findIndex(l => /zz_par_section_\d+$/.test(l.func ?? ''));
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await cw.test({ kind: 'clickLink', index: link });
  const opened = await poll(() => vscode.window.activeTextEditor?.document.uri.fsPath === uri.fsPath && vscode.window.activeTextEditor);
  check('section: the error link opens the file at that line', !!opened && opened.selection.active.line === 6, `${link} ${opened?.selection.active.line}`);
  const ed2 = await refocus();
  const at2 = (a: number, b = a, col = 0) => { ed2.selection = new vscode.Selection(a - 1, 0, b - 1, col); };
  at2(3);
  await run('octave.runSelection');
  check('selection: a single line calls a function of the file', (await probe('p_b')) === '8' && history().at(-1) === 'p_b = p_twice(p_a)', JSON.stringify(history().slice(-2)));
  check('completion does not offer the temporary scripts', !(await api.session.completeNames('zz_par'))?.some(([n]) => /_section_|_functions_/.test(n)));

  // ---- breakpoints in sections ----
  const events: { event: string; body?: any }[] = [];
  const tracker = vscode.debug.registerDebugAdapterTrackerFactory('octave', {
    createDebugAdapterTracker: () => ({ onDidSendMessage: (m: any) => { if (m.type === 'event') { events.push(m); } } }),
  });
  const stopped = (n: number) => poll(() => events.slice(n).find(e => e.event === 'stopped'));
  const bp = (line: number) => new vscode.SourceBreakpoint(new vscode.Location(uri, new vscode.Position(line - 1, 0)));
  const frames = async () => (await vscode.debug.activeDebugSession?.customRequest('stackTrace', { threadId: 1 }))?.stackFrames as any[] ?? [];
  vscode.debug.addBreakpoints([bp(3), bp(10)]);
  await sleep(500);
  let n = events.length;
  at2(3);
  await api.session.execute('clear p_b p_f');
  await refocus();
  void vscode.commands.executeCommand('octave.runSection');
  let ev = await stopped(n);
  let st = await frames();
  check('section: stops at a breakpoint in it', ev?.body?.reason === 'breakpoint' && st[0]?.line === 3 && st[0]?.source?.path === uri.fsPath && st.length === 1,
    JSON.stringify([ev?.body, st]));
  n = events.length;
  await vscode.debug.activeDebugSession?.customRequest('continue', { threadId: 1 });
  ev = await stopped(n);
  st = await frames();
  check('section: stops at a breakpoint in a function it calls', st[0]?.name === 'p_twice' && st[0]?.line === 10 && st[0]?.source?.path === uri.fsPath && st[1]?.line === 3,
    JSON.stringify(st));
  vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
  vscode.debug.addBreakpoints([bp(4)]);   // while stopped: the running section gets it too
  await sleep(800);
  n = events.length;
  await vscode.debug.activeDebugSession?.customRequest('continue', { threadId: 1 });
  ev = await stopped(n);
  st = await frames();
  check('section: a breakpoint added while stopped works', st[0]?.line === 4, JSON.stringify(st));
  const ended = new Promise<void>(res => { const d = vscode.debug.onDidTerminateDebugSession(() => { d.dispose(); res(); }); });
  for (let i = 0; i < 3 && vscode.debug.activeDebugSession; i++) {   // off the end of the section
    n = events.length;
    await vscode.debug.activeDebugSession.customRequest('next', { threadId: 1 });
    await Promise.race([ended, poll(() => events.slice(n).some(e => e.event === 'stopped'), 5000)]);
    log(`step: ${api.session.state} ${JSON.stringify((await frames().catch(() => [])).map(f => [f.name, f.line]))}`);
  }
  check('section: stepping off the end finishes it', (await timeout(ended, 10000)) !== 'timeout' && !!(await poll(() => api.session.state === 'idle')), api.session.state);
  vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
  await sleep(500);
  n = events.length;
  check('section: no stop after the breakpoints are gone', (await probe('p_f(1)')) === '3' && !events.slice(n).some(e => e.event === 'stopped'));
  tracker.dispose();

  // ---- colours of warnings ----
  await clear();
  await api.session.execute('warning("w one\\nw two"); error("after it");');
  s = await until(x => x.mode === 'ready' && /after it/.test(x.text));
  check('warning: every line is yellow, the error after it red', /w one[^]*w two/.test(s.warningText) && /after it/.test(s.errorText) && !/w two/.test(s.errorText),
    JSON.stringify([s.warningText, s.errorText]));

  // ---- F5 ----
  const asked: string[] = [];
  let answer: string | undefined;
  api.dialogs.warning = async (t, ...b) => { asked.push(`${t} [${b.join(', ')}]`); return answer; };
  await refocus(); await api.session.execute('clear all');
  await run('octave.runFile');
  check('F5: asks for a file that is not on the path; nothing runs without an answer', asked.length === 1 && /\[Add to Path, Change Folder\]$/.test(asked[0])
    && (await probe('exist("p_a")')) === '0', JSON.stringify(asked));
  answer = 'Add to Path';
  await refocus(); await clear();
  await run('octave.runFile');
  s = await until(x => x.mode === 'ready' && /defined further down/.test(x.text), 5000);
  check('F5: Add to Path runs it; the current folder stays', (await probe('p_a')) === '1' && (await probe('pwd')) === cwd0);
  check('F5: says that a function is defined too late', /p_twice is defined further down in zz_par\.m \(line 9\)/.test(s.text), s.text.slice(-300));
  await refocus();
  await run('octave.runFile');
  check('F5: does not ask again', asked.length === 2, String(asked.length));
  await api.session.execute('clear p_a');
  await type(history().at(-1) ?? '');
  await key('Enter');
  await until(x => x.mode === 'ready' && x.input === '');
  await sleep(300);
  check('F5: the name in the history runs the file again', history().at(-1) === 'zz_par' && (await probe('p_a')) === '1', JSON.stringify(history().slice(-1)));
  await api.session.execute(`rmpath('${fwd(dir)}')`);
  answer = 'Change Folder';
  await refocus();
  await run('octave.runFile');
  check('F5: Change Folder', fwd(await probe('pwd')).toLowerCase() === fwd(dir).toLowerCase(), await probe('pwd'));
  const desc = () => ((cw as any).view as vscode.WebviewView | undefined)?.description ?? '';
  check('folder: shown in the title', !!(await poll(() => /octave-it-parity-\d+.project$/.test(desc()), 5000)), desc());
  await api.session.execute(`cd('${fwd(cwd0)}')`);
  check('folder: follows cd', !!(await poll(() => desc() && !/parity/.test(desc()), 5000)), desc());

  // ---- queued commands ----
  await clear();
  await type('p_t = tic; while toc(p_t) < 4, end'); await key('Enter');
  await until(x => x.mode === 'busy');
  await type('p_q1 = 1'); await key('Enter');
  await type('p_q2 = 2'); await key('Enter');
  await refocus(); at2(3);
  void vscode.commands.executeCommand('octave.runSection');
  s = await until(x => x.queued.length === 3, 3000);
  check('queue: waiting commands are shown', s.queued.length === 3 && s.queued[0] === 'p_q1 = 1' && /^% section/.test(s.queued[2]), JSON.stringify(s.queued));
  await cw.test({ kind: 'cancelQueued', index: 0 });
  s = await until(x => x.queued.length === 2, 3000);
  check('queue: x drops one', s.queued[0] === 'p_q2 = 2', JSON.stringify(s.queued));
  s = await until(x => x.mode === 'ready' && x.queued.length === 0);
  await sleep(500);
  check('queue: the others run and leave the list', s.queued.length === 0 && (await probe('[exist("p_q1") exist("p_q2") p_b]')) === '0  1  2', await probe('[exist("p_q1") exist("p_q2") p_b]'));
  await type('p_t = tic; while toc(p_t) < 20, end'); await key('Enter');
  await until(x => x.mode === 'busy');
  await type('p_q3 = 3'); await key('Enter');
  await until(x => x.queued.length === 1, 3000);
  await cw.test({ kind: 'clickStop' });
  s = await until(x => x.mode === 'ready');
  check('queue: Stop drops what waits', s.queued.length === 0 && (await probe('exist("p_q3")')) === '0', JSON.stringify(s.queued));

  // ---- Enter and Tab with the completion list ----
  await api.session.query('zz_long_one = 1; zz_long = 2;');
  await type('zz_lo'); await key('Ctrl-Space');
  s = await until(x => x.completions.length > 1, 5000);
  check('completion: nothing is selected when the list opens', s.completions.length > 1 && s.completionSelected === -1, JSON.stringify([s.completions, s.completionSelected]));
  await key('Escape'); await key('Escape');
  await type('zz_long'); await key('Ctrl-Space');
  await until(x => x.completions.length > 1, 5000);
  await clear(); await key('Enter');
  s = await until(x => x.mode === 'ready' && /zz_long = 2/.test(x.text), 5000);
  check('completion: Enter runs what is typed', /^>> zz_long$/m.test(s.text) && s.input === '', s.text);
  await type('zz_lo'); await key('Ctrl-Space');
  await until(x => x.completions.length > 1, 5000);
  await key('ArrowDown'); await key('Enter');
  s = await snap();
  check('completion: Enter takes an entry picked with the arrow keys', /^zz_long/.test(s.input), s.input);
  await key('Escape'); await key('Escape');

  // ---- .mat files ----
  const mat = path.join(dir, "it's data.mat");
  await api.session.execute(`p_mat = 77; save('-mat', '${fwd(mat).replace(/'/g, "''")}', 'p_mat'); clear p_mat`);
  await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(mat), 'octave.matFile', { preview: true });
  await sleep(1500);
  check('.mat: a preview does not load it', (await probe('exist("p_mat")')) === '0');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(mat), { preview: false });
  await poll(() => !vscode.window.tabGroups.all.some(g => g.tabs.length), 8000);
  await poll(() => api.session.state === 'idle');
  await sleep(500);
  check('.mat: opening it loads it and closes the tab', (await probe('exist("p_mat")')) === '1' && !vscode.window.tabGroups.all.some(g => g.tabs.length));
  await api.session.execute('clear p_mat');
  await vscode.commands.executeCommand('octave.loadMatFile', vscode.Uri.file(mat));
  await sleep(500);
  check('.mat: Load into Octave in the Explorer menu', (await probe('p_mat')) === '77');
  await api.session.execute(`clear p_mat; cd('${fwd(dir)}')`);
  const r = await cw.test({ kind: 'dropFile', name: path.basename(mat), base64: fs.readFileSync(mat).toString('base64'), lastModified: fs.statSync(mat).mtimeMs });
  await sleep(1500);
  check('.mat: a file dropped on the Command Window is loaded from where it is', (await probe('p_mat')) === '77' && r?.inputChanged === false, JSON.stringify(r));
  s = await snap();
  check('.mat: the drop runs load with its path', s.text.toLowerCase().includes(`load('${fwd(mat).replace(/'/g, "''")}')`.toLowerCase()), s.text.slice(-200));
  await api.session.execute(`cd('${fwd(cwd0)}')`);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  api.dialogs.warning = async (_t, ...b) => b.find(x => x === 'Add to Path') ?? b[0];
  await cfg.update('commandWindow.view', 'terminal', vscode.ConfigurationTarget.Global);
}

/** Format Document on a badly indented file; syntax-error diagnostics after open/save, without running the file. */
async function formatAndDiagnosticsTests(api: OctaveExtensionApi, probe: (expr: string) => Promise<string>): Promise<void> {
  const dir = path.join(fs.realpathSync.native(os.tmpdir()), `octave-it-fmt-${process.pid}`);
  fs.mkdirSync(dir, { recursive: true });
  const poll = async <T>(fn: () => T | undefined | false, ms = 15000): Promise<T | undefined> => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const v = fn(); if (v) { return v; } await sleep(100); }
    return undefined;
  };

  // ---- formatting ----
  const fmtFile = path.join(dir, 'zz_fmt_fixture.m');
  fs.writeFileSync(fmtFile, [
    'function r=zz_fmt_fixture(x)',
    'r=0;',
    '        for k=1:numel(x)',
    'if x(k)>0 % positive',
    '     r=r+x(end);',
    '  else',
    'switch k',
    'case 1',
    "s='if end';",
    '   otherwise',
    'A=[1 -2',
    '3 4];',
    'end',
    'end',
    '    end',
    'end',
  ].join(EOL) + EOL);
  const fmtDoc = await vscode.workspace.openTextDocument(fmtFile);
  await vscode.window.showTextDocument(fmtDoc);
  const edits = await vscode.commands.executeCommand<vscode.TextEdit[]>('vscode.executeFormatDocumentProvider', fmtDoc.uri,
    { tabSize: 2, insertSpaces: true });
  const we = new vscode.WorkspaceEdit();
  we.set(fmtDoc.uri, edits ?? []);
  await vscode.workspace.applyEdit(we);
  const expected = [
    'function r = zz_fmt_fixture(x)',
    '  r = 0;',
    '  for k = 1:numel(x)',
    '    if x(k)>0 % positive',
    '      r = r+x(end);',
    '    else',
    '      switch k',
    '        case 1',
    "          s = 'if end';",
    '        otherwise',
    '          A = [1 -2',
    '            3 4];',
    '      end',
    '    end',
    '  end',
    'end',
    '',
  ].join(EOL);
  const got = fmtDoc.getText().replace(/\r\n/g, '\n');
  check('format: Format Document re-indents and spaces assignments', got === expected, JSON.stringify(got));
  const sel = await vscode.commands.executeCommand<vscode.TextEdit[]>('vscode.executeFormatRangeProvider', fmtDoc.uri,
    new vscode.Range(0, 0, 3, 0), { tabSize: 2, insertSpaces: true });
  check('format: formatted text is stable (no range edits left)', !sel || sel.length === 0, JSON.stringify(sel));
  await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');

  // ---- syntax diagnostics ----
  await api.session.execute('clear zz_syntax_ran');
  const badFile = path.join(dir, 'zz_syntax_bad.m');
  const badText = ['zz_syntax_ran = 1;', "disp('ZZ_SYNTAX_RAN')", 'if true', '  y = 1 +* 2;', 'end', ''].join(EOL);
  fs.writeFileSync(badFile, badText);
  const uri = vscode.Uri.file(badFile);
  const editor = await vscode.window.showTextDocument(uri);
  const diags = () => vscode.languages.getDiagnostics(uri).filter(d => d.source === 'octave');
  let d = await poll(() => diags().length ? diags() : undefined);
  check('diagnostics: syntax error shown after open', !!d && d[0].range.start.line === 3 && d[0].severity === vscode.DiagnosticSeverity.Error,
    JSON.stringify(d?.map(x => [x.range.start.line, x.range.start.character, x.range.end.character, x.message])));
  check('diagnostics: the column points at the offending token', !!d && d[0].range.start.character === 9, JSON.stringify(d?.[0].range));
  check('diagnostics: the checked script was not run', (await probe('exist("zz_syntax_ran")')) === '0', await probe('exist("zz_syntax_ran")'));
  check('diagnostics: nothing printed in the Command Window', !/ZZ_SYNTAX_RAN/.test(api.session.terminalText()));

  // Fix and save: the error goes away.
  await editor.edit(e => e.replace(new vscode.Range(3, 0, 3, editor.document.lineAt(3).text.length), '  y = 1 * 2;'));
  await editor.document.save();
  const cleared = await poll(() => diags().length === 0);
  check('diagnostics: cleared after fixing and saving', !!cleared, JSON.stringify(diags().map(x => x.message)));

  // Break it again while Octave is busy: checked once Octave is idle again.
  const busy = api.session.execute('zz_t0 = tic; while toc(zz_t0) < 3, end; clear zz_t0');
  await sleep(500);
  await editor.edit(e => e.insert(new vscode.Position(4, 0), 'x = [1 2;\n'));
  await editor.document.save();
  await sleep(1000);
  const whileBusy = diags().length;
  await busy;
  d = await poll(() => diags().length ? diags() : undefined);
  check('diagnostics: a save while Octave is busy is checked when it is idle again', whileBusy === 0 && !!d,
    `while busy: ${whileBusy}, after: ${JSON.stringify(d?.map(x => [x.range.start.line, x.message]))}`);
  check('diagnostics: still not run', (await probe('exist("zz_syntax_ran")')) === '0');

  // Closing the file clears its diagnostics.
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  await poll(() => diags().length === 0, 5000);
  check('diagnostics: cleared when the file is closed', diags().length === 0);
  await vscode.window.showTextDocument(uri);
  d = await poll(() => diags().length ? diags() : undefined);
  check('diagnostics: checked again when the file is reopened', !!d);
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Variable viewer (Open Variable): grids, pages, structs, cells, refresh, cleared variables and debug frames. */
async function variableViewerTests(api: OctaveExtensionApi, testDir: string): Promise<void> {
  const V = api.viewers;
  const cfg = vscode.workspace.getConfiguration('octave');
  const waitFor = async <T>(fn: () => T | undefined | false | Promise<T | undefined | false>, ms = 10000): Promise<T | undefined> => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) { return v; }
      if (Date.now() > end) { return undefined; }
      await sleep(100);
    }
  };
  const open = async (expr: string, arg: unknown = expr) => {
    await vscode.commands.executeCommand('octave.workspace.open', arg);
    const p = V.get(expr);
    await waitFor(() => p?.isReady, 10000);
    return p;
  };
  type Panel = NonNullable<ReturnType<typeof V.get>>;
  const snap = (p?: Panel): Promise<any> => p ? p.test({ kind: 'snapshot' }) : Promise.resolve(undefined);
  const snapUntil = async (p: Panel | undefined, f: (s: any) => boolean, ms = 10000) => {
    let s: any;
    await waitFor(async () => { s = await snap(p); return !!s && f(s); }, ms);
    return s;
  };
  const cell = (p: Panel | undefined, row: number, col: number, ms = 10000): Promise<string | undefined> =>
    waitFor(async () => (p ? ((await p.test({ kind: 'cell', row, col })) as string | null) ?? undefined : undefined), ms);
  const cellIs = async (p: Panel | undefined, row: number, col: number, want: string | RegExp, ms = 10000) => {
    let last: string | undefined;
    await waitFor(async () => {
      last = p ? ((await p.test({ kind: 'cell', row, col })) as string | null) ?? undefined : undefined;
      return last !== undefined && (typeof want === 'string' ? last === want : want.test(last));
    }, ms);
    return last;
  };
  const tabs = (label: string) => vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(t => t.label === label).length;

  await api.session.execute([
    'clear all; vv_A = reshape(1:12, 3, 4) + 0.5; vv_A(2,3) = NaN; vv_A(3,4) = -Inf;',
    'vv_B = reshape(1:4e6, 2000, 2000); vv_B(1999,1998) = pi;',
    'vv_z = [1+2i, 3-4i; -0.5i, 2]; vv_i = int8([-128 127; 5 6]); vv_q = int64(9223372036854775807);',
    'vv_L = [true false; false true]; vv_ch = ["ab"; "cd"]; vv_str = "hello"; vv_f = @(x) x.^2;',
    'vv_T = reshape(1:24, 2, 3, 4); vv_s.alpha = 1; vv_s.data = magic(3); vv_c = {1, "two"; [1 2 3], {4}};',
    'vv_S = sparse([1 3], [2 2], [5 6], 4, 4); vv_SB = sparse([1 5e4], [2 1e5], [7 8], 1e5, 1e5);',
  ].join(' '));

  // A small matrix: values, NaN/Inf, headers; one tab per expression.
  let p = await open('vv_A');
  check('viewer: opens a tab titled with the expression', !!p?.isReady && tabs('vv_A') === 1, String(tabs('vv_A')));
  let s = await snapUntil(p, x => x.state === 'ok');
  check('viewer: 3x4 matrix grid', s?.kind === 'grid' && JSON.stringify(s.dims) === '[3,4]' && JSON.stringify(s.headerCols) === '["1","2","3","4"]',
    JSON.stringify(s));
  const a11 = await cellIs(p, 1, 1, '1.5000');
  const a23 = await cellIs(p, 2, 3, 'NaN');
  const a34 = await cellIs(p, 3, 4, '-Inf');
  const a31 = await cellIs(p, 3, 1, '3.5000');
  check('viewer: cell values (format short, NaN, -Inf)', a11 === '1.5000' && a23 === 'NaN' && a34 === '-Inf' && a31 === '3.5000', `${a11} ${a23} ${a34} ${a31}`);
  await open('vv_A');
  check('viewer: opening again reuses the tab', tabs('vv_A') === 1 && V.get('vv_A') === p);

  // A 2000x2000 matrix: opens fast, scrolling fetches the block that is shown.
  let t0 = Date.now();
  p = await open('vv_B');
  const b11 = await cellIs(p, 1, 1, '1');
  const openMs = Date.now() - t0;
  check('viewer: 2000x2000 matrix opens fast', b11 === '1' && openMs < 4000, `${openMs} ms to the first cell`);
  t0 = Date.now();
  const pos = await p?.test({ kind: 'scrollTo', row: 1990, col: 1990 });
  const far0 = await cellIs(p, 1990, 1990, '3979990');
  const scrollMs = Date.now() - t0;
  await p?.test({ kind: 'scrollTo', row: 2000, col: 2000 });  // columns may have widened meanwhile
  const far = far0 && await cellIs(p, 1999, 2000, '3999999');
  const farPi = await cellIs(p, 1999, 1998, /^3\.1416/);
  const sf = await snap(p);
  check('viewer: scrolling fetches the right far block', far === '3999999' && !!farPi,
    `${JSON.stringify(pos)} ${far} ${farPi} ${scrollMs} ms; columns ${sf?.headerCols?.[0]}..${sf?.headerCols?.slice(-1)[0]}, ${sf?.pending} pending`);
  // A fast scroll across many positions: the block finally in view must not wait behind those scrolled past.
  for (let i = 1; i <= 60; i++) {
    void p?.test({ kind: 'scrollTo', row: 1 + i * 30, col: 1 + i * 25 });
    await sleep(15);
  }
  t0 = Date.now();
  await p?.test({ kind: 'scrollTo', row: 1500, col: 1200 });
  const fast = await cellIs(p, 1500, 1200, '2399500', 5000);
  const fastMs = Date.now() - t0;
  check('viewer: after a fast scroll the cells in view load quickly', fast === '2399500' && fastMs < 1500, `${fast} after ${fastMs} ms`);
  s = await snap(p);
  check('viewer: only visible cells are rendered', s?.rendered > 0 && s.rendered < 5000, `${s?.rendered} cells`);
  const copied = await p?.test({ kind: 'copy', r0: 1998, c0: 1998, r1: 1999, c1: 1999 });
  check('viewer: copy as tab-separated full-precision text', copied === '3995998\t3997998\n3.141592653589793\t3997999'
    && (await vscode.env.clipboard.readText()) === copied, JSON.stringify(copied));
  if (process.env.OCTAVE_IT_BASE) {
    await sleep(500);
    try {
      require('child_process').execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
        path.join(testDir, '..', 'scripts', 'capture-window.ps1'), '-Title', 'vv_B', '-Out', path.join(process.env.OCTAVE_IT_BASE, 'viewer.png')], { windowsHide: true });
    } catch (e) { console.log('screenshot failed', e); }
  }

  // Other element types.
  p = await open('vv_z');
  check('viewer: complex numbers (format per column)', (await cellIs(p, 1, 2, '3 - 4i')) === '3 - 4i'
    && (await cellIs(p, 2, 1, '0.0000 - 0.5000i')) === '0.0000 - 0.5000i', `${await cell(p, 1, 2)} | ${await cell(p, 2, 1)}`);
  p = await open('vv_i');
  check('viewer: int8', (await cellIs(p, 1, 1, '-128')) === '-128' && (await cell(p, 1, 2)) === '127');
  p = await open('vv_q');
  check('viewer: int64 keeps all digits', (await cellIs(p, 1, 1, '9223372036854775807')) === '9223372036854775807', await cell(p, 1, 1));
  p = await open('vv_L');
  check('viewer: logical', (await cellIs(p, 1, 2, '0')) === '0' && (await cell(p, 2, 2)) === '1');
  p = await open('vv_ch');
  check('viewer: char matrix', (await cellIs(p, 2, 1, 'c')) === 'c' && (await cell(p, 1, 2)) === 'b');
  p = await open('vv_str');
  s = await snapUntil(p, x => x.state === 'ok');
  check('viewer: a string shows as text', s?.kind === 'text' && s.text === 'hello', JSON.stringify(s));
  p = await open('vv_f');
  s = await snapUntil(p, x => x.state === 'ok');
  check('viewer: function handle shows as text', s?.kind === 'text' && /@\(x\) x \.\^ 2/.test(s.text), JSON.stringify(s?.text));
  p = await open('vv_S');
  check('viewer: small sparse matrix shown dense', (await cellIs(p, 1, 2, '5')) === '5' && (await cell(p, 1, 1)) === '0');
  p = await open('vv_SB');
  s = await snapUntil(p, x => x.state === 'ok');
  check('viewer: huge sparse matrix as (row, column, value)', s?.kind === 'list' && JSON.stringify(s.headerCols) === '["Row","Column","Value"]'
    && (await cellIs(p, 2, 2, '100000')) === '100000' && (await cell(p, 2, 3)) === '8', JSON.stringify(s?.headerCols));

  // N-D: page selector.
  p = await open('vv_T');
  await cellIs(p, 1, 1, '1');
  const label = await p?.test({ kind: 'setPage', page: 3 });
  check('viewer: 3-D page switch', label === '(:,:,3)' && (await cellIs(p, 1, 1, '13')) === '13' && (await cell(p, 2, 3)) === '18',
    `${label} ${await cell(p, 1, 1)}`);

  // Struct: fields, open a field in its own tab (here from a Workspace view item).
  const roots = await waitFor(async () => {
    await vscode.commands.executeCommand('octave.workspace.focus');
    const r = await api.workspace.getChildren();
    return r.some(v => v.name === 'vv_s') ? r : undefined;
  });
  const sVar = roots?.find(v => v.name === 'vv_s');
  p = await open('vv_s', sVar);
  s = await snapUntil(p, x => x.state === 'ok');
  check('viewer: struct fields (from the Workspace view)', s?.kind === 'struct' && s.fields.includes('alpha|1x1|double|1')
    && s.fields.some((f: string) => f.startsWith('data|3x3|double|')), JSON.stringify(s?.fields));
  const fieldExpr = await p?.test({ kind: 'openField', name: 'data' });
  const pd = await waitFor(() => V.get('vv_s.data')?.isReady && V.get('vv_s.data'));
  check('viewer: struct field opens in its own tab', fieldExpr === 'vv_s.data' && (await cellIs(pd, 1, 1, '8')) === '8' && tabs('vv_s.data') === 1,
    String(fieldExpr));

  // Cell array: summaries, open an element.
  p = await open('vv_c');
  s = await snapUntil(p, x => x.state === 'ok');
  check('viewer: cell array summaries', s?.kind === 'cells' && (await cellIs(p, 1, 2, '"two"')) === '"two"'
    && (await cell(p, 2, 1)) === '[1 2 3]', `${await cell(p, 1, 2)} | ${await cell(p, 2, 1)} | ${await cell(p, 2, 2)}`);
  const elExpr = await p?.test({ kind: 'open', row: 2, col: 1 });
  const pe = await waitFor(() => V.get('vv_c{2,1}')?.isReady && V.get('vv_c{2,1}'));
  check('viewer: cell element opens in its own tab', elExpr === 'vv_c{2,1}' && (await cellIs(pe, 1, 3, '3')) === '3', String(elExpr));

  // Busy: last values stay, with a note.
  p = await open('vv_A');
  const running = api.session.execute('pause(2.5)');
  s = await snapUntil(p, x => x.busy, 5000);
  check('viewer: busy note while Octave runs', !!s?.busy && /running/.test(s.message) && (await cell(p, 1, 1)) === '1.5000', JSON.stringify(s?.message));
  await running;
  s = await snapUntil(p, x => !x.busy, 5000);
  check('viewer: busy note goes away', s?.busy === false);

  // Refresh after a command typed in the (HTML) Command Window; message when the variable is cleared.
  const cw = api.commandWindow;
  await cfg.update('commandWindow.view', 'webview', vscode.ConfigurationTarget.Global);
  await vscode.commands.executeCommand('octave.showTerminal');
  await waitFor(() => cw.isReady, 15000);
  await vscode.commands.executeCommand('octave.workspace.open', 'vv_A');  // back to the front
  const submit = async (code: string) => { await cw.test({ kind: 'type', text: code }); await cw.test({ kind: 'key', key: 'Enter' }); };
  await submit('vv_A(1,1) = 99;');
  check('viewer: refreshes after a command in the Command Window', !!(await cellIs(p, 1, 1, /^99\.0+$/)), await cell(p, 1, 1));
  await submit('clear vv_A');
  s = await snapUntil(p, x => x.state === 'missing');
  check('viewer: cleared variable message', s?.state === 'missing' && /no longer exists/.test(s.message), JSON.stringify(s?.message));
  await submit('vv_A = [7 8 9];');
  check('viewer: comes back when the variable is defined again', (await cellIs(p, 1, 3, '9')) === '9', await cell(p, 1, 3));
  await submit('openvar vv_i');
  const pv = await waitFor(() => V.get('vv_i')?.isReady && V.get('vv_i'));
  check('viewer: openvar NAME in the Command Window opens it', (await cellIs(pv, 2, 1, '5')) === '5', await cell(pv, 2, 1));
  await submit('vv_o = [4 5 6]; open vv_o');
  const po = await waitFor(() => V.get('vv_o')?.isReady && V.get('vv_o'));
  check('viewer: open NAME of a variable opens it (as in MATLAB)', (await cellIs(po, 1, 2, '5')) === '5', await cell(po, 1, 2));
  await submit('openvar no_such_var_vv');
  const cwText = (await waitFor(async () => {
    const t = (await cw.test({ kind: 'snapshot' }))?.errorText as string | undefined;
    return t && /not a variable/.test(t) ? t : undefined;
  }, 5000)) ?? '';
  check('viewer: openvar of a missing variable is an error', /openvar: 'no_such_var_vv' is not a variable/.test(cwText) && !V.get('no_such_var_vv'), cwText.slice(-120));
  await cfg.update('commandWindow.view', 'terminal', vscode.ConfigurationTarget.Global);

  // Debug frame: a local variable of the function where the debugger stopped.
  const helperUri = vscode.Uri.file(path.join(testDir, 'debug_helper.m'));
  const before = vscode.debug.breakpoints;
  vscode.debug.removeBreakpoints(before);
  vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(helperUri, new vscode.Position(3, 0)))]);
  await sleep(800);
  await vscode.window.showTextDocument(vscode.Uri.file(path.join(testDir, 'debug_demo.m')));
  void vscode.commands.executeCommand('octave.runFile');
  const stopped = await waitFor(() => api.session.state === 'debug', 20000);
  p = await open('m');
  check('viewer: variable of the debug frame', !!stopped && (await cellIs(p, 2, 3, '6')) === '6', `${api.session.state} ${await cell(p, 2, 3)}`);
  const ds = vscode.debug.activeDebugSession;
  if (ds) { await ds.customRequest('continue', { threadId: 1 }); }
  await waitFor(() => api.session.state === 'idle', 15000);
  // The debugger may have put the stopped file's editor over the viewer tab; a hidden viewer refreshes when shown.
  p = await open('m');
  s = await snapUntil(p, x => x.state === 'missing');
  check('viewer: frame variable gone after the run', s?.state === 'missing', JSON.stringify(s?.state));
  vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
  vscode.debug.addBreakpoints(before);

  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await api.session.execute('clear -regexp ^vv_');
}
