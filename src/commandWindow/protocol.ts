// Messages between the extension and the Command Window webview. Shared by both sides (no VS Code or DOM imports).

/** What the input line does when Enter is pressed. */
export type InputMode =
  | 'ready'     // >>  run a command
  | 'debug'     // K>> run a command in the debugger's frame
  | 'more'      // continuation line of an unfinished statement
  | 'input'     // answer input() / yes_or_no / pause (goes to stdin)
  | 'busy'      // a command runs: Enter queues the next one
  | 'exited';   // no session: Enter starts one and runs the command

export interface CompletionItem { label: string; kind: 'v' | 'f' | 'k' | 'F'; }

export interface HelpResult {
  name: string;
  /** Usage forms, e.g. "y = zeros (m, n)". */
  signatures: string[];
  /** Short description. */
  doc: string;
  /** The same description as Markdown (texinfoToMarkdown); the webview renders it as text runs, never as HTML. */
  docMd?: string;
  /** Defining file, when it is an m-file. */
  file?: string;
  /** Page of Octave's online manual (Octave's own functions only). */
  docUrl?: string;
}

/** Settings that change how the webview renders (sent when it loads and when they change). */
export interface WebviewSettings {
  /** octave.commandWindow.collapseLongOutput: collapse long output once its command finishes. */
  collapseLongOutput: boolean;
  /** octave.commandWindow.historyPopup: Up opens the Command History pop-up (off: Up/Down recall on the line). */
  historyPopup: boolean;
}

/** A file or folder name for the completion pop-up; `insert` replaces the name typed after the last separator. */
export interface PathChoice { label: string; insert: string; folder: boolean; }

/** Extension -> webview. */
export type ToWebview =
  | { type: 'config'; settings: WebviewSettings }
  | { type: 'echo'; text: string; prompt: string }
  /** A command that waits behind the running one; until `unqueued`. */
  | { type: 'queued'; id: number; text: string }
  | { type: 'unqueued'; id: number }
  /** A dropped file that was not found on disk: send its bytes (the user wants a copy), or forget it. */
  | { type: 'sendDropBytes'; id: number }
  | { type: 'forgetDrop'; id: number }
  | { type: 'output'; text: string; stream: 'out' | 'err' }
  | { type: 'trimmed'; lines: number }    // replay: this many earlier lines of the command's output were dropped
  | { type: 'skipped'; lines: number }    // Stop: this many lines of output were skipped until the prompt
  | { type: 'info'; text: string }
  | { type: 'mode'; mode: InputMode; source?: string }
  | { type: 'echoInput'; text: string }
  | { type: 'clear' }
  | { type: 'history'; entries: string[] }
  | { type: 'completions'; id: number; items: CompletionItem[] | null }
  | { type: 'help'; id: number; result: HelpResult | null }
  | { type: 'pathCompletions'; id: number; result: PathChoice[] | null }
  | { type: 'focus' }
  | { type: 'test'; id: number; action: TestAction };

/** Webview -> extension. */
export type FromWebview =
  | { type: 'ready' }
  | { type: 'submit'; code: string }
  | { type: 'stop' }
  | { type: 'cancelQueued'; id: number }
  | { type: 'dropFiles'; uris: string[] }
  /** A file dropped from outside VS Code (the webview cannot see its path), and its bytes when asked for. */
  | { type: 'dropFileInfo'; id: number; name: string; size: number; lastModified: number }
  | { type: 'dropFileData'; id: number; name: string; data: Uint8Array }
  | { type: 'complete'; id: number; prefix: string }
  /** File and folder names for the path typed so far, relative to Octave's current folder (see webview/pathArgs.ts). */
  | { type: 'completePaths'; id: number; typed: string; quote: '' | "'" | '"' }
  | { type: 'help'; id: number; name: string }
  | { type: 'openFile'; file: string; line?: number }
  | { type: 'openFunction'; name: string; line?: number }
  | { type: 'openDoc'; url: string }
  | { type: 'clear' }
  | { type: 'testResult'; id: number; result: unknown };

/** Test hooks (integration tests only; the webview ignores them unless built with test hooks enabled). */
export type TestAction =
  | { kind: 'snapshot' }
  | { kind: 'type'; text: string }
  | { kind: 'key'; key: TestKey }
  | { kind: 'historyClick'; index: number; double?: boolean; shift?: boolean }
  | { kind: 'signatureCount' }
  | { kind: 'clickLink'; index: number }
  | { kind: 'toggleCollapse'; index: number }
  | { kind: 'clickStop' }
  | { kind: 'cancelQueued'; index: number }
  /** A file dragged from outside VS Code (only its bytes, base64), dropped on the input line. */
  | { kind: 'dropFile'; name: string; base64: string; lastModified?: number }
  | { kind: 'hoverShow'; word: string }
  | { kind: 'hover'; word: string }
  | { kind: 'ping' }                       // round trip only: how quickly the webview answers
  | { kind: 'tail'; chars: number }       // cheap look at the end of the output (flood tests): a Tail
  | { kind: 'copyText' };                 // select the whole output and return what a copy would get

/** What a tail test action reports (no innerText of the whole output, which is slow after a flood). */
export interface Tail {
  tail: string;            // last characters of the last block's output
  marker: string;          // the block's "… N earlier lines not shown" text, if any
  head: string;            // first characters of the last block's (kept) output
  blockLines: number;      // lines of output the last block keeps
  collapsed: boolean;      // whether the last block is collapsed
  skipped: string;         // text of the last "lines skipped" note, if any
  mode: InputMode;
  input: string;
  nodes: number;           // DOM elements in the output area
  heap?: number;           // used JS heap (bytes), where the browser reports it
  queued: number;          // output characters waiting for the next frame
  errorTail: string;       // last characters of error-styled text
  draws: number; drawMs: number; drawMax: number;   // frame drawing since the last tail
}

/** Keys the test hooks can press (run through the input line's keymaps, as real keys are). */
export type TestKey = 'Enter' | 'Shift-Enter' | 'ArrowUp' | 'ArrowDown' | 'Escape' | 'Tab' | 'Ctrl-Space' | 'Shift-ArrowUp'
  | 'Shift-ArrowDown' | 'ArrowRight' | 'ArrowLeft' | 'Backspace' | 'Alt-ArrowUp' | 'Alt-ArrowDown' | 'Home';

/** What a snapshot reports. */
export interface Snapshot {
  text: string;            // output area text
  errorText: string;       // text of error-styled spans
  mode: InputMode;
  prompt: string;
  input: string;           // input line content
  links: { text: string; file?: string; func?: string; line?: number }[];
  collapsed: number;       // number of collapsed output blocks
  completions: string[];   // labels in the open completion pop-up
  completionSelected: number;   // index of the selected one, -1: none
  queued: string[];        // commands shown as waiting
  warningText: string;     // text of warning-styled spans
  tooltip: string;         // text of the signature box (usage forms while typing a call)
  stopVisible: boolean;
  highlighted: string[];   // token classes used in the input line (syntax highlighting)
  cursor: number;          // cursor offset in the input line
  historyPopup: string[];  // rows of the open Command History pop-up ("2x cmd" for repeats), oldest first
  historySelected: string[]; // commands of the selected rows
  signature: string;       // the signature box's usage form ('' when closed)
  signatureActive: string; // the parameter shown in bold
  signatureCount: string;  // "1 of 3" ('' with a single form)
  signatureDocLink: boolean; // the box's ⓘ opens the documentation
}
