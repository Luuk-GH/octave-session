# Octave VS Code extension
Goal: MATLAB-extension-like experience for GNU Octave in VS Code.
Read PLAN.md before starting. Decisions: one self-contained TypeScript extension,
Windows target, persistent octave-cli session, v1 = run file/selection/%% section + breakpoint debugging.
Commands: npm install; npm run compile; npm run package (builds the .vsix); press F5 in VS Code for the Extension Development Host.
Tests: npm run test:unit (sections, language, MCP protocol/HTTP, control records, command queue, workspace edits, Command Window input logic, variable viewer, output flood, symbols/navigation, formatting, syntax-error parsing); npm run smoke; npm run smoke:debug; npm run test:prompts; npm run test:integration (also drives the Command Window and variable viewer webviews through their test hooks; set OCTAVE_IT_BASE to a unique folder to run several at once, OCTAVE_IT_ONLY=viewer, =format or =parity (sections, F5 question, queue, .mat files) for only those checks); npm run bench:flood (Command Window output-flood benchmark).
Project: ~\Projects\octave-extension. Octave (dev machine): C:\Program Files\GNU Octave\Octave-11.1.0\mingw64\bin (octave-gui.exe --no-gui is spawned). Test .m files live in /test.
Spike findings (interrupt, figures, debugger behaviour) are in spike/RESULTS.md.