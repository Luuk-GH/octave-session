// The small Markdown subset that texinfoToMarkdown / escapeMarkdown produce (`code`, *emphasis*, **strong**,
// backslash escapes), split into styled text runs. The webview builds DOM text nodes from them, so help text can
// never inject HTML. Pure; unit-tested.

export type RunStyle = 'text' | 'code' | 'em' | 'strong';
export interface Run { text: string; style: RunStyle; }

export function markdownRuns(md: string): Run[] {
  const runs: Run[] = [];
  const add = (text: string, style: RunStyle) => {
    if (!text) { return; }
    const last = runs[runs.length - 1];
    if (last && last.style === style) { last.text += text; } else { runs.push({ text, style }); }
  };
  parse(md, 'text', add);
  return runs;
}

function parse(md: string, style: RunStyle, add: (text: string, style: RunStyle) => void): void {
  let text = '';
  const flush = () => { add(text, style); text = ''; };
  let i = 0;
  while (i < md.length) {
    const c = md[i];
    if (c === '\\' && i + 1 < md.length) { text += md[i + 1]; i += 2; continue; }
    if (c === '`') {
      const end = md.indexOf('`', i + 1);
      if (end > i) { flush(); add(md.slice(i + 1, end), 'code'); i = end + 1; continue; }
    }
    if (c === '*') {
      const strong = md.startsWith('**', i);
      const mark = strong ? '**' : '*';
      const end = closing(md, i + mark.length, mark);
      if (end > i + mark.length) {
        flush();
        // Emphasis inside strong (or the reverse) is rare: the inner text keeps the outer style.
        parse(md.slice(i + mark.length, end), style === 'text' ? (strong ? 'strong' : 'em') : style, add);
        i = end + mark.length;
        continue;
      }
    }
    text += c;
    i++;
  }
  flush();
}

/** Index of the closing `mark` (not escaped, not inside `code`), or -1. */
function closing(md: string, from: number, mark: string): number {
  for (let j = from; j < md.length; j++) {
    if (md[j] === '\\') { j++; continue; }
    if (md[j] === '`') { const e = md.indexOf('`', j + 1); if (e > j) { j = e; continue; } }
    if (md.startsWith(mark, j) && (mark === '**' || md[j + 1] !== '*')) { return j; }
    if (mark === '*' && md.startsWith('**', j)) { j++; }   // skip a nested **strong** marker
  }
  return -1;
}
