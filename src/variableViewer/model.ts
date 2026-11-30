// Pure logic of the variable viewer: helper records, expressions for elements, pages and blocks.
// No VS Code or DOM dependency: used by the extension and the webview, and unit-tested directly.
import { Block, BlockRequest, FieldInfo, VarMeta, ViewKind, ViewState } from './protocol';

/** Turn __vsc_view__ "meta" output records into a view state, the meta data and any blocks that came with it. */
export function parseMeta(records: string[][], expr: string): { state: ViewState; meta?: VarMeta; message?: string; blocks: Block[] } {
  const blocks = records.map(parseBlock).filter((b): b is Block => !!b);
  for (const r of records) {
    if (r[0] === 'MISSING') { return { state: 'missing', blocks: [] }; }
    if (r[0] === 'ERR') { return { state: 'error', message: r[1] ?? '', blocks: [] }; }
  }
  const m = records.find(r => r[0] === 'META' && r.length >= 7);
  if (!m) { return { state: 'error', message: 'No answer from Octave.', blocks: [] }; }
  const meta: VarMeta = {
    kind: m[1] as ViewKind, cls: m[2], dims: m[3].split('x').map(Number),
    complex: m[4] === '1', sparse: m[5] === '1', nnz: Number(m[6]) || 0,
  };
  const text = records.find(r => r[0] === 'TEXT');
  if (text) { meta.text = text.slice(1).join('\x1f'); }
  if (meta.kind === 'struct') {
    const base = childBase(expr);
    meta.fields = records.filter(r => r[0] === 'F' && r.length >= 5).map(([, name, size, cls, ...value]): FieldInfo =>
      ({ name, size, cls, value: value.join(' '), expr: `${base}.${name}` }));
  }
  return { state: 'ok', meta, blocks };
}

/** A data block record (B = base64 float64, D = decimal integers, S = summaries), or undefined for other records. */
export function parseBlock(r: string[]): Block | undefined {
  if (!['B', 'D', 'S'].includes(r[0]) || r.length < 6) { return undefined; }
  const [page, r0, c0, nr, nc] = r.slice(1, 6).map(Number);
  const head = { page, r0, c0, nr, nc };
  if (r[0] === 'B') { return { ...head, enc: 'f', re: r[6] ?? '', im: r[7] || undefined }; }
  if (r[0] === 'D') { return { ...head, enc: 'd', re: r[6] ?? '' }; }
  // Summaries are fields of their own; an empty block still has one (empty) field per element.
  const strs = r.slice(6);
  while (strs.length < nr * nc) { strs.push(''); }
  return { ...head, enc: 's', strs };
}

/** `expr` as the base of a field or index expression (parenthesised unless it is a plain name/field/index chain). */
export function childBase(expr: string): string {
  return /^[A-Za-z]\w*(\.[A-Za-z]\w*|\([^()]*\)|\{[^{}]*\})*$/.test(expr) ? expr : `(${expr})`;
}

/** Number of pages (product of dimensions 3 and up). */
export function pageCount(dims: number[]): number {
  return dims.slice(2).reduce((a, b) => a * b, 1);
}

/** Subscripts of dimensions 3 and up for a 1-based linear page index. */
export function pageSubs(dims: number[], page: number): number[] {
  const subs: number[] = [];
  let k = page - 1;
  for (const d of dims.slice(2)) { subs.push((k % d) + 1); k = Math.floor(k / d); }
  return subs;
}

/** Linear page index (1-based) from subscripts of dimensions 3 and up (clamped into range). */
export function pageFromSubs(dims: number[], subs: number[]): number {
  let page = 0, stride = 1;
  dims.slice(2).forEach((d, i) => {
    const s = Math.min(Math.max(1, Math.round(subs[i] ?? 1)), d);
    page += (s - 1) * stride;
    stride *= d;
  });
  return page + 1;
}

/** "(:,:,2,3)" for N-D arrays, "" for matrices. */
export function pageLabel(dims: number[], page: number): string {
  return dims.length > 2 ? `(:,:,${pageSubs(dims, page).join(',')})` : '';
}

/** Expression for element (row, col) of page `page` of a cell or struct array. */
export function elementExpr(expr: string, meta: VarMeta, row: number, col: number, page: number): string {
  const base = childBase(expr);
  const [open, close] = meta.cls === 'cell' ? ['{', '}'] : ['(', ')'];
  const d = meta.dims;
  let idx: string;
  if (d.length === 2 && d[0] === 1) { idx = `${col}`; }
  else if (d.length === 2 && d[1] === 1) { idx = `${row}`; }
  else { idx = [row, col, ...(d.length > 2 ? pageSubs(d, page) : [])].join(','); }
  return `${base}${open}${idx}${close}`;
}

/** Rows, columns and pages of the grid shown for a value, and fixed column labels if any. */
export function gridShape(meta: VarMeta): { rows: number; cols: number; pages: number; colLabels?: string[] } {
  if (meta.kind === 'list') { return { rows: meta.nnz, cols: 3, pages: 1, colLabels: ['Row', 'Column', 'Value'] }; }
  return { rows: meta.dims[0] ?? 0, cols: meta.dims[1] ?? 0, pages: pageCount(meta.dims) };
}

/**
 * The block-aligned requests that cover rows r0..r1 and columns c0..c1 (1-based, inclusive), clipped to the
 * matrix. Blocks start at 1 + k*size, so every cell belongs to exactly one block.
 */
export function blocksCovering(r0: number, r1: number, c0: number, c1: number, rows: number, cols: number,
                               size: { rows: number; cols: number }): BlockRequest[] {
  const out: BlockRequest[] = [];
  r0 = Math.max(1, r0); c0 = Math.max(1, c0); r1 = Math.min(rows, r1); c1 = Math.min(cols, c1);
  if (r1 < r0 || c1 < c0) { return out; }
  const br0 = Math.floor((r0 - 1) / size.rows), br1 = Math.floor((r1 - 1) / size.rows);
  const bc0 = Math.floor((c0 - 1) / size.cols), bc1 = Math.floor((c1 - 1) / size.cols);
  for (let br = br0; br <= br1; br++) {
    for (let bc = bc0; bc <= bc1; bc++) {
      const rs = br * size.rows + 1, cs = bc * size.cols + 1;
      out.push({ r0: rs, c0: cs, nr: Math.min(size.rows, rows - rs + 1), nc: Math.min(size.cols, cols - cs + 1) });
    }
  }
  return out;
}

/** Cache key of the block that holds (row, col) of a page. */
export function blockKey(page: number, row: number, col: number, size: { rows: number; cols: number }): string {
  return `${page}:${Math.floor((row - 1) / size.rows)}:${Math.floor((col - 1) / size.cols)}`;
}

/**
 * First visible item (fractional, 0-based) for a scroll position. The scroll range may be scaled down (browsers
 * cap element sizes at a few million pixels), so the position maps linearly from [0, maxScroll] to [0, maxFirst].
 */
export function firstVisible(scroll: number, maxScroll: number, count: number, visible: number): number {
  const maxFirst = Math.max(0, count - visible);
  if (maxScroll <= 0 || maxFirst <= 0) { return 0; }
  return Math.min(maxFirst, Math.max(0, scroll / maxScroll * maxFirst));
}

/** Scroll position that shows item `first` (0-based) first: the inverse of firstVisible. */
export function scrollFor(first: number, maxScroll: number, count: number, visible: number): number {
  const maxFirst = Math.max(0, count - visible);
  if (maxFirst <= 0) { return 0; }
  return Math.min(maxFirst, Math.max(0, first)) / maxFirst * maxScroll;
}

/** Turn the __vsc_view__ meta-and-block query for an expression into an Octave line. */
export function metaQuery(expr: string, num: { rows: number; cols: number }, cell: { rows: number; cols: number }): string {
  return `__vsc_view__(${octaveLiteral(expr)}, "meta", [${num.rows} ${num.cols}], [${cell.rows} ${cell.cols}]);`;
}

/** The Octave line that prints the given blocks of a page. */
export function blockQuery(expr: string, page: number, blocks: BlockRequest[]): string {
  const rows = blocks.map(b => `${b.r0} ${b.r0 + b.nr - 1} ${b.c0} ${b.c0 + b.nc - 1}`).join(';');
  return `__vsc_view__(${octaveLiteral(expr)}, "block", ${page}, [${rows}]);`;
}

function octaveLiteral(s: string): string {
  return "'" + s.replace(/'/g, "''") + "'";
}
