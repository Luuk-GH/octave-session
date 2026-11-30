// Messages between the extension and a variable viewer webview. Shared by both sides (no VS Code or DOM imports).

/**
 * How a value is shown: `grid` numbers/logicals/chars, `list` (row, column, value) of a huge sparse matrix,
 * `cells` summaries of cell/struct array elements, `struct` the fields of a scalar struct, `text` disp output.
 */
export type ViewKind = 'grid' | 'list' | 'cells' | 'struct' | 'text';

export interface FieldInfo { name: string; size: string; cls: string; value: string; expr: string; }

export interface VarMeta {
  kind: ViewKind;
  cls: string;
  dims: number[];
  complex: boolean;
  sparse: boolean;
  nnz: number;
  text?: string;          // kind 'text'
  fields?: FieldInfo[];   // kind 'struct'
}

/**
 * A rectangle of data: rows r0..r0+nr-1, columns c0..c0+nc-1 (1-based) of one page, column-major.
 * enc 'f': `re`/`im` are base64 float64 bytes; 'd': `re` is comma-separated decimal integers (int64/uint64);
 * 's': `strs` are element summaries (cell/struct arrays).
 */
export interface Block {
  page: number; r0: number; c0: number; nr: number; nc: number;
  enc: 'f' | 'd' | 's';
  re?: string; im?: string; strs?: string[];
}

/** What the viewer shows besides the data. */
export type ViewState = 'ok' | 'missing' | 'noSession' | 'error' | 'loading';

export interface BlockRequest { r0: number; c0: number; nr: number; nc: number; }

/** Extension -> webview. */
export type ToViewer =
  | { type: 'meta'; gen: number; expr: string; state: ViewState; meta?: VarMeta; message?: string; blocks?: Block[] }
  | { type: 'blocks'; gen: number; blocks: Block[]; failed?: BlockRequest[]; page: number }
  | { type: 'busy'; busy: boolean }
  | { type: 'test'; id: number; action: ViewerTestAction };

/** Webview -> extension. */
export type FromViewer =
  | { type: 'ready' }
  | { type: 'fetch'; gen: number; page: number; blocks: BlockRequest[] }
  | { type: 'open'; expr: string }
  | { type: 'copy'; text: string }
  | { type: 'testResult'; id: number; result: unknown };

/** Test hooks (integration tests only; ignored unless the page was built with test hooks enabled). */
export type ViewerTestAction =
  | { kind: 'snapshot' }
  | { kind: 'scrollTo'; row: number; col: number }
  | { kind: 'cell'; row: number; col: number }
  | { kind: 'setPage'; page: number }
  | { kind: 'open'; row: number; col: number }
  | { kind: 'openField'; name: string }
  | { kind: 'copy'; r0: number; c0: number; r1: number; c1: number };

export interface ViewerSnapshot {
  expr: string;
  state: ViewState;
  kind?: ViewKind;
  dims?: number[];
  page: number;
  pageLabel: string;
  busy: boolean;
  message: string;      // the banner / overlay text
  text: string;         // the text view's content
  fields: string[];     // "name|size class|value" rows of a struct view
  headerCols: string[]; // visible column headers
  rendered: number;     // rendered cells
  pending: number;      // blocks requested and not yet answered
}

/** Block sizes: numbers are cheap per element, summaries are computed one element at a time in Octave. */
export const NUM_BLOCK = { rows: 100, cols: 40 };
export const CELL_BLOCK = { rows: 40, cols: 10 };
