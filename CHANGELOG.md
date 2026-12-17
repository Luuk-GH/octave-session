# Changelog

## 0.5.0

- **Run Section and Run Selection keep the line numbers of your file:** an error names the right line and its link goes
  there (before: `vscode_block_N` and a line counted from the start of the section). **Breakpoints stop in them**, and
  the debugger shows your file.
- Sections and selections can call functions defined anywhere in the same script. Run File (F5) says so when a script
  calls one of its functions before Octave has reached the definition.
- **F5 on a file that Octave does not find by its name** asks, as in MATLAB: *Add to Path* or *Change Folder*. Before, it
  ran from the file's folder without saying so, and the name in the history (↑) failed afterwards. A file that is found
  runs by its name in Octave's current folder; it no longer switches to the file's folder for the run.
- **Queued commands** are shown, dimmed, until they run; × drops one, Stop drops all.
- **Octave's current folder** in the Command Window's title, with a button to change it.
- **`.mat` files:** double-click in the Explorer, drag into the editor area, drop on the Command Window (from Windows
  Explorer) or right-click → *Load into Octave*.
- Command Window completion: nothing is selected when the list opens, so Enter runs what you typed. Tab takes the first
  entry; after ↑/↓ Enter takes the selected one.
- Run Selection (F9) adds the code to the command history.
- All lines of a warning and its "called from" lines are yellow; the lines after the first were red.
- Fixed: "[1]" was printed when code run at `K>>` stopped at a breakpoint itself.

## 0.4.0

- **Go to Definition** (F12) for variables (first assignment or parameter), local functions and function files
  (through Octave's `which` while it is idle, otherwise a search of the workspace; Octave is never started for it).
  Built-in functions compiled into Octave (`disp`, `zeros`) have no `.m` file, so F12 finds nothing for them.
- **Find All References** and **Rename Symbol** (F2): variables within their function, local functions within
  their file, and workspace functions across all `.m` files, including `@name` handles and names passed as strings
  to `feval`, `str2func`, `cellfun` and `arrayfun`. Renaming a file's main function renames the file too. Comments,
  strings, struct fields and command-syntax words are left alone; built-in functions and keywords are refused.
- **Format Document / Format Selection**: block re-indentation (MATLAB style, `case` inside `switch`), spaces
  around `=` in assignments, trailing whitespace removed. Continuation lines and multi-line matrices keep their
  alignment; strings, comments and bracket contents are never changed; files with unbalanced blocks are left as
  they are. Settings `octave.format.functionIndent` and `octave.format.spaceAroundAssignment`.
- **Syntax errors in the editor and the Problems panel** when an Octave file is opened or saved: the running
  session parses the file without running it (setting `octave.diagnostics.syntaxCheck`). A save while Octave is busy
  is checked once it is idle again.
- **File icon** for `.m` files on editor tabs, in the breadcrumbs and in the Explorer (used when the file icon
  theme has none for Octave).
- Fix: file name completion in the Command Window (`load('`) could stay empty for a few seconds after a command,
  while the editor's function list was being refreshed in the background. It now waits for the current folder.
- README: the GIFs were re-recorded and cut down to four (Run with the Workspace view, Command Window with history
  and path completion, Debugging, Hover help); the other features are described in text.

## 0.3.0

- **Figure windows close with their close button** (and other figure callbacks, such as uicontrols, run) while
  Octave waits for a command. With stdin on a pipe, Octave never processed figure events by itself, so the button
  did nothing until you typed `close`. The extension now processes them a few times a second while figures are open.
- Variable viewer: after a fast scroll across a large matrix, the cells in view load at once (0.6 s, was 1–3 s):
  one fetch at a time, for what is in view, instead of queuing one per scroll position.
- README: new highlight GIFs for every feature (history pop-up, path completion, signature box, hover help,
  variable viewer, Workspace edits, Run and Advance, Run to Cursor, Stop during a flood).
- Run File (F5) adds the script's name to the command history, as in MATLAB.
- `open name` of a variable opens it in the variable viewer (it said "unable to find file").
- The Command Window's cursor is visible (2 px, in the theme's cursor colour) and blinks as soon as the Command
  Window gets the focus, also when you click its tab or switch back to VS Code.
- **Command History pop-up** on ↑ in the Command Window, like MATLAB's: earlier commands that start with what you
  typed (a direct repeat shows once as `2x`). ↑/↓ move, Shift+↑/↓ select several, Enter runs them in order, → or
  Tab puts them on the line, Esc closes, double-click runs. Setting `octave.commandWindow.historyPopup` (off: ↑/↓
  recall on the line as before).
- **File and folder name completion** in path arguments (`load('`, `cd `, `addpath('`, `fopen('`, `imread('`,
  `edit f`, …): names in Octave's current folder or the folder typed so far, folders first; accepting a folder
  lists its contents. Works while Octave is busy.
- **Signature box** while typing a call (replaces the usage line under the input): the usage forms from Octave's
  help with "1 of N", the current argument in bold, Alt+↑/↓ to switch forms, ⓘ for the documentation.
- **Variable viewer** (*Open Variable*: Workspace view context menu, Ctrl+D or Enter there, the Command Palette, or
  `openvar A` in the Command Window). Matrices open in a scrollable grid in an editor tab that only fetches what is
  visible, so million-element matrices open instantly; complex, integer, logical, char, sparse and N-D arrays
  (page selector); struct fields and cell elements open in their own tab; other values show as `disp` text.
  Refreshes after each command, follows the debugger's frame, and Ctrl+C copies a selection as tab-separated text.
- **Output floods no longer freeze the Command Window.** Output is drawn once per frame, in pieces the browser skips
  while out of view, and one command keeps its last 10,000 lines. 20,000 lines are on screen in 0.3 s (was 37 s)
  and the window keeps answering (was frozen for minutes). Stop during a flood ends it at once, says how many lines
  it skipped, and `>>` returns in about 0.1 s (before: not within 4 minutes). The terminal view batches its writes too.
- The Command Window's help tooltip shows formatted help text instead of raw Texinfo (`@code{…}`).
- **Hover help in Octave editors:** usage, description, a link to the defining file and a Documentation link.
  Workspace variables show their size and class. Octave is only asked while idle (`octave.editorHover`).
- **Documentation links** to the online Octave manual for your Octave version, for Octave's own functions, in the
  editor hover and the Command Window's help tooltip. The page is found through the manual installed with Octave;
  nothing goes over the network until you click.
- **Run Section and Advance** (Ctrl+Shift+Enter), **Go to Next/Previous Section** (Ctrl+Down/Up), and **Run to
  Cursor** (Ctrl+F10) while stopped in the debugger.
- **Explorer folder menu** (*Octave* submenu): Add to Octave Path, Add with Subfolders, Change Current Folder Here.
- **Workspace view:** Rename Variable (F2), Edit Value… (any Octave expression; on an error the variable is left
  unchanged) and a Sort menu (name, class, size or Octave's order; ascending or descending; settings
  `octave.workspace.sort` and `octave.workspace.sortDescending`). Variables are now sorted by name by default.
  Also works on the debugger's current frame.
- New setting `octave.commandWindow.collapseLongOutput` (default on).
- Restart Session now also forgets cached help texts.

## 0.2.0

- **First Marketplace release**, published as `LuukP.octave-session`. If you installed an earlier .vsix
  (`local.octave-session`), uninstall it first: both register the same commands.
- README with highlight GIFs for each feature.
- New icon: the Octave ring drawn as a vinyl record.
- With the Command Window as the default view, starting the debugger no longer switches the panel to VS Code's
  Debug Console (Octave's Command Window is where you type while paused). Set `internalConsoleOptions` in a
  launch configuration to change this.
- **Command Window** in the bottom panel (*Octave* tab next to Terminal), modelled on MATLAB's: HTML output with
  mouse selection, errors in red, clickable file/line links (paths and "called from" frames) and collapsible long
  outputs; a CodeMirror input line with Octave highlighting, Enter / Shift+Enter, prefix-filtered history,
  a completion pop-up and help tooltip from the live session (only asked when Octave is idle), a usage hint while
  typing a call, and a Stop button. It shares the one Octave process and workspace with Run, the debugger, the
  terminal and the MCP server; output is replayed when the view is opened later.
- **`octave.commandWindow.view`** (`webview` by default, or `terminal`): which Command Window opens. The terminal view
  stays available (*Octave: Show Command Window as Terminal*); closing it only ends the session when it is the
  chosen view.
- **`input`, `yes_or_no` and `pause`** no longer leave the Command Window looking busy: both views switch to
  answering them, and Stop works while Octave waits. `pause` without an argument now continues on Enter (it used to
  wait for a key in Octave's hidden console, so only Ctrl+C ended it). **`clc`** clears the Command Window.
- **Command queue**: one line in flight at a time (as before), now in its own tested class. Completion and help
  queries are refused at once while a command runs instead of waiting behind it.

## 0.1.3

- **`edit` and `open` open files in VS Code:** `edit name` / `open name` open a script or function (yours or
  Octave's) in the editor, `edit newname` creates `newname.m` in the current folder, `edit` opens an untitled
  Octave file. `open` of other files (`.mat`, `.ofig`, ...) works as before.
- **Agent skills** in `agent-toolkit/` (not part of the .vsix): a Claude Code plugin `octave-core` with four skills
  that teach agents to use the MCP server: run code, debugging, testing (Octave's `%!` test blocks) and code review.

## 0.1.2

- **Workspace view** (Octave icon in the activity bar): variables of the live session, or of the current frame while
  debugging, with value, size and class. Structs, cells and matrices expand. Show in Command Window, Copy Value,
  Copy Expression, Delete (also the Delete key) and Clear Workspace. It refreshes after each command and debugger
  step while visible, and appears once Octave is used in a window.

## 0.1.1

- **MCP server for AI agents** (off by default, `octave.mcp.enabled`): Claude Code, Copilot, Cursor and other MCP
  clients can run code, inspect the workspace, read help, interrupt and drive the debugger in the same live Octave
  session you see. Streamable HTTP on `127.0.0.1` with a bearer token. *Octave: Set Up MCP Server* copies the
  connection details; *Octave: Reset MCP Token* replaces the token.
- The extension now activates at VS Code startup (it starts no Octave process until needed). The status bar item
  only appears once an Octave file is open or a session starts.
- **Robustness fixes:**
  - Closing VS Code while a program runs no longer leaves Octave running in the background.
  - Incomplete input in the Debug Console (`if x`) is a parse error instead of jamming the session.
  - Breakpoint changes dropped by Ctrl+C are sent again; none are sent into a half-typed block.
  - Debugger requests while a program runs fail with "Octave is running" instead of hanging.
  - Octave that never shows a prompt is stopped after 120 s; a failed setup no longer leaves a half-working session.
  - Output and exit events of a replaced session no longer reach the new one.
  - Signature help is refreshed after a `.m` file is saved.

## 0.1.0

First release.

- **Persistent session:** one Octave session behind the *Octave* Command Window. It runs files, selections and
  `%%` sections, and Ctrl+C interrupts it.
- **Breakpoint debugger** on the same session: breakpoints apply in any run, the debugger attaches automatically,
  and you get stepping, call stack, variables, watch, hover and the debug console.
- **Completion and signature help** from the live session, with a cached function list while Octave is busy.
  Tab completion and usage hints in the Command Window.
- **Language support:** syntax highlighting, outline, folding, indentation and section separators.
- **Robust setup for other PCs:**
  - Octave is found in standard folders, custom install locations (registry), Scoop and `PATH`.
  - `octave.executable` accepts files, folders and commands.
  - Octave starts with the same environment its own launcher sets.
  - Works with Octave 6+.
  - Clear messages when Octave is missing or fails to start.
  - Workspace Trust support.
  - A hint when the MATLAB extension claims `.m` files.
  - Temp folders from crashed sessions are cleaned up.
