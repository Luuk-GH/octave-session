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

// Real mouse clicks (context menus and the view's title-bar menus have no API), through mouse.ps1.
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
// After a click, onto a blank part of the Workspace view: a jump off the window leaves VS Code thinking the pointer is
// still over the clicked row, and its tooltip opens there.
const parkInView = () => mouse('move 200 700');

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
  const clearInput = async () => { for (let i = 0; i < 3 && (await snap())?.input; i++) { await key('Escape'); } };
  const enter = async (settle = s => s.mode === 'ready') => { await key('Enter'); return until(settle); };
  const showEditor = (d, col) => vscode.window.showTextDocument(d, { preview: false, viewColumn: col });
  const hidden = line => api.session.query(line);
  const ws = api.workspace;
  ws.getParent = () => undefined;                          // reveal() needs it (only roots are revealed)
  const wsVar = async name => (await ws.getChildren()).find(v => v.name === name);

  // Input boxes of Rename / Edit Value: a real input box, typed into at a visible pace.
  const answers = [];
  ws.testInput = opts => new Promise(res => {
    const box = vscode.window.createInputBox();
    box.title = opts.title; box.prompt = opts.prompt; box.placeholder = opts.placeHolder; box.value = opts.value ?? '';
    box.show();
    const a = answers.shift() ?? { text: '' };
    (async () => {
      await sleep(900);
      if (a.replace) { box.value = ''; await sleep(300); }
      for (const ch of a.text) { box.value += ch; await sleep(85); }
      await sleep(900);
      const v = box.value;
      box.hide(); box.dispose();
      res(v);
    })();
  });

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

  // ---- 1. Run file, section, selection, run and advance ----
  if (want('run')) {
    const ed = await showEditor(doc);
    ed.selection = new vscode.Selection(0, 0, 0, 0);
    rec('run');
    await sleep(1000);
    cap('F5  Run File');
    await cmd('octave.runFile');
    await until(s => /CBACCBAC/.test(s.text) && s.mode === 'ready');
    await sleep(1500);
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
    await sleep(1600);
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
    await sleep(1800);
    rec('');
  } else {
    await cmd('octave.runFile');
    await sleep(500);
    await until(s => s.mode === 'ready');
  }

  // ---- 2. Command Window: signature box, completion, error links ----
  if (want('commandwindow')) {
    await cmd('octave.commandWindow.clear');
    await cmd('octave.commandWindow.focus');
    await sleep(500);
    rec('commandwindow');
    await sleep(700);
    await typeSlow('t = linspace(');
    await sleep(1300);                                     // signature box: the forms, "start" in bold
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
    await sleep(700);
    await typeSlow('z = standardize(data)');
    await enter(x => x.mode === 'ready' && /sd/.test(x.errorText));
    await sleep(1500);
    const sn = await snap();
    const frame = sn.links.findIndex(l => l.func === 'standardize');
    cap('click  opens the file at the line');
    await t({ kind: 'clickLink', index: frame });          // opens standardize.m at the error line
    await sleep(2000);
    rec('');
  }

  // ---- 3. Command History pop-up ----
  if (want('history')) {
    await showEditor(doc);
    await cmd('workbench.action.closeOtherEditors');
    for (const h of ['x = linspace(0, 10, 200);', 'y = sin(x) .* exp(-x/4);', 'peak = max(y)', 'peak = max(y)',
      'printf("peak %.3f\\n", peak)', 'area = trapz(x, y)', 'x = linspace(0, 10, 1000);', 'y = sin(x) .* exp(-x/4);',
      'peak = max(y)']) { cw.addHistory(h); }
    await cmd('octave.commandWindow.clear');
    await cmd('octave.commandWindow.focus');
    await sleep(500);
    rec('history');
    await sleep(800);
    cap('↑  Command History');
    await key('ArrowUp');
    await sleep(2000);
    cap('type to filter');
    await typeSlow('p', 200);
    await sleep(2200);
    await key('Escape');
    await sleep(300);
    await clearInput();
    await sleep(700);
    cap('↑  Shift+↑  select several');
    await key('ArrowUp');
    await sleep(900);
    await key('Shift-ArrowUp');
    await sleep(600);
    await key('Shift-ArrowUp');
    await sleep(1400);
    cap('Enter  runs them in order');
    await key('Enter');
    await until(x => x.mode === 'ready' && /peak =/.test(x.text));
    await sleep(2200);
    rec('');
  }

  // ---- 4. File and folder names in path arguments ----
  if (want('pathcompletion')) {
    const mat = (name, rows) => `# Created by Octave 11.1.0\n# name: ${name}\n# type: matrix\n# rows: ${rows.length}\n` +
      `# columns: ${rows[0].length}\n${rows.map(r => ' ' + r.join(' ')).join('\n')}\n\n\n`;
    const mk = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
    mk('data/experiment_01.mat', mat('signal', [[0.12, 0.48, 0.91, 0.67, 0.33]]) );
    mk('data/experiment_02.mat', mat('signal', [[0.21, 0.55, 0.84, 0.72, 0.29]]) + mat('rate', [[250]]));
    mk('data/readings.csv', 'time,value\n0,1.2\n1,1.5\n2,1.1\n');
    mk('data/raw/sensor_a.csv', 'time,value\n0,0.9\n1,1.0\n');
    mk('data/raw/sensor_b.csv', 'time,value\n0,1.4\n1,1.3\n');
    mk('results/summary.mat', mat('peak', [[0.91]]));
    await hidden(`cd ${octStr(root)}`);
    await cmd('octave.commandWindow.clear');
    await cmd('octave.commandWindow.focus');
    await sleep(500);
    rec('pathcompletion');
    await sleep(800);
    await typeSlow("S = load('");
    await until(x => x.completions.length > 0, 5000);
    await sleep(1100);
    await typeSlow('d', 250);
    await sleep(900);
    cap('Enter  accept a folder: its contents');
    await key('Enter');                                    // data/ : lists its contents
    await until(x => x.completions.some(c => /experiment/.test(c)), 5000);
    await sleep(1400);
    const items = (await snap()).completions;
    const target = items.findIndex(c => c.startsWith('experiment_02'));
    for (let i = 0; i < target; i++) { await key('ArrowDown'); await sleep(350); }
    await sleep(500);
    await key('Enter');
    await sleep(500);
    await typeSlow("')");
    await sleep(400);
    if ((await snap()).completions.length) { await key('Escape'); }
    await enter();
    await sleep(1200);
    await typeSlow('cd ');
    await until(x => x.completions.length > 0, 5000);
    await sleep(1500);
    await typeSlow('d', 250);
    await sleep(700);
    await key('Enter');                                    // data/ : lists raw/
    await sleep(1200);
    await key('Enter');                                    // raw/
    await sleep(900);
    if ((await snap()).completions.length) { await key('Escape'); }
    await enter();
    await sleep(500);
    await typeSlow('dir');
    await enter();
    await sleep(2000);
    rec('');
    await hidden(`cd ${octStr(root)}`);
  }

  // ---- 5. input() and Stop ----
  if (want('input')) {
    await showEditor(doc);
    await cmd('workbench.action.closeOtherEditors');
    await cmd('octave.commandWindow.clear');
    await cmd('octave.commandWindow.focus');
    await sleep(400);
    rec('input');
    await sleep(600);
    await typeSlow('n = input("How many samples? ")');
    await enter(x => x.mode === 'input');
    await sleep(1000);
    await typeSlow('25', 180);
    await sleep(500);
    await enter();
    await sleep(900);
    await typeSlow('for k = 1:1e6, printf("step %d\\n", k); end', 40);
    await key('Enter');
    await until(x => x.mode === 'busy');
    await sleep(2600);
    cap('Stop');
    await t({ kind: 'clickStop' });
    await until(x => x.mode === 'ready');
    await sleep(2500);
    rec('');
  }

  // ---- 6. Debugging ----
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

  // ---- 7. Workspace view ----
  // Screen positions (physical pixels, window at 0,0, zoom level 1) of the Workspace view rows and menus; the menu
  // items are offsets from the click. DEMO_MENU='{"...":..}' overrides; an item offset of null skips that click.
  const M = Object.assign({ rowX: 190, row0Y: 110, rowH: 33.5, editDX: 80, editDY: 240, sortX: 390, sortY: 70,
    sizeDX: 80, sizeDY: 113 }, JSON.parse(process.env.DEMO_MENU || '{}'));
  if (want('workspace')) {
    await showEditor(doc);
    await hidden('clear; M = magic(4); t = linspace(0, 1, 5);');
    await cmd('octave.runFile');
    await sleep(500);
    await until(x => x.mode === 'ready');
    await cmd('octave.commandWindow.clear');
    await cmd('octave.workspace.focus');
    await sleep(1500);
    rec('workspace');
    await sleep(600);
    await ws.view.reveal(await wsVar('s'), { select: true, focus: true, expand: true });
    await sleep(1400);
    await ws.view.reveal(await wsVar('grades'), { select: true, focus: true });
    await sleep(700);
    cap('F2  Rename');
    answers.push({ text: 'letters', replace: true });
    await cmd('octave.workspace.rename', await wsVar('grades'));
    await sleep(1500);
    const dv = await wsVar('data');
    await ws.view.reveal(dv, { select: true, focus: true });
    await sleep(600);
    answers.push({ text: 'min(data + 5, 100)', replace: true });
    const y = Math.round(M.row0Y + (await ws.getChildren()).findIndex(v => v.name === 'data') * M.rowH);
    cap('right-click  Edit Value…');
    await mouse(`rclick ${M.rowX} ${y}`);              // the row's context menu
    await sleep(1500);
    if (M.editDY != null) { await mouse(`click ${M.rowX + M.editDX} ${y + M.editDY}`); } else { await sleep(1500); }
    await parkInView();
    await sleep(4000);
    cap('Sort menu');
    await mouse(`click ${M.sortX} ${M.sortY}`);          // the view's Sort menu
    await sleep(1600);
    if (M.sizeDY != null) { await mouse(`click ${M.sortX + M.sizeDX} ${M.sortY + M.sizeDY}`); } else { await sleep(1500); }
    await parkInView();
    await sleep(2000);
    rec('');
    await cmd('octave.workspace.sort.name');
  }

  // ---- 8. Variable viewer ----
  if (want('viewer')) {
    await cmd('workbench.action.closeAllEditors');
    await showEditor(doc);
    await hidden('A = rand(2000, 500); cfg = struct("sensor", "sensor_a", "rate", 250, "window", hanning(64), "limits", [-1 1]);');
    await cmd('octave.commandWindow.clear');
    await cmd('workbench.action.closePanel');              // a tall grid
    await cmd('octave.workspace.focus');
    await cmd('octave.workspace.refresh');
    await sleep(1500);
    rec('viewer');
    await sleep(500);
    await ws.view.reveal(await wsVar('A'), { select: true, focus: true });
    await sleep(700);
    cap('Ctrl+D  Open Variable');
    await cmd('octave.workspace.open', await wsVar('A'));
    const pa = await waitFor(() => api.viewers.get('A'));
    await waitFor(async () => (await pa.test({ kind: 'cell', row: 1, col: 1 }).catch(() => null)) != null, 10000);
    await sleep(1200);
    cap('scroll: only the visible part is fetched');
    const N = 8;
    for (let i = 1; i <= N; i++) {
      const f = i / N, e = f * f * (3 - 2 * f);
      await pa.test({ kind: 'scrollTo', row: Math.round(1 + 1975 * e), col: Math.round(1 + 485 * e) });
      await sleep(130);
    }
    await waitFor(async () => (await pa.test({ kind: 'cell', row: 1985, col: 490 })) != null, 15000);
    await sleep(1800);
    await ws.view.reveal(await wsVar('cfg'), { select: true, focus: true });
    await sleep(600);
    cap('a struct');
    await cmd('octave.workspace.open', await wsVar('cfg'));
    const pc = await waitFor(() => api.viewers.get('cfg'));
    await waitFor(async () => ((await pc.test({ kind: 'snapshot' }))?.fields ?? []).length > 0, 10000);
    await sleep(1500);
    cap('a field opens in its own tab');
    await pc.test({ kind: 'openField', name: 'window' });
    await sleep(1800);
    await cmd('octave.commandWindow.focus');
    await sleep(500);
    await typeSlow('scores = randi(100, 40, 4);');
    await enter();
    await sleep(400);
    cap('open NAME in the Command Window');
    await typeSlow('open scores');
    await enter();
    await sleep(2200);
    rec('');
    await cmd('workbench.action.closeAllEditors');
  }

  // ---- 9. Hover help in the editor ----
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
