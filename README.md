# GNU Octave Session for VS Code

A MATLAB-style workflow for [GNU Octave](https://octave.org) in VS Code: one persistent Octave session shared by
Run, the Command Window, the debugger and the Workspace view, so your workspace survives between runs.

![VS Code with the Octave extension: (1) the Workspace view, (2) the editor where F5, Ctrl+Enter and F9 run code, (3) the Command Window, the same live Octave session, and (4) the session status in the status bar](media/overview.png)

**Highlights:** [Run code](#run-code) · [Command Window](#command-window) · [Debugging](#debugging) ·
[Workspace view](#workspace-view) · [Variable viewer](#variable-viewer) · [Hover help](#hover-help) ·
[Code navigation and formatting](#code-navigation-formatting-and-syntax-checks) · [AI agents](#mcp-server-for-ai-agents)

## Features

### Run code

Run the current file (**F5** or ▶), the current `%%` section (**Ctrl+Enter**), or the selection or current line
(**F9**). Everything runs in the same session, in the base workspace, and shows up in the Command Window.
**Ctrl+Shift+Enter** runs the section and moves to the next one; **Ctrl+Down/Up** go to the next/previous section.

- Sections and selections stop at your breakpoints, their errors name the line in your file, and they can call
  functions defined anywhere in the same script.
- F5 on a file that Octave does not find by its name asks, as in MATLAB: **Add to Path** or **Change Folder**.

![Run File with F5 fills the Workspace view on the left with data, names, s and grades while the output appears in the Octave Command Window; Ctrl+Enter runs the Grades section and F9 a selected expression; then Ctrl+Shift+Enter runs the first section and moves the cursor to the next one, twice](media/gifs/run.gif)

### Command Window

The *Octave* tab in the bottom panel, next to Terminal, works like MATLAB's Command Window. It is a view of the
same session that Run, the debugger and the MCP server use: one Octave process, one workspace.

![Typing a linspace call opens the signature box with the current argument in bold; Alt+Down switches to the second form. s. with Ctrl+Space lists the struct's fields. S = load(' lists the folders and files in the current folder, data is accepted and experiment_02.mat picked. Typing p and Up opens the Command History pop-up with the commands starting with p; Shift+Up selects two and Enter runs them in order. Finally an error is shown in red and its "called from" link opens standardize.m at the failing line](media/gifs/commandwindow.gif)

- **Output:** select and copy with the mouse, errors in red, warnings in yellow. File paths and the "called from"
  lines of an error are links that open the file at that line. Long outputs collapse once the command finishes
  (*Show all N lines* expands them; `octave.commandWindow.collapseLongOutput` turns this off). `clc` clears it, and so does the *Clear* button in the title bar.
- Heavy output stays fast: it is drawn once per frame, and each command keeps its last 10,000 lines. Stop ends a
  flood at once and says how many lines it skipped.
- **Input line** with Octave syntax highlighting: **Enter** runs, **Shift+Enter** adds a line (the block runs as
  one), **Esc** clears the line.
- **Command History pop-up**, like MATLAB's: **↑** lists earlier commands that start with what you typed (a command
  repeated right after itself shows once, as `2x`). **↑/↓** move, **Shift+↑/↓** select several, **Enter** runs them
  in order, **→** (or Tab) puts them on the line to edit, **Esc** closes; double-click runs. Turn off
  `octave.commandWindow.historyPopup` to recall commands on the line with ↑/↓ instead.
- **File and folder names** complete in path arguments (`load('`, `cd `, `addpath('`, `fopen('`, `edit f`, …):
  names in Octave's current folder or the folder typed so far, folders first. Accepting a folder lists its contents.
- **Signature box** while you type a call: the function's usage forms (`linspace (start, end, n)  2 of 2`) with the
  current argument in bold; **Alt+↑/↓** switches forms, ⓘ opens the documentation.
- **Completion** pop-up from the live session (variables, struct fields, functions on the path; **Ctrl+Space** or
  **Tab**). **Tab** takes the first entry, **↑/↓** and then Enter another one; Enter alone runs what you typed.
- **Help tooltip** when you hover a name: usage, description, the defining file and, for Octave's own functions, a
  **Documentation** link to the online manual for your version. Like completion, it only asks Octave when it is idle.
- `edit name` and `open name` open scripts and functions (also Octave's own) in the VS Code editor; `edit newname`
  creates `newname.m` in the current folder, and `edit` alone opens a new untitled file. `open name` of a variable
  opens it in the variable viewer, as in MATLAB.
- Run File (F5) adds the script's name to the command history and Run Selection (F9) the selected code, so ↑ runs it
  again.
- Commands entered while Octave is busy are shown dimmed until they run; **×** drops one, Stop drops them all.
- Octave's **current folder** is shown in the title, with a button to change it.
- **`.mat` files** load with a double-click in the Explorer, by dragging them into the editor area or (from Windows
  Explorer) onto the Command Window, or with right-click → *Load into Octave*. A single click only shows a page with a
  *Load* button.
- The classic terminal view is still there: *Octave: Show Command Window as Terminal* (or the terminal icon in the
  Command Window's title bar), with history (↑/↓ with prefix search), Ctrl+C and Tab completion. Both views show
  the same session; `octave.commandWindow.view` chooses which one opens by default.

### input(), pause and Stop

When running code calls `input`, `yes_or_no` or `pause`, the input line switches to answering it, so the window
never looks stuck. While a command runs, **Stop** (or Ctrl+C, or the title-bar button) interrupts it, and Enter
queues the next command.

### Debugging

Set breakpoints in the gutter. Any run that reaches one stops there, whether from F5, F9 or a call typed in the
Command Window, and the debug view opens with the call stack, variables, watch and hover. Step with F10/F11 or
continue with F5, or run to the cursor with Ctrl+F10; at the `K>>` prompt the Command Window runs commands in the paused function's workspace.
*Errors* in the Breakpoints view works like `dbstop if error`.

![F5 stops at a breakpoint in score_summary; stepping over a line updates the variables; x(1:3) is evaluated at the K>> prompt; Ctrl+F10 runs to the line with the cursor; continue finishes the run](media/gifs/debug.gif)

### Workspace view

The *Octave* icon in the activity bar shows the variables of the session (of the current frame while debugging)
with their values; hover for size and class. Expand structs, cells and matrices. Right-click to show a variable in
the Command Window, copy its value, **Rename** it (F2), **Edit Value…** (type any Octave expression, such as
`[1 2 3]*2`) or delete it. The title bar sorts (name, class, size or Octave's order), refreshes or clears the
workspace. It updates after every command, and works on the paused function's workspace while debugging.

#### Variable viewer

**Open Variable** (right-click, Ctrl+D or Enter in the Workspace view, or `openvar A` / `open A` in the Command
Window) opens a variable in an editor tab, like MATLAB's Variables editor. Matrices show in a scrollable grid that
only fetches the visible part, so large matrices open instantly; N-D arrays get a page selector, struct fields and
cell elements open in their own tab, and Ctrl+C copies a selection as tab-separated values. It refreshes after each
command.

### Hover help

Hover a function in a `.m` editor for its usage forms and description, with links to its manual page and its
file; hover a variable for its size and class (`octave.editorHover`). Octave is only asked while it is idle.

![Hovering linspace in the editor shows its usage forms, description and a Documentation link; interp1 shows its forms and, at the bottom, the Documentation and interp1.m links; hovering the variables tq and yq shows "1x400 double variable"](media/gifs/hover.gif)

### Code navigation, formatting and syntax checks

- **Go to Definition** (F12, Ctrl+click): a variable jumps to its first assignment or parameter in the function,
  a local function to its `function` line, and other functions to their `.m` file (found through Octave's `which`
  while it is idle, otherwise in your workspace). Octave's own `.m` functions (`linspace`, `interp1`) open too.
  Built-in functions compiled into Octave (`disp`, `zeros`, `size`: `which disp` says *built-in function from the
  file libinterp/corefcn/pr-output.cc*) have no `.m` file, so F12 finds nothing for them; hover them for their help
  and a Documentation link instead.
- **Find All References** (Shift+F12) and **Rename Symbol** (F2): variables within their function, local functions
  within the file, and your own functions across all `.m` files in the workspace. Renaming a file's main function
  also renames the file. Calls by name in strings (`feval('name')`, `str2func`, `cellfun`) and `@name` handles are
  included. Octave can call functions in ways no editor can see (`eval`, names built at run time), so check the
  result before saving.
- **Format Document / Format Selection** (Shift+Alt+F): re-indents blocks (`if`, `for`, `switch`/`case`, `try`,
  functions, classdef) and puts spaces around `=` in assignments. It never changes text inside strings, comments
  or brackets, and leaves a file with unbalanced blocks alone. Settings `octave.format.functionIndent` and
  `octave.format.spaceAroundAssignment`.
- **Syntax errors** are underlined when you open or save a file: the running session parses it without running it
  (`octave.diagnostics.syntaxCheck`). Octave is only asked while it is idle; this never starts Octave.
- **File icon:** `.m` files get a small Octave icon on editor tabs and in the Explorer (when your file icon theme
  has none of its own).

### Also included

- **Completion and signature help in the editor** from the live session: functions on the path, workspace
  variables, struct fields, and argument hints from Octave's help text and your own function declarations.
- **Explorer folder menu:** right-click a folder → *Octave* to add it (with or without subfolders) to the Octave
  path or make it the current folder.
- **Language support:** syntax highlighting, outline and breadcrumbs (functions, `%%` sections, classdef members),
  folding, auto-indent, and separator lines above `%%` sections.
- **MCP server for AI agents** (optional): Claude Code, Copilot, Cursor and other agents can use the same live
  session. See below.

## Requirements

- Windows 10 or 11 with **GNU Octave 6 or newer** (tested with 11.1). Linux and macOS may work with `octave` on
  `PATH`, but are untested.
- Octave is found automatically in these places, in order:
  1. `C:\Program Files\GNU Octave\Octave-x.y.z` (the newest version), or `%LOCALAPPDATA%\Programs\GNU Octave`;
  2. a custom install folder recorded by the Octave installer;
  3. Scoop;
  4. `PATH`.

  Otherwise set `octave.executable`.

## Install

Install **GNU Octave Session** (`LuukP.octave-session`) from the Extensions view, or run
`code --install-extension LuukP.octave-session`. From a .vsix: Extensions view → **⋯ → Install from VSIX…** →
`octave-session-<version>.vsix`. Then open a `.m` file.

## Settings

| Setting | Default | |
|---|---|---|
| `octave.executable` | auto-detect | `octave-gui.exe`/`octave-cli.exe`, an Octave install folder, or a command on `PATH`. Per machine (not synced). |
| `octave.startupCommands` | `[]` | Commands run when a session starts, e.g. `["pkg load signal"]`. |
| `octave.commandWindow.view` | `webview` | Which Command Window opens: `webview` (the panel view with links, completion and help) or `terminal` (the raw Octave terminal; closing it ends the session). |
| `octave.commandWindow.collapseLongOutput` | `true` | Collapse long output once its command finishes. |
| `octave.commandWindow.historyPopup` | `true` | ↑ opens the Command History pop-up; off: ↑/↓ recall on the line. |
| `octave.editorHover` | `true` | Hover help for functions and variables in `.m` files. |
| `octave.diagnostics.syntaxCheck` | `true` | Underline syntax errors when an Octave file is opened or saved (parsed by the running session, not run). |
| `octave.format.functionIndent` | `auto` | Format Document: indent function bodies `always`, `never`, or `auto` (only when the file's functions end with `end`; nested functions always). |
| `octave.format.spaceAroundAssignment` | `true` | Format Document: `x=1` becomes `x = 1` (not inside brackets, strings or comments). |
| `octave.workspace.sort` | `name` | Workspace view order: `name`, `class`, `size` or `none` (Octave's order). |
| `octave.workspace.sortDescending` | `false` | Reverse the Workspace view order. |
| `octave.sectionSeparators` | `true` | Lines above `%%` sections. |
| `octave.mcp.enabled` | `false` | Run the MCP server for AI agents (see below). Per machine. |
| `octave.mcp.port` | `39217` | Preferred MCP port; the next 10 ports are tried if it is taken. Per machine. |

## MCP server for AI agents

An optional [MCP](https://modelcontextprotocol.io) server lets AI agents (Claude Code, Copilot, Cursor, ...) use the
**same live Octave session** you see: code an agent runs shows up in your Command Window, and variables are shared
both ways. It is off by default.

Run **Octave: Set Up MCP Server** from the Command Palette. It enables the server and offers to copy either the
`claude mcp add ...` command for Claude Code or a JSON `mcpServers` entry for other clients. The connection is
`http://127.0.0.1:<port>/mcp` with an `Authorization: Bearer <token>` header. The token is stable across restarts;
**Octave: Reset MCP Token** replaces it. Octave itself starts when an agent first needs it.

| Tool | What it does |
|---|---|
| `octave_run` | Run code in the base workspace (echoed in the Command Window); returns the output. |
| `octave_run_file` | Run a `.m` script by path, with your breakpoints active. |
| `octave_status` | Session state, Octave version, current folder, call stack when debugging. |
| `octave_workspace` | List variables with class, size and a value preview. |
| `octave_get_value` | Display text of a side-effect-free expression (hidden, not echoed). |
| `octave_help` | Usage signatures and help text of a function. |
| `octave_interrupt` | Abort the running command. |
| `octave_debug` | Continue, step, step in/out or quit while stopped at a breakpoint. |
| `octave_breakpoints` | List, add or remove editor breakpoints. |

**Security:** the server listens on `127.0.0.1` only, requires the bearer token, rejects foreign `Origin` and `Host`
headers, and never starts in an untrusted workspace. Still, an agent that has the token can run **any** Octave code,
including `system()`, with your user rights. Enable it only when you want that, treat the token like a password
(the copied command and JSON contain it), and reset it if it leaks.

### Agent skills

`agent-toolkit/` holds skills that teach agents how to use these tools well (run code, debugging, testing,
code review), as a Claude Code plugin or plain `SKILL.md` folders for other agents. See
`agent-toolkit/README.md` in the repository.

## Tips and troubleshooting

- **The MATLAB extension is also installed?** Both claim `.m` files. The first time a `.m` file opens as MATLAB,
  this extension offers to switch. Or add `"files.associations": { "*.m": "octave" }` to your settings.
- **Restricted Mode:** in an untrusted folder, highlighting, outline and folding still work. Running code needs a
  trusted workspace.
- **Something doesn't work?** Open *Output → Octave Session* for the log. *Octave: Restart Session* starts a
  fresh Octave.
- **Ctrl+C** interrupts Octave through a small Windows PowerShell helper. If PowerShell is blocked by policy,
  use *Restart Session* instead.
- **Pause** in the debugger isn't possible on Windows. Use breakpoints, or Stop.
- **`input`, `yes_or_no`, `pause` and `clc`** are wrapped by small helper functions while the extension's session
  runs (like `edit`, `open` and `openvar`), so the Command Window knows when Octave waits for an answer. `pause` with no
  argument waits for Enter in the Command Window (Octave's own `pause` waits for a key in a hidden console window).
  `which input` shows the wrapper; it calls Octave's built-in function.
- A script's own functions exist only once Octave has reached their definition, so F5 on a script that calls a function
  defined further down fails in Octave (not in MATLAB). Define it first, or run the code as a section.
- **`.mat` files with another extension that opens them** (such as *MATLAB Command Window*): VS Code asks once which one
  to use; right-click a file → *Open With…* to change it.
- Scripts are run by name, like MATLAB. A file name that isn't a valid Octave name
  (spaces, dashes) still runs, but without breakpoints.
- **Ctrl+Up/Down** move between `%%` sections in Octave editors instead of scrolling the editor by a line. Your own
  `keybindings.json` entries for these keys (or for F5, Ctrl+Enter, Ctrl+Shift+Enter, F9, Ctrl+F10) win over the
  extension's.

## Development

```
npm install
npm run compile          # type-check and bundle (dist/extension.js, commandWindow.js, variableViewer.js)
npm run package          # build octave-session-<version>.vsix
npm run test:unit        # parser, grammar, completion helpers, sections, command queue, control records,
                         # workspace edits, Command Window input and output logic, variable viewer
npm run smoke            # session core against a real Octave
npm run smoke:debug      # debugger core against a real Octave
npm run test:prompts     # prompt detection (input, pause, keyboard, debugger) and the queue against Octave
npm run test:integration # end-to-end in a separate VS Code instance (OCTAVE_IT_BASE: its own folder)
npm run bench:flood      # Command Window output-flood benchmark
```

The README GIFs are recorded by `scripts/demo/run-demo.mjs` with the `highlights.js` driver and built with
`scripts/demo/make-gifs.py` (see the comments in those files).

## Credits

The icon is based on the GNU Octave logo, with record grooves added for the "session". This extension is not part
of or endorsed by the GNU Octave project or MathWorks.
