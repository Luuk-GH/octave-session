// Signature box while typing a call, like the editor's parameter hints: "ⓘ y = linspace (start, end, n)  2 of 2 ▾"
// above the input line, the argument at the cursor in bold, the first line of the description under it. Alt+Up/Down
// or a click on "2 of 2" switch forms, Esc closes it until the cursor leaves the call. The usage forms come from
// Octave's help (asked only when Octave is idle; cached per name by the caller's fetchHelp).
import { EditorView } from '@codemirror/view';
import type { FromWebview, HelpResult } from '../protocol';
import { activeCall, activeParam, Form, parseForm, pickForm } from './callForms';
import { firstSentence } from './helpView';

export interface SignatureBoxDeps {
  el: HTMLElement;
  /** Element the box floats above (the input row). */
  inputRow: HTMLElement;
  editor: () => EditorView;
  fetchHelp: (name: string) => Promise<HelpResult | null>;
  post: (m: FromWebview) => void;
  /** Whether the box may show now (Octave idle or in the debugger, no other pop-up open). */
  enabled: () => boolean;
}

export function createSignatureBox(d: SignatureBoxDeps) {
  const el = d.el;
  let help: HelpResult | undefined;
  let forms: Form[] = [];
  let form = 0;
  let picked = false;   // the user switched forms for this call: keep that form
  let param = 0;
  let callKey = '';     // name@offset of the call the box is about
  let dismissedKey = '';
  let anchor = 0;
  let timer: number | undefined;
  let seq = 0;

  const isOpen = () => !el.hidden;

  /** The cursor moved or the text changed: look again shortly (typing fast does not ask for every key). */
  function schedule(): void {
    clearTimeout(timer);
    timer = window.setTimeout(() => void update(), 150);
  }

  async function update(): Promise<void> {
    const view = d.editor();
    const head = view.state.selection.main.head;
    const call = d.enabled() && view.state.selection.main.empty ? activeCall(view.state.sliceDoc(0, head)) : undefined;
    if (!call) { hide('leave'); return; }
    const key = `${call.name}@${call.nameStart}`;
    if (key === dismissedKey) { return; }
    dismissedKey = '';
    if (key !== callKey) { picked = false; }
    callKey = key;
    const my = ++seq;
    const r = await d.fetchHelp(call.name);
    if (my !== seq) { return; }   // the cursor moved on meanwhile
    if (!r || (!r.signatures.length && !r.doc)) { hide('quiet'); return; }
    if (help?.name !== r.name) { forms = r.signatures.map(parseForm); }
    help = r;
    param = call.param;
    anchor = call.nameStart;
    if (!picked) { form = forms.length ? pickForm(forms, param) : 0; }
    form = Math.min(form, Math.max(0, forms.length - 1));
    render();
  }

  /** 'leave': the cursor left the call; 'dismiss': Esc (stays closed for this call); 'quiet': no help to show. */
  function hide(how: 'leave' | 'dismiss' | 'quiet' = 'leave'): void {
    seq++;
    clearTimeout(timer);
    if (how === 'dismiss') { dismissedKey = callKey; }
    if (how === 'leave') { callKey = ''; dismissedKey = ''; }
    help = undefined;
    el.hidden = true;
    el.textContent = '';
  }

  function flip(step: number): boolean {
    if (!isOpen() || forms.length < 2) { return false; }
    form = (form + step + forms.length) % forms.length;
    picked = true;
    render();
    return true;
  }

  function render(): void {
    if (!help) { return; }
    const r = help;
    el.textContent = '';
    const head = document.createElement('div');
    head.className = 'sig-head';
    const icon = document.createElement('span');
    icon.className = 'sig-icon';
    icon.textContent = 'i';
    icon.setAttribute('aria-hidden', 'true');
    if (r.docUrl) {
      icon.classList.add('clickable');
      icon.title = `Documentation of ${r.name}`;
      icon.addEventListener('mousedown', e => { e.preventDefault(); d.post({ type: 'openDoc', url: r.docUrl! }); });
    }
    const label = document.createElement('span');
    label.className = 'sig-label';
    const f = forms[form];
    if (f) {
      // The label with its parameters as spans; the one at the cursor in bold.
      const bold = activeParam(f, param);
      let pos = 0;
      f.params.forEach(([a, b], i) => {
        label.append(f.label.slice(pos, a));
        const s = document.createElement('span');
        s.className = i === bold ? 'param active' : 'param';
        s.textContent = f.label.slice(a, b);
        label.append(s);
        pos = b;
      });
      label.append(f.label.slice(pos));
    } else {
      label.textContent = firstSentence(r.doc);   // no usage lines (e.g. your own function): its help line
    }
    head.append(icon, label);
    if (forms.length > 1) {
      const count = document.createElement('button');
      count.className = 'sig-count';
      count.title = 'Other forms (Alt+Up / Alt+Down)';
      count.textContent = `${form + 1} of ${forms.length} ▾`;
      count.addEventListener('mousedown', e => { e.preventDefault(); flip(1); });
      head.append(count);
    }
    el.append(head);
    if (f && r.doc) {
      const doc = document.createElement('div');
      doc.className = 'sig-doc';
      doc.textContent = firstSentence(r.doc);
      el.append(doc);
    }
    place();
  }

  /** Float the box just above the input line, starting at the function name (kept inside the panel). */
  function place(): void {
    el.hidden = false;
    const view = d.editor();
    const c = view.coordsAtPos(Math.min(anchor, view.state.doc.length));
    const rowTop = d.inputRow.getBoundingClientRect().top;
    const left = Math.max(4, Math.min((c?.left ?? 40) - 22, window.innerWidth - el.offsetWidth - 8));
    el.style.left = `${left}px`;
    el.style.top = `${Math.max(4, Math.min(c?.top ?? rowTop, rowTop) - el.offsetHeight - 4)}px`;
  }

  // The box is fixed-positioned: follow the input line when the panel is resized.
  window.addEventListener('resize', () => { if (isOpen()) { place(); } });

  return {
    schedule, update, hide, flip, isOpen,
    /** For test snapshots. */
    state: () => ({
      label: isOpen() ? el.querySelector('.sig-label')?.textContent ?? '' : '',
      active: isOpen() ? el.querySelector('.sig-label .active')?.textContent ?? '' : '',
      count: isOpen() ? (el.querySelector('.sig-count')?.textContent ?? '').replace(/\s*▾$/, '') : '',
      docLink: isOpen() && !!el.querySelector('.sig-icon.clickable'),
      text: isOpen() ? el.textContent ?? '' : '',
    }),
  };
}
