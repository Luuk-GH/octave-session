// Drives the installed extension through short feature clips for the README GIFs (run with DEMO_SCRIPT=highlights.js
// DEMO_SCREEN=1 DEMO_W=1440 DEMO_H=900, and DEMO_WS=C:\demo\octave-demo so no personal path shows). Each scene becomes
// one GIF (make-gifs.py). DEMO_SCENES=a,b,... records only those scenes (each scene sets up its own state).
// Key captions go to <out>/captions.txt (scene, ms since the scene started, text); make-gifs.py draws them.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const vscode = require('vscode');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const ctl = process.env.DEMO_CTL;
const capFile = path.join(path.dirname(ctl), 'captions.txt');
const log = m => fs.appendFileSync(process.env.DEMO_LOG, `${new Date().toISOString()} ${m}\n`);
let scene = '';
let sceneStart = 0;
const rec = name => { fs.writeFileSync(ctl, name); scene = name; sceneStart = Date.now(); log(`scene ${name || '(pause)'}`); };
const cap = text => { if (scene) { fs.appendFileSync(capFile, `${scene}\t${Date.now() - sceneStart}\t${text}\n`); } };
const cmd = (id, ...a) => vscode.commands.executeCommand(id, ...a);
const wanted = process.env.DEMO_SCENES ? process.env.DEMO_SCENES.split(',') : undefined;
const want = name => !wanted || wanted.includes(name);

async function waitFor(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) { return v; } await sleep(100); }
  return undefined;
}

// Mouse moves through mouse.ps1 (parks the pointer off the window).
let mouseProc;
const mouseWaiters = [];
function mouse(line) {
  if (!mouseProc) {
    mouseProc = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
      path.join(__dirname, '..', 'mouse.ps1')], { stdio: ['pipe', 'pipe', 'inherit'] });
    let buf = '';
    mouseProc.stdout.on('data', d => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { log(`mouse ${buf.slice(0, i).trim()}`); buf = buf.slice(i + 1); mouseWaiters.shift()?.(); }
    });
  }
  return new Promise(res => { mouseWaiters.push(res); mouseProc.stdin.write(line + '\n'); });
}
const park = () => mouse('move 1900 1040');   // off the window (the pointer is not captured anyway)

exports.run = async function () {
  try { await scenes(); log('done'); } catch (e) { log(`ERROR ${e.stack || e}`); }
  rec('');
  mouseProc?.stdin.end();
  await sleep(500);
};

const octStr = s => `'${s.replace(/'/g, "''")}'`;

async function scenes() {
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const file = n => vscode.Uri.file(path.join(root, n));
  const ext = await waitFor(() => vscode.extensions.all.find(e => e.packageJSON?.name === 'octave-session'));
  const api = await ext.activate();
  const cw = api.commandWindow;
  const t = action => cw.test(action);
  const snap = () => t({ kind: 'snapshot' });
  const until = async (f, ms = 15000) => waitFor(async () => { const s = await snap(); return s && f(s) ? s : undefined; }, ms);
  const key = k => t({ kind: 'key', key: k });
  const typeSlow = async (text, ms = 70) => { for (const ch of text) { await t({ kind: 'type', text: ch }); await sleep(ms); } };
  const enter = async (settle = s => s.mode === 'ready') => { await key('Enter'); return until(settle); };
  const showEditor = (d, col) => vscode.window.showTextDocument(d, { preview: false, viewColumn: col });
  const hidden = line => api.session.query(line);

  // ---- setup (not recorded) ----
  await cmd('workbench.action.closeAllEditors');
  await cmd('workbench.view.explorer');
  await cmd('workbench.action.zoomReset');
  await cmd('workbench.action.zoomIn');
  const doc = await vscode.workspace.openTextDocument(file('analysis.m'));
  await showEditor(doc);
  await sleep(3000);                                       // window placement by the recorder
  await cmd('octave.showTerminal');
  await waitFor(() => cw.isReady, 20000);
  await until(s => s.mode === 'ready', 60000);
  await showEditor(doc);
  await cmd('octave.commandWindow.clear');
  await park();
  await sleep(800);
  const lines = doc.getText().split(/\r?\n/);

  // ---- 1. Run file, section, selection, run and advance (Workspace view on the side) ----
  if (want('run')) {
    await hidden('clear');
    await cmd('octave.workspace.focus');
    await cmd('octave.workspace.refresh');
    const ed = await showEditor(doc);
    ed.selection = new vscode.Selection(0, 0, 0, 0);
    await sleep(1200);
    rec('run');
    await sleep(1000);
    cap('F5  Run File');
    await cmd('octave.runFile');
    await until(s => /CBACCBAC/.test(s.text) && s.mode === 'ready');
    await sleep(1800);
    const grades = lines.findIndex(l => l.startsWith('%% Grades'));
    ed.selection = new vscode.Selection(grades + 2, 0, grades + 2, 0);
    await sleep(700);
    cap('Ctrl+Enter  Run Section');
    await cmd('octave.runSection');
    await until(s => /section "Grades"/.test(s.text) && s.mode === 'ready');
    await sleep(1500);
    const bLine = lines.findIndex(l => l.includes('data >= 80'));
    const col = lines[bLine].indexOf('data >= 80');
    ed.selection = new vscode.Selection(bLine, col, bLine, col + 'data >= 80'.length);
    await sleep(900);
    cap('F9  Run Selection');
    await cmd('octave.runSelection');
    await until(s => /ans =/.test(s.text) && s.mode === 'ready');
    await sleep(1800);
    ed.selection = new vscode.Selection(1, 0, 1, 0);
    await sleep(800);
    cap('Ctrl+Shift+Enter  Run Section and Advance');
    await cmd('octave.runSectionAndAdvance');
    await sleep(300);
    await until(s => s.mode === 'ready');
    await sleep(1300);
    await cmd('octave.runSectionAndAdvance');
    await sleep(300);
    await until(s => s.mode === 'ready');
    await sleep(2000);
    rec('');
  } else {
    await cmd('octave.runFile');
    await sleep(500);
    await until(s => s.mode === 'ready');
  }

  // ---- 2. Command Window: signature box, completion, path completion, history pop-up, error links ----
  if (want('commandwindow')) {
    const mat = (name, rows) => `# Created by Octave 11.1.0\n# name: ${name}\n# type: matrix\n# rows: ${rows.length}\n` +
      `# columns: ${rows[0].length}\n${rows.map(r => ' ' + r.join(' ')).join('\n')}\n\n\n`;
    const mk = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
    mk('data/experiment_01.mat', mat('signal', [[0.12, 0.48, 0.91, 0.67, 0.33]]));
    mk('data/experiment_02.mat', mat('signal', [[0.21, 0.55, 0.84, 0.72, 0.29]]) + mat('rate', [[250]]));
    mk('data/readings.csv', 'time,value\n0,1.2\n1,1.5\n2,1.1\n');
    mk('results/summary.mat', mat('peak', [[0.91]]));
    await hidden(`cd ${octStr(root)}`);
    await hidden('x = linspace(0, 10, 200); y = sin(x) .* exp(-x/4);');
    for (const h of ['x = linspace(0, 10, 200);', 'y = sin(x) .* exp(-x/4);', 'peak = max(y)', 'area = trapz(x, y)',
      'printf("peak %.3f\\n", peak)']) { cw.addHistory(h); }
    await cmd('octave.commandWindow.clear');
    await cmd('octave.commandWindow.focus');
    await sleep(500);
    rec('commandwindow');
    await sleep(700);
    cap('signature box  while you type a call');
    await typeSlow('t = linspace(');
    await sleep(1300);                                     // the forms, "start" in bold
    await typeSlow('0, ');
    await sleep(1100);                                     // the bold argument moves to "end"
    cap('Alt+↓  next form');
    await key('Alt-ArrowDown');
    await sleep(1300);
    await typeSlow('1, 5)');
    await sleep(500);
    await enter();
    await sleep(800);
    await typeSlow('s.');
    cap('Ctrl+Space  completion');
    await key('Ctrl-Space');
    await until(x => x.completions.length > 0, 5000);
    await sleep(1300);
    await key('ArrowDown');
    await sleep(450);
    await key('ArrowDown');
    await sleep(600);
    await key('Enter');                                    // accept the completion
    await sleep(500);
    await enter();
    await sleep(800);
    cap('file and folder names  in path arguments');
    await typeSlow("S = load('");
    await until(x => x.completions.length > 0, 5000);
    await sleep(1200);
    await typeSlow('d', 250);
    await sleep(700);
    await key('Enter');                                    // data/ : lists its contents
    await until(x => x.completions.some(c => /experiment/.test(c)), 5000);
    await sleep(1300);
    const items = (await snap()).completions;
    const target = items.findIndex(c => c.startsWith('experiment_02'));
    for (let i = 0; i < target; i++) { await key('ArrowDown'); await sleep(350); }
    await sleep(400);
    await key('Enter');
    await sleep(500);
    await typeSlow("')");
    await sleep(400);
    if ((await snap()).completions.length) { await key('Escape'); }
    await enter();
    await sleep(1000);
    await typeSlow('p', 200);
    await sleep(400);
    cap('↑  Command History: commands starting with p');
    await key('ArrowUp');
    await sleep(1800);
    cap('Shift+↑  select several');
    await key('Shift-ArrowUp');
    await sleep(600);
    await key('Shift-ArrowUp');
    await sleep(1300);
    cap('Enter  runs them in order');
    await key('Enter');
    await until(x => x.mode === 'ready' && /peak 0\.\d+/.test(x.text));
    await sleep(1500);
    await typeSlow('z = standardize(data)');
    await enter(x => x.mode === 'ready' && /sd/.test(x.errorText));
    await sleep(1500);
    const sn = await snap();
    const frame = sn.links.findIndex(l => l.func === 'standardize');
    cap('click  an error link opens the file at the line');
    await t({ kind: 'clickLink', index: frame });          // opens standardize.m at the error line
    await sleep(2200);
    rec('');
    await hidden(`cd ${octStr(root)}`);
  }

  // ---- 3. Debugging ----
  if (want('debug')) {
    await cmd('octave.commandWindow.clear');
    const fn = file('score_summary.m');
    vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(fn, new vscode.Position(3, 0)))]);
    await showEditor(doc);
    await sleep(500);
    rec('debug');
    await sleep(800);
    cap('F5  Run File');
    await cmd('octave.runFile');
    await until(x => x.mode === 'debug', 20000);
    await sleep(1800);
    cap('F10  Step Over');
    await cmd('workbench.action.debug.stepOver');
    await sleep(1700);
    await cmd('octave.commandWindow.focus');
    await typeSlow('x(1:3)');
    await enter(x => x.mode === 'debug');
    await sleep(1600);
    const fdoc = await vscode.workspace.openTextDocument(fn);
    const fed = await showEditor(fdoc);
    fed.selection = new vscode.Selection(5, 2, 5, 2);
    await sleep(800);
    cap('Ctrl+F10  Run to Cursor');
    await cmd('editor.debug.action.runToCursor');
    await sleep(2000);
    cap('F5  Continue');
    await cmd('workbench.action.debug.continue');
    await until(x => x.mode === 'ready');
    await sleep(1500);
    rec('');
    vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
    await cmd('workbench.action.closeAllEditors');
  }

  // ---- 4. Hover help in the editor ----
  if (want('hover')) {
    const hdoc = await vscode.workspace.openTextDocument(file('resample_signal.m'));
    await showEditor(hdoc);
    await cmd('octave.runFile');
    await sleep(500);
    await until(x => x.mode === 'ready');
    await cmd('workbench.action.closePanel');
    await cmd('workbench.action.closeSidebar');          // the hover gets the full width
    const hlines = hdoc.getText().split(/\r?\n/);
    const at = async (needle, lineHint) => {
      const ln = hlines.findIndex(l => l.includes(lineHint ?? needle));
      const c = hlines[ln].indexOf(needle) + 1;          // inside the word
      const ed = await showEditor(hdoc);
      ed.selection = new vscode.Selection(ln, c, ln, c);
    };
    const unhover = async () => { await cmd('editor.action.hideHover'); await sleep(300); };
    await at('linspace', 'tq =');
    await sleep(800);
    rec('hover');
    await sleep(900);
    cap('hover a function');
    await cmd('editor.action.showHover');
    await sleep(3300);
    await unhover();
    await at('interp1');
    await sleep(500);
    await cmd('editor.action.showHover', { focus: 'autoFocusImmediately' });
    await sleep(2200);
    cap('links: the manual page and the file');
    await cmd('editor.action.showHover', { focus: 'focusIfVisible' });
    for (let i = 0; i < 12; i++) { await cmd('editor.action.scrollDownHover').then(undefined, () => undefined); await sleep(120); }
    await cmd('editor.action.goToBottomHover').then(undefined, () => undefined);
    await sleep(2400);
    await unhover();
    await at('tq', 'tq =');
    await sleep(600);
    cap('hover a variable');
    await cmd('editor.action.showHover');
    await sleep(2200);
    await unhover();
    await at('yq', 'err =');
    await sleep(500);
    await cmd('editor.action.showHover');
    await sleep(2600);
    rec('');
  }
}
