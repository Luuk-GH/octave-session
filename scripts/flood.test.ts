// Output-flood benchmark for the Command Window, inside a real Extension Development Host against Octave.
// Run: npm run bench:flood   (results in $OCTAVE_IT_BASE/result.txt; use a unique OCTAVE_IT_BASE)
// Measures per scenario: time until the last line is on screen and until the prompt returns, how quickly the
// webview answers a test-hook round trip during the flood (max / median), DOM elements and JS heap afterwards,
// and extension-host CPU (this test runs in the extension host process).
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import type { Tail } from '../src/commandWindow/protocol';
import type { OctaveExtensionApi } from '../src/extension';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const lines: string[] = [];
const log = (s: string) => { lines.push(s); console.log(s); };
const END = 'zz-flood-end';

export async function run(): Promise<void> {
  const resultFile = process.env.OCTAVE_IT_RESULT ?? path.join(os.tmpdir(), 'octave-flood-result.txt');
  let failed = false;
  const api = (await vscode.extensions.all.find(e => e.packageJSON?.name === 'octave-session')!.activate()) as OctaveExtensionApi;
  const cw = api.commandWindow;
  const tail = async (): Promise<Tail | undefined> => (await cw.test({ kind: 'tail', chars: 300 }, 120000)) as Tail | undefined;
  const waitFor = async <T>(fn: () => Promise<T | undefined | false>, ms: number): Promise<T | undefined> => {
    const end = Date.now() + ms;
    for (;;) { const v = await fn(); if (v) { return v; } if (Date.now() > end) { return undefined; } await sleep(100); }
  };
  const typeLine = async (t: string) => { await cw.test({ kind: 'type', text: t }); await cw.test({ kind: 'key', key: 'Enter' }); };

  // Round trips to the webview while something runs: serial pings, so a frozen webview does not pile them up.
  const sampler = () => {
    const rtts: number[] = [];
    let on = true;
    const done = (async () => {
      while (on) {
        const t0 = Date.now();
        await cw.test({ kind: 'ping' }, 120000);
        rtts.push(Date.now() - t0);
        await sleep(100);
      }
    })();
    return async () => {
      on = false;
      await done;
      const s = [...rtts].sort((a, b) => a - b);
      return { max: s[s.length - 1] ?? 0, median: s[Math.floor(s.length / 2)] ?? 0, n: s.length };
    };
  };

  try {
    const cfg = vscode.workspace.getConfiguration('octave');
    await cfg.update('commandWindow.view', 'webview', vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('octave.showTerminal');
    await waitFor(async () => cw.isReady, 30000);
    await api.session.execute('1;');
    await waitFor(async () => (await tail())?.mode === 'ready', 30000);

    const clear = async () => {
      await vscode.commands.executeCommand('octave.commandWindow.clear');
      await waitFor(async () => { const t = await tail(); return t?.mode === 'ready' && t.nodes < 5; }, 30000);
    };

    // Ping a short command: batching must not add noticeable latency.
    await clear();
    for (let k = 0; k < 3; k++) {
      const t0 = Date.now();
      await typeLine(`disp('zz-ping-${k}')`);
      const ok = await waitFor(async () => (await tail())?.tail.includes(`zz-ping-${k}`), 10000);
      log(`short output ${k}: on screen after ${ok ? Date.now() - t0 : 'NEVER'} ms`);
    }

    const scenarios: [string, string][] = [
      ['20,000 x disp(k)', `for zz_k = 1:20000, disp(zz_k), end, disp('${END}')`],
      ['disp(rand(5000,10))', `disp(rand(5000,10)), disp('${END}')`],
      ['x = 1:1e5 (no semicolon)', `zz_x = 1:1e5, disp('${END}')`],
    ];
    for (const [name, code] of scenarios) {
      await clear();
      const stop = sampler();
      const cpu0 = process.cpuUsage();
      const t0 = Date.now();
      await typeLine(code);
      const shown = await waitFor(async () => (await tail())?.tail.includes(END), 240000);
      const tShown = Date.now() - t0;
      const ready = await waitFor(async () => (await tail())?.mode === 'ready', 60000);
      const tReady = Date.now() - t0;
      const cpu = process.cpuUsage(cpu0);
      const rtt = await stop();
      const t = await tail();
      log(`${name}: on screen ${shown ? tShown : 'NEVER'} ms, prompt ${ready ? tReady : 'NEVER'} ms; ping max ${rtt.max} ms, median ${rtt.median} ms (${rtt.n});`
        + ` ${t?.nodes} elements, heap ${t?.heap ? Math.round(t.heap / 1e6) + ' MB' : '?'}; ext-host CPU ${Math.round((cpu.user + cpu.system) / 1000)} ms;`
        + ` marker ${JSON.stringify(t?.marker)}; draws ${t?.draws} (${t?.drawMs} ms, longest ${t?.drawMax} ms)`);
      if (!shown) { failed = true; }
    }

    // Endless print loop (would run 200 s): Stop after 3 s.
    await clear();
    const stop = sampler();
    const cpu0 = process.cpuUsage();
    await typeLine(`zz_t = tic; zz_k = 0; while toc(zz_t) < 200, zz_k++; printf('endless line %d with some padding text\\n', zz_k); end`);
    await waitFor(async () => (await tail())?.mode === 'busy', 10000);
    await sleep(3000);
    const tStop = Date.now();
    await cw.test({ kind: 'clickStop' });
    const back = await waitFor(async () => (await tail())?.mode === 'ready', 240000);
    const tBack = Date.now() - tStop;
    const t1 = await tail();
    await sleep(1500);
    const t2 = await tail();
    const cpu = process.cpuUsage(cpu0);
    const rtt = await stop();
    const k = (await api.session.query('printf("%d", zz_k)')).out;
    log(`endless loop + Stop after 3 s: prompt ${back ? tBack : 'NEVER'} ms after Stop; Octave printed ${k} lines; ping max ${rtt.max} ms, median ${rtt.median} ms;`
      + ` output still moving after the prompt: ${t1?.tail !== t2?.tail}; skipped note ${JSON.stringify(t2?.skipped)}; ${t2?.nodes} elements;`
      + ` ext-host CPU ${Math.round((cpu.user + cpu.system) / 1000)} ms`);
    if (!back) { failed = true; }

    // Typing during a flood.
    await clear();
    await typeLine(`for zz_k = 1:300000, printf('busy line %d with some padding text\\n', zz_k); end`);
    await waitFor(async () => (await tail())?.mode === 'busy', 10000);
    await sleep(1000);
    const t5 = Date.now();
    await cw.test({ kind: 'type', text: 'x' });
    const typed = await waitFor(async () => (await tail())?.input.endsWith('x'), 60000);
    log(`typing during a flood: shown after ${typed ? Date.now() - t5 : 'NEVER'} ms`);
    await cw.test({ kind: 'clickStop' });
    await waitFor(async () => (await tail())?.mode === 'ready', 120000);
    await cw.test({ kind: 'key', key: 'Escape' });
  } catch (e) {
    failed = true;
    log(`FAIL  exception: ${(e as Error)?.stack ?? e}`);
  } finally {
    try { await api.session.interrupt(); } catch { /* */ }
    fs.writeFileSync(resultFile, lines.join('\n') + `\n${failed ? 'FAILED' : 'DONE'}\n`);
  }
  if (failed) { throw new Error('flood benchmark failed'); }
}
