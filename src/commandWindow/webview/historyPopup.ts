// Command History pop-up (setting historyPopup), like MATLAB's: Up opens it above the input line with the earlier
// commands that start with what is typed. Up/Down move, Shift+Up/Down select several, Enter runs them (each its own
// command), Right/Tab put the selection on the line (Left too, cursor at the start), Esc closes; typing right after
// Up narrows the list, typing after moving puts the selected command on the line. A click selects, a double-click runs.
import { Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { HistoryRow, historyRows, rowLabel } from './historyRows';

export interface HistoryPopupDeps {
  /** Element the pop-up is placed above (positioned relative to it). */
  parent: HTMLElement;
  history: () => readonly string[];
  /** Whether the line takes commands now (not while answering input()). */
  enabled: () => boolean;
  highlight: (code: string) => DocumentFragment;
  /** Run one command, as if typed and Enter pressed. */
  run: (code: string) => void;
  /** Replace the input line (without counting as an edit that leaves history browsing). */
  setInput: (view: EditorView, text: string, cursor?: number) => void;
  /** The pop-up opens: close the completion list and the signature box. */
  onOpen: (view: EditorView) => void;
  editor: () => EditorView;
}

type KeyLike = { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean };

export function createHistoryPopup(d: HistoryPopupDeps) {
  const el = document.createElement('div');
  el.id = 'histpop';
  el.hidden = true;
  el.setAttribute('role', 'listbox');
  el.setAttribute('aria-multiselectable', 'true');
  d.parent.append(el);
  let rows: HistoryRow[] = [];
  let anchor = 0;   // the selection is rows anchor..active (either order)
  let active = 0;
  let moved = false;   // moved with the arrow keys (or a click): typing then edits the selection on the line

  const isOpen = () => !el.hidden;

  function open(view: EditorView): boolean {
    if (!d.enabled()) { return false; }
    rows = historyRows(d.history(), view.state.doc.toString());
    if (!rows.length) { return true; }   // nothing matches: stay on the line
    anchor = active = rows.length - 1;
    moved = false;
    d.onOpen(view);
    el.hidden = false;
    render();
    return true;
  }

  function close(): void {
    el.hidden = true;
    el.textContent = '';
    rows = [];
  }

  /** The line changed while open (typing right after Up): narrow the list; close it when nothing matches. */
  function refilter(text: string): void {
    const selected = rows[active]?.text;
    rows = historyRows(d.history(), text);
    if (!rows.length) { close(); return; }
    const keep = selected === undefined ? -1 : rows.map(r => r.text).lastIndexOf(selected);
    anchor = active = keep >= 0 ? keep : rows.length - 1;
    render();
  }

  /** Build the rows (when the list changes); moving the selection only updates classes. */
  function render(): void {
    const list = document.createElement('div');
    list.className = 'hist-list';
    rows.forEach((r, i) => {
      const row = document.createElement('div');
      row.className = 'hist-row';
      row.setAttribute('role', 'option');
      row.title = r.text;
      const count = document.createElement('span');
      count.className = 'hist-count';
      count.textContent = r.count > 1 ? `${r.count}x` : '';
      const code = document.createElement('span');
      code.className = 'hist-code';
      code.append(d.highlight(rowLabel(r.text)));
      row.append(count, code);
      row.addEventListener('mousedown', e => { e.preventDefault(); click(i, false, e.shiftKey); });   // keep the focus in the line
      row.addEventListener('dblclick', () => click(i, true, false));
      list.append(row);
    });
    const foot = document.createElement('div');
    foot.className = 'hist-foot';
    foot.textContent = 'Enter runs · → puts it on the line · Shift+↑↓ selects several · Esc closes';
    el.replaceChildren(list, foot);
    showSelection();
  }

  function showSelection(): void {
    const [lo, hi] = [Math.min(anchor, active), Math.max(anchor, active)];
    const items = el.querySelector('.hist-list')?.children ?? [];
    for (let i = 0; i < items.length; i++) {
      items[i].classList.toggle('selected', i >= lo && i <= hi);
      items[i].classList.toggle('active', i === active);
      items[i].setAttribute('aria-selected', String(i >= lo && i <= hi));
    }
    items[active]?.scrollIntoView({ block: 'nearest' });
  }

  function selection(): string[] {
    const [lo, hi] = [Math.min(anchor, active), Math.max(anchor, active)];
    return rows.slice(lo, hi + 1).map(r => r.text);
  }

  function move(delta: number, extend: boolean): boolean {
    const next = active + delta;
    if (next >= rows.length && !extend) { close(); return true; }   // Down past the newest: back to the line
    active = Math.max(0, Math.min(rows.length - 1, next));
    if (!extend) { anchor = active; }
    moved = true;
    showSelection();
    return true;
  }

  function runSelection(view: EditorView): boolean {
    const codes = selection();
    close();
    d.setInput(view, '');
    for (const code of codes) { d.run(code); }
    return true;
  }

  function putSelection(view: EditorView, atStart = false): boolean {
    const text = selection().join('\n');
    close();
    d.setInput(view, text, atStart ? 0 : text.length);
    view.focus();
    return true;
  }

  function click(i: number, double: boolean, shift: boolean): void {
    if (i < 0 || i >= rows.length) { return; }
    if (shift) { active = i; } else { anchor = active = i; }
    moved = true;
    if (double) { runSelection(d.editor()); } else { showSelection(); }
  }

  /** Keys while the pop-up is open (also used by the test hooks). */
  const keys: Record<string, (v: EditorView) => boolean> = {
    'ArrowUp': () => move(-1, false),
    'ArrowDown': () => move(1, false),
    'Shift-ArrowUp': () => move(-1, true),
    'Shift-ArrowDown': () => move(1, true),
    'PageUp': () => move(-10, false),
    'PageDown': () => move(10, false),
    'Enter': v => runSelection(v),
    'ArrowRight': v => putSelection(v),
    'Tab': v => putSelection(v),
    'ArrowLeft': v => putSelection(v, true),
    'Escape': () => { close(); return true; },
  };

  /** A key that edits text: after moving through the list it first puts the selection on the line (like MATLAB);
   *  before that, the typed text narrows the list (see refilter). */
  function editKey(v: EditorView, e: KeyLike): void {
    if (!isOpen() || !moved || e.ctrlKey || e.metaKey || e.altKey) { return; }
    if (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete') { putSelection(v); }
  }

  const extensions = [
    Prec.highest(EditorView.domEventHandlers({ keydown: (e, v) => { editKey(v, e); return false; } })),   // the key goes on to the line
    Prec.highest(keymap.of(Object.entries(keys).map(([key, run]) => ({ key, run: (v: EditorView) => isOpen() && run(v) })))),
  ];

  return {
    open, close, isOpen, refilter, editKey, click, extensions,
    /** Rows as shown ("2x cmd"), for test snapshots. */
    rowTexts: () => (isOpen() ? rows.map(r => (r.count > 1 ? `${r.count}x ` : '') + rowLabel(r.text)) : []),
    selectedTexts: () => (isOpen() ? selection() : []),
  };
}
