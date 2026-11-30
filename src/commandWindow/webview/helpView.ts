// Help from Octave as DOM: the hover tooltip of the input line. Help text arrives as Markdown (texinfoToMarkdown) and
// is built from text nodes only (markdownRuns), so nothing in it can inject HTML.
import { shortenMarkdown } from '../../language/signatures';
import type { FromWebview, HelpResult } from '../protocol';
import { markdownRuns } from './markdownInline';

const RUN_TAG = { text: '', code: 'code', em: 'em', strong: 'strong' } as const;

/** Markdown (the subset texinfoToMarkdown produces) as DOM. */
export function markdownDom(md: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  for (const r of markdownRuns(md)) {
    const tag = RUN_TAG[r.style];
    if (!tag) { frag.append(r.text); continue; }
    const el = document.createElement(tag);
    el.textContent = r.text;
    frag.append(el);
  }
  return frag;
}

/** "Documentation": opened by the extension (vscode.env.openExternal); a webview cannot open a browser itself. */
export function docLink(r: HelpResult, post: (m: FromWebview) => void, className = 'link help-docurl'): HTMLElement {
  const d = document.createElement('a');
  d.className = className;
  d.textContent = 'Documentation';
  d.title = r.docUrl ?? '';
  d.addEventListener('mousedown', e => { e.preventDefault(); if (r.docUrl) { post({ type: 'openDoc', url: r.docUrl }); } });
  return d;
}

export function helpDom(r: HelpResult, post: (m: FromWebview) => void): HTMLElement {
  const div = document.createElement('div');
  div.className = 'help';
  for (const s of r.signatures.slice(0, 6)) {
    const code = document.createElement('div');
    code.className = 'help-sig';
    code.textContent = s;
    div.append(code);
  }
  const md = r.docMd ?? '';
  if (md || r.doc) {
    const d = document.createElement('div');
    d.className = 'help-doc';
    if (md) { d.append(markdownDom(shortenMarkdown(md, 400))); }
    else { d.textContent = r.doc.length > 400 ? r.doc.slice(0, 397) + '…' : r.doc; }
    div.append(d);
  }
  if (r.file) {
    const f = document.createElement('a');
    f.className = 'link help-file';
    f.textContent = r.file;
    f.addEventListener('mousedown', e => { e.preventDefault(); post({ type: 'openFile', file: r.file! }); });
    div.append(f);
  }
  if (r.docUrl) { div.append(docLink(r, post)); }
  return div;
}

/** The first sentence of a description (for the signature box), at most about `max` characters. */
export function firstSentence(doc: string, max = 160): string {
  const first = /^.*?[.!?](?=\s|$)/.exec(doc)?.[0] ?? doc;
  return first.length > max ? first.slice(0, max - 3) + '…' : first;
}
