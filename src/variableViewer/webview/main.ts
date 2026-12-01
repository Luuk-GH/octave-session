// Variable viewer webview: a virtualized grid (only the visible cells exist in the DOM and only the visible
// blocks are fetched from Octave), a field table for scalar structs, and a text view for everything else.
import { addToStats, charCell, chooseFormat, ColStats, decodeDoubles, formatComplex, formatNumber, fullValue, newStats, NumFormat } from '../format';
import { blockKey, blocksCovering, elementExpr, firstVisible, gridShape, pageCount, pageFromSubs, pageLabel, pageSubs, scrollFor } from '../model';
import { Block, BlockRequest, CELL_BLOCK, FromViewer, NUM_BLOCK, ToViewer, VarMeta, ViewerSnapshot, ViewerTestAction, ViewState } from '../protocol';

declare function acquireVsCodeApi(): { postMessage(msg: unknown): void };
const vscode = acquireVsCodeApi();
const post = (m: FromViewer) => vscode.postMessage(m);
const testHooks = document.body.dataset.testHooks === 'true';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const titleEl = $('title'), infoEl = $('info'), pagerEl = $('pager'), bannerEl = $('banner'), statusEl = $('status');
const scroller = $('scroller'), content = $('content'), layer = $('layer');
const textEl = $('text'), structEl = $('struct'), overlayEl = $('overlay');

const ROW_H = 22, HEAD_H = 24;
const MAX_PX = 8_000_000;      // browsers cap element sizes; beyond this the scroll range is scaled
const MAX_FETCH = 16;          // blocks per request
const MAX_BLOCKS = 600;        // cached blocks (current + stale) before the oldest are dropped
const MAX_COPY = 1_000_000;    // cells

interface Cached { r0: number; c0: number; nr: number; nc: number; re?: Float64Array; im?: Float64Array; strs?: string[] }

let expr = '';
let gen = 0;
let state: ViewState = 'loading';
let message = '';
let meta: VarMeta | undefined;
let busy = false;
let shape = { rows: 0, cols: 0, pages: 1 } as ReturnType<typeof gridShape>;
let page = 1;
let bsize = NUM_BLOCK;
let cache = new Map<string, Cached>();
let stale = new Map<string, Cached>();   // previous values of the same variable, shown until fresh ones arrive
const pending = new Set<string>();
const colStats = new Map<string, ColStats>();
const colWidths = new Map<number, number>();  // widest text seen per column (characters)
let colW = 80;
let rowHdrW = 48;
let charW = 7.7;
let sel: { r: number; c: number; r2: number; c2: number } | undefined;
let blockWaiters: (() => void)[] = [];
let lastCopy = 0;

// ---------- messages ----------

window.addEventListener('message', e => {
  const m = e.data as ToViewer;
  switch (m.type) {
    case 'meta': onMeta(m); break;
    case 'blocks': onBlocks(m); break;
    case 'busy': busy = m.busy; updateChrome(); break;
    case 'test': if (testHooks) { void runTest(m.id, m.action); } break;
  }
});

function onMeta(m: Extract<ToViewer, { type: 'meta' }>): void {
  const same = !!meta && !!m.meta && meta.kind === m.meta.kind && meta.cls === m.meta.cls
    && meta.complex === m.meta.complex && meta.dims.join('x') === m.meta.dims.join('x') && meta.nnz === m.meta.nnz;
  expr = m.expr;
  gen = m.gen;
  state = m.state;
  message = m.message ?? '';
  pending.clear();
  if (m.state === 'ok' && m.meta) {
    if (same) {
      for (const [k, v] of cache) { stale.set(k, v); }
    } else {
      stale.clear();
      colStats.clear();
      colWidths.clear();
      sel = undefined;
      if (!meta || meta.dims.slice(2).join('x') !== m.meta.dims.slice(2).join('x')) { page = 1; }
    }
    cache = new Map();
    meta = m.meta;
    shape = gridShape(meta);
    bsize = meta.kind === 'cells' ? CELL_BLOCK : NUM_BLOCK;
    if (page > shape.pages) { page = 1; }
    if (!same) { scroller.scrollTop = 0; scroller.scrollLeft = 0; buildPager(); }
    for (const b of m.blocks ?? []) { insert(b); }
  }
  updateChrome();
  layout();
  render();
}

function onBlocks(m: Extract<ToViewer, { type: 'blocks' }>): void {
  fetchSentAt = 0;   // the fetch slot is free again: rendering below asks for what is in view now
  if (m.gen !== gen) { queueRender(); return; }
  for (const f of m.failed ?? []) { pending.delete(blockKey(m.page, f.r0, f.c0, bsize)); }
  const before = colW, first = isGrid() ? viewport().firstCol : 0;
  for (const b of m.blocks) { insert(b); }
  const waiters = blockWaiters;
  blockWaiters = [];
  waiters.forEach(w => w());
  layout();
  if (colW !== before) {
    // Wider columns: keep the same first column in view instead of jumping left.
    const v = viewport();
    scroller.scrollLeft = scrollFor(first, v.maxX, shape.cols, v.visCols);
  }
  render();
}

function insert(b: Block): void {
  const key = blockKey(b.page, b.r0, b.c0, bsize);
  pending.delete(key);
  const c: Cached = { r0: b.r0, c0: b.c0, nr: b.nr, nc: b.nc };
  if (b.enc === 'f') {
    c.re = decodeDoubles(b.re ?? '');
    if (b.im) { c.im = decodeDoubles(b.im); }
  } else if (b.enc === 'd') {
    c.strs = (b.re ?? '').split(',').slice(0, b.nr * b.nc);
  } else {
    c.strs = b.strs ?? [];
  }
  cache.delete(key);
  cache.set(key, c);
  stale.delete(key);
  if (cache.size + stale.size > MAX_BLOCKS) {
    const drop = stale.size ? stale : cache;
    drop.delete(drop.keys().next().value as string);
  }
  // Column formats follow the values seen so far; widths only grow, so columns don't jump back and forth.
  for (let j = 0; j < c.nc; j++) {
    const col = c.c0 + j;
    if (c.re) {
      const st = statsFor(b.page, col);
      for (let i = 0; i < c.nr; i++) {
        addToStats(st, c.re[j * c.nr + i]);
        if (c.im) { addToStats(st, c.im[j * c.nr + i]); }
      }
    }
    let w = colWidths.get(col) ?? 0;
    for (let i = 0; i < c.nr; i++) { w = Math.max(w, cellText(c, b.page, c.r0 + i, col).length); }
    colWidths.set(col, w);
    const max = meta?.kind === 'cells' ? 40 : 28;
    colW = Math.max(colW, Math.min(max, w) * charW + 16);
  }
}

function statsFor(p: number, col: number): ColStats {
  const k = `${p}:${col}`;
  let s = colStats.get(k);
  if (!s) { s = newStats(); colStats.set(k, s); }
  return s;
}

// ---------- cell values ----------

function formatFor(p: number, col: number): NumFormat {
  const intClass = !!meta && (/int|logical/.test(meta.cls) || (meta.kind === 'list' && col < 3));
  return chooseFormat(statsFor(p, col), intClass);
}

function cellText(b: Cached, p: number, row: number, col: number): string {
  const i = (col - b.c0) * b.nr + (row - b.r0);
  if (b.strs) { return b.strs[i] ?? ''; }
  if (!b.re) { return ''; }
  if (meta?.cls === 'char' && meta.kind === 'grid') { return charCell(b.re[i]); }
  const f = formatFor(p, col);
  return b.im ? formatComplex(b.re[i], b.im[i], f) : formatNumber(b.re[i], f);
}

function cellFull(b: Cached, row: number, col: number): string {
  const i = (col - b.c0) * b.nr + (row - b.r0);
  if (b.strs) { return b.strs[i] ?? ''; }
  if (!b.re) { return ''; }
  if (meta?.cls === 'char' && meta.kind === 'grid') { return String.fromCharCode(b.re[i]); }
  return fullValue(b.re[i], b.im?.[i]);
}

function blockAt(row: number, col: number): Cached | undefined {
  const k = blockKey(page, row, col, bsize);
  return cache.get(k) ?? stale.get(k);
}

// ---------- layout and rendering ----------

function measureChar(): void {
  const probe = document.createElement('span');
  probe.className = 'cell';
  probe.style.visibility = 'hidden';
  probe.textContent = '0'.repeat(20);
  layer.appendChild(probe);
  charW = probe.getBoundingClientRect().width / 20 || charW;
  probe.remove();
}

function isGrid(): boolean { return state === 'ok' && !!meta && ['grid', 'list', 'cells'].includes(meta.kind); }

function layout(): void {
  if (!isGrid()) { return; }
  rowHdrW = Math.max(40, String(shape.rows).length * charW + 18);
  content.style.width = `${Math.min(MAX_PX, rowHdrW + shape.cols * colW)}px`;
  content.style.height = `${Math.min(MAX_PX, HEAD_H + shape.rows * ROW_H)}px`;
  layer.style.width = `${scroller.clientWidth}px`;
  layer.style.height = `${scroller.clientHeight}px`;
}

/** The visible window: first row/column (fractional, 0-based) and how many fit. */
function viewport() {
  const vw = scroller.clientWidth, vh = scroller.clientHeight;
  const visRows = Math.max(1, (vh - HEAD_H) / ROW_H), visCols = Math.max(1, (vw - rowHdrW) / colW);
  const maxY = scroller.scrollHeight - vh, maxX = scroller.scrollWidth - vw;
  return {
    vw, vh, visRows, visCols, maxY, maxX,
    firstRow: firstVisible(scroller.scrollTop, maxY, shape.rows, visRows),
    firstCol: firstVisible(scroller.scrollLeft, maxX, shape.cols, visCols),
  };
}

let renderQueued = false;
function queueRender(): void {
  if (renderQueued) { return; }
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}

function render(): void {
  if (!isGrid()) { layer.innerHTML = ''; return; }
  const v = viewport();
  const r0 = Math.floor(v.firstRow), c0 = Math.floor(v.firstCol);
  const offY = (v.firstRow - r0) * ROW_H, offX = (v.firstCol - c0) * colW;
  const r1 = Math.min(shape.rows, r0 + Math.ceil(v.visRows) + 1), c1 = Math.min(shape.cols, c0 + Math.ceil(v.visCols) + 1);
  const html: string[] = [];
  const w = `width:${colW}px`;
  for (let r = r0 + 1; r <= r1; r++) {
    const y = HEAD_H + (r - 1 - r0) * ROW_H - offY;
    for (let c = c0 + 1; c <= c1; c++) {
      const x = rowHdrW + (c - 1 - c0) * colW - offX;
      const b = blockAt(r, c);
      const selected = sel && r >= Math.min(sel.r, sel.r2) && r <= Math.max(sel.r, sel.r2) && c >= Math.min(sel.c, sel.c2) && c <= Math.max(sel.c, sel.c2);
      const cls = `cell${b ? '' : ' loading'}${selected ? ' sel' : ''}${meta!.kind === 'cells' ? ' summary' : ''}`;
      html.push(`<div class="${cls}" data-r="${r}" data-c="${c}" style="left:${x}px;top:${y}px;${w}">${b ? esc(cellText(b, page, r, c)) : '…'}</div>`);
    }
    html.push(`<div class="rowhdr" style="top:${y}px;width:${rowHdrW}px">${r}</div>`);
  }
  for (let c = c0 + 1; c <= c1; c++) {
    const x = rowHdrW + (c - 1 - c0) * colW - offX;
    html.push(`<div class="colhdr" style="left:${x}px;${w}">${esc(shape.colLabels?.[c - 1] ?? String(c))}</div>`);
  }
  html.push(`<div class="corner" style="width:${rowHdrW}px"></div>`);
  layer.innerHTML = html.join('');
  // Fetch what is visible plus a margin, so short scrolls find their data already there.
  if (state === 'ok' && !busy) {
    // Visible blocks first, so they are not cut off by MAX_FETCH behind the margin.
    const visible = blocksCovering(r0 + 1, r1, c0 + 1, c1, shape.rows, shape.cols, bsize);
    const margin = blocksCovering(r0 + 1 - 20, r1 + 40, c0 + 1 - 5, c1 + 10, shape.rows, shape.cols, bsize);
    requestBlocks([...visible, ...margin]);
  }
}

// One fetch at a time: during a fast scroll, every position used to send its own fetch, and Octave answered them
// in order, so the blocks finally in view waited behind all those scrolled past. Now the next fetch is sent when
// the previous one is answered, for whatever is in view then. (A lost answer frees the slot after FETCH_STUCK_MS.)
let fetchSentAt = 0;
const FETCH_STUCK_MS = 5000;

function requestBlocks(want: BlockRequest[]): void {
  if (fetchSentAt && Date.now() - fetchSentAt < FETCH_STUCK_MS) { return; }   // onBlocks renders, which asks again
  const seen = new Set<string>();
  const missing = want.filter(b => {
    const k = blockKey(page, b.r0, b.c0, bsize);
    if (seen.has(k)) { return false; }
    seen.add(k);
    return !cache.has(k) && !pending.has(k);
  }).slice(0, MAX_FETCH);
  if (!missing.length) { return; }
  missing.forEach(b => pending.add(blockKey(page, b.r0, b.c0, bsize)));
  fetchSentAt = Date.now();
  post({ type: 'fetch', gen, page, blocks: missing });
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, ch => ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : '&quot;');
}

// ---------- chrome: title, pager, banners, other views ----------

function updateChrome(): void {
  titleEl.textContent = expr;
  const m = meta;
  infoEl.textContent = state === 'ok' && m
    ? `${m.dims.join('×')} ${m.complex ? 'complex ' : ''}${m.sparse ? 'sparse ' : ''}${m.cls}${m.sparse ? ` (${m.nnz} nonzero${m.nnz === 1 ? '' : 's'})` : ''}`
    : '';
  bannerEl.hidden = !busy;
  bannerEl.textContent = busy ? 'Octave is running: showing the last values; they update when it finishes.' : '';
  let overlay = '';
  if (state === 'missing') { overlay = `“${expr}” no longer exists in the current workspace.`; }
  else if (state === 'noSession') { overlay = 'No Octave session. The view updates when a session runs.'; }
  else if (state === 'error') { overlay = `Cannot show “${expr}”: ${message}`; }
  else if (state === 'loading') { overlay = busy ? 'Waiting for Octave to finish the running command…' : 'Loading…'; }
  else if (isGrid() && (shape.rows === 0 || shape.cols === 0)) { overlay = `Empty ${m!.dims.join('×')} ${m!.cls}`; }
  else if (m?.kind === 'list' && m.nnz === 0) { overlay = 'All-zero sparse matrix.'; }
  overlayEl.hidden = !overlay;
  overlayEl.textContent = overlay;
  const kind = state === 'ok' ? m?.kind : undefined;
  scroller.hidden = !(kind === 'grid' || kind === 'list' || kind === 'cells') || !!overlay;
  textEl.hidden = kind !== 'text';
  structEl.hidden = kind !== 'struct';
  pagerEl.hidden = !(isGrid() && shape.pages > 1 && !overlay);
  if (kind === 'text') { textEl.textContent = m!.text || (m!.cls === 'char' ? '(empty string)' : ''); }
  if (kind === 'struct') { buildStruct(m!); }
  updateStatus();
}

function buildPager(): void {
  pagerEl.innerHTML = '';
  if (!meta || meta.dims.length <= 2) { return; }
  const subs = pageSubs(meta.dims, page);
  pagerEl.append('(:,:,');
  meta.dims.slice(2).forEach((d, i) => {
    if (i > 0) { pagerEl.append(','); }
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.min = '1';
    inp.max = String(d);
    inp.value = String(subs[i]);
    inp.title = `Index in dimension ${i + 3} (1 to ${d})`;
    inp.addEventListener('change', () => {
      const all = [...pagerEl.querySelectorAll('input')].map(x => Number(x.value));
      setPage(pageFromSubs(meta!.dims, all));
    });
    pagerEl.append(inp);
  });
  pagerEl.append(`)  of ${meta.dims.slice(2).join('×')}`);
}

function setPage(p: number): void {
  if (!meta) { return; }
  page = Math.min(Math.max(1, p), pageCount(meta.dims));
  const subs = pageSubs(meta.dims, page);
  pagerEl.querySelectorAll('input').forEach((inp, i) => { (inp as HTMLInputElement).value = String(subs[i]); });
  pending.clear();
  updateStatus();
  render();
}

function buildStruct(m: VarMeta): void {
  const rows = (m.fields ?? []).map(f =>
    `<tr><td><a href="#" data-expr="${esc(f.expr)}" title="Open ${esc(f.expr)}">${esc(f.name)}</a></td>`
    + `<td>${esc(f.size)}</td><td>${esc(f.cls)}</td><td class="value">${esc(f.value)}</td></tr>`).join('');
  structEl.innerHTML = m.fields?.length
    ? `<table><thead><tr><th>Field</th><th>Size</th><th>Class</th><th>Value</th></tr></thead><tbody>${rows}</tbody></table>`
    : '<p class="empty">Struct with no fields.</p>';
}

structEl.addEventListener('click', e => {
  const a = (e.target as HTMLElement).closest('a[data-expr]') as HTMLElement | null;
  if (a) { e.preventDefault(); post({ type: 'open', expr: a.dataset.expr! }); }
});

function updateStatus(): void {
  let s = '';
  if (isGrid() && sel && meta) {
    const { r, c, r2, c2 } = sel;
    if (r === r2 && c === c2) {
      const b = blockAt(r, c);
      const where = meta.kind === 'list' ? `nonzero ${r}` : `${expr}(${[r, c, ...(meta.dims.length > 2 ? pageSubs(meta.dims, page) : [])].join(',')})`;
      s = `${where}: ${b ? cellFull(b, r, c) : '…'}`;
      if (meta.kind === 'cells') { s += '   (double-click or Enter to open)'; }
    } else {
      s = `${Math.abs(r2 - r) + 1}×${Math.abs(c2 - c) + 1} selected (Ctrl+C copies as tab-separated text)`;
    }
  } else if (isGrid() && meta?.kind === 'cells') {
    s = 'Double-click an element to open it.';
  }
  statusEl.textContent = s;
}

// ---------- interaction ----------

function cellAt(target: EventTarget | null): { r: number; c: number } | undefined {
  const el = (target as HTMLElement | null)?.closest?.('.cell') as HTMLElement | null;
  return el ? { r: Number(el.dataset.r), c: Number(el.dataset.c) } : undefined;
}

layer.addEventListener('mousedown', e => {
  const at = cellAt(e.target);
  if (!at) { return; }
  scroller.focus();
  sel = e.shiftKey && sel ? { ...sel, r2: at.r, c2: at.c } : { r: at.r, c: at.c, r2: at.r, c2: at.c };
  updateStatus();
  render();
});
layer.addEventListener('mousemove', e => {
  if (!(e.buttons & 1) || !sel) { return; }
  const at = cellAt(e.target);
  if (at && (at.r !== sel.r2 || at.c !== sel.c2)) { sel.r2 = at.r; sel.c2 = at.c; updateStatus(); queueRender(); }
});
layer.addEventListener('dblclick', e => {
  const at = cellAt(e.target);
  if (at) { openElement(at.r, at.c); }
});

function openElement(r: number, c: number): string | undefined {
  if (!meta || meta.kind !== 'cells') { return undefined; }
  const e = elementExpr(expr, meta, r, c, page);
  post({ type: 'open', expr: e });
  return e;
}

scroller.addEventListener('scroll', queueRender);
new ResizeObserver(() => { layout(); queueRender(); }).observe(scroller);

scroller.addEventListener('keydown', e => {
  if (!isGrid()) { return; }
  if ((e.ctrlKey || e.metaKey) && (e.key === 'c' || e.key === 'C')) { e.preventDefault(); void copySelection(); return; }
  if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) {
    e.preventDefault();
    sel = { r: 1, c: 1, r2: shape.rows, c2: shape.cols };
    updateStatus(); render();
    return;
  }
  if (e.key === 'Enter' && sel) { e.preventDefault(); openElement(sel.r2, sel.c2); return; }
  const v = viewport();
  const page_ = Math.max(1, Math.floor(v.visRows) - 1);
  const cur = sel ?? { r: 1, c: 1, r2: 1, c2: 1 };
  let r = cur.r2, c = cur.c2;
  switch (e.key) {
    case 'ArrowUp': r--; break;
    case 'ArrowDown': r++; break;
    case 'ArrowLeft': c--; break;
    case 'ArrowRight': c++; break;
    case 'PageUp': r -= page_; break;
    case 'PageDown': r += page_; break;
    case 'Home': c = 1; if (e.ctrlKey) { r = 1; } break;
    case 'End': c = shape.cols; if (e.ctrlKey) { r = shape.rows; } break;
    default: return;
  }
  e.preventDefault();
  r = Math.min(Math.max(1, r), shape.rows);
  c = Math.min(Math.max(1, c), shape.cols);
  sel = e.shiftKey && sel ? { ...sel, r2: r, c2: c } : { r, c, r2: r, c2: c };
  revealCell(r, c);
  updateStatus();
  render();
});

/** Scroll just enough to show cell (r, c). */
function revealCell(r: number, c: number): void {
  const v = viewport();
  const fullRows = Math.floor(v.visRows), fullCols = Math.floor(v.visCols);
  if (r - 1 < v.firstRow) { scroller.scrollTop = scrollFor(r - 1, v.maxY, shape.rows, v.visRows); }
  else if (r > v.firstRow + fullRows) { scroller.scrollTop = Math.ceil(scrollFor(r - fullRows, v.maxY, shape.rows, v.visRows)); }
  if (c - 1 < v.firstCol) { scroller.scrollLeft = scrollFor(c - 1, v.maxX, shape.cols, v.visCols); }
  else if (c > v.firstCol + fullCols) { scroller.scrollLeft = Math.ceil(scrollFor(c - fullCols, v.maxX, shape.cols, v.visCols)); }
}

document.addEventListener('copy', e => {
  if (!isGrid() || !sel || document.activeElement !== scroller) { return; }
  e.preventDefault();
  void copySelection();
});

/** Copy the selection as tab-separated text (full precision), fetching blocks that are not loaded yet. */
async function copySelection(range = sel): Promise<string | undefined> {
  if (!range || Date.now() - lastCopy < 200) { return undefined; }
  lastCopy = Date.now();
  const ra = Math.min(range.r, range.r2), rb = Math.max(range.r, range.r2);
  const ca = Math.min(range.c, range.c2), cb = Math.max(range.c, range.c2);
  if ((rb - ra + 1) * (cb - ca + 1) > MAX_COPY) {
    statusEl.textContent = `Selection too large to copy (more than ${MAX_COPY.toLocaleString()} cells).`;
    return undefined;
  }
  const need = () => blocksCovering(ra, rb, ca, cb, shape.rows, shape.cols, bsize).filter(b => !cache.has(blockKey(page, b.r0, b.c0, bsize)));
  for (let tries = 0; need().length && tries < 50; tries++) {
    const wait = new Promise<void>(res => { blockWaiters.push(res); setTimeout(res, 3000); });
    requestBlocks(need());
    await wait;
  }
  if (need().length) { statusEl.textContent = 'Could not copy: Octave did not send the data (is it busy?).'; return undefined; }
  const lines: string[] = [];
  for (let r = ra; r <= rb; r++) {
    const cells: string[] = [];
    for (let c = ca; c <= cb; c++) { cells.push(cellFull(cache.get(blockKey(page, r, c, bsize))!, r, c)); }
    lines.push(cells.join('\t'));
  }
  const text = lines.join('\n');
  post({ type: 'copy', text });
  statusEl.textContent = `Copied ${rb - ra + 1}×${cb - ca + 1} values.`;
  return text;
}

// ---------- test hooks (integration tests only) ----------

async function runTest(id: number, a: ViewerTestAction): Promise<void> {
  let result: unknown;
  try {
    switch (a.kind) {
      case 'snapshot': result = snapshot(); break;
      case 'scrollTo': {
        const v = viewport();
        scroller.scrollTop = scrollFor(a.row - 1, v.maxY, shape.rows, v.visRows);
        scroller.scrollLeft = scrollFor(a.col - 1, v.maxX, shape.cols, v.visCols);
        render();
        const after = viewport();
        result = { firstRow: Math.floor(after.firstRow) + 1, firstCol: Math.floor(after.firstCol) + 1 };
        break;
      }
      case 'cell': {
        const el = layer.querySelector(`.cell[data-r="${a.row}"][data-c="${a.col}"]`) as HTMLElement | null;
        result = el && !el.classList.contains('loading') ? el.textContent : null;
        break;
      }
      case 'setPage': setPage(a.page); result = pageLabel(meta?.dims ?? [], page); break;
      case 'open': result = openElement(a.row, a.col); break;
      case 'openField': {
        const link = [...structEl.querySelectorAll('a[data-expr]')].find(x => x.textContent === a.name) as HTMLElement | undefined;
        link?.click();
        result = link?.dataset.expr;
        break;
      }
      case 'copy': lastCopy = 0; result = await copySelection({ r: a.r0, c: a.c0, r2: a.r1, c2: a.c1 }); break;
    }
  } catch (err) {
    result = { error: String(err) };
  }
  post({ type: 'testResult', id, result });
}

function snapshot(): ViewerSnapshot {
  return {
    expr, state, kind: meta?.kind, dims: meta?.dims, page, pageLabel: pageLabel(meta?.dims ?? [], page), busy,
    message: [bannerEl.hidden ? '' : bannerEl.textContent, overlayEl.hidden ? '' : overlayEl.textContent].filter(Boolean).join(' | '),
    text: textEl.hidden ? '' : textEl.textContent ?? '',
    fields: structEl.hidden ? [] : [...structEl.querySelectorAll('tbody tr')].map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent).join('|')),
    headerCols: [...layer.querySelectorAll('.colhdr')].map(x => x.textContent ?? ''),
    rendered: layer.querySelectorAll('.cell').length,
    pending: pending.size,
  };
}

measureChar();
colW = Math.max(colW, 8 * charW + 16);
updateChrome();
post({ type: 'ready' });
scroller.focus();
