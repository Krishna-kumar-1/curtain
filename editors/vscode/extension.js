// Shows Curtain's mistakes while you type, offers its fixes, and runs the file.
const vscode = require('vscode');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
exports.activate = (ctx) => {
  const marks = vscode.languages.createDiagnosticCollection('curtain');
  const fixes = new Map();
  let timer;
  const cmd = () => vscode.workspace.getConfiguration('curtain').get('command');
  const check = (doc) => {
    if (doc.languageId !== 'curtain') return;
    const dir = path.dirname(doc.fileName);
    const tmp = path.join(fs.existsSync(dir) ? dir : os.tmpdir(), `.check-${process.pid}.ctn`);
    fs.writeFileSync(tmp, doc.getText());
    execFile(cmd(), ['check', tmp, '--json'], { shell: process.platform === 'win32' }, (_, out) => {
      fs.rm(tmp, () => {});
      let r;
      try {
        r = JSON.parse(out);
      } catch {
        return;
      }
      const list = [];
      const mine = [];
      for (const [xs, level] of [
        [r.errors, 0],
        [r.warnings, 1],
      ])
        for (const e of xs) {
          if (path.basename(e.file) !== path.basename(tmp)) continue;
          const range = new vscode.Range(e.line - 1, e.col - 1, e.line - 1, e.col - 1 + e.length);
          const d = new vscode.Diagnostic(range, e.message + (e.hint ? `\n${e.hint}` : ''), level);
          d.code = e.code;
          d.source = 'curtain';
          list.push(d);
          if (e.fix) mine.push({ range, d, fix: e.fix });
        }
      marks.set(doc.uri, list);
      fixes.set(doc.uri.toString(), mine);
    });
  };
  ctx.subscriptions.push(
    marks,
    vscode.workspace.onDidOpenTextDocument(check),
    vscode.workspace.onDidChangeTextDocument((e) => {
      clearTimeout(timer);
      timer = setTimeout(() => check(e.document), 300);
    }),
    vscode.languages.registerCodeActionsProvider('curtain', {
      provideCodeActions: (doc, range) =>
        (fixes.get(doc.uri.toString()) || [])
          .filter((f) => f.range.intersection(range))
          .map((f) => {
            const a = new vscode.CodeAction(`Change to ${f.fix.text.trim()}`, vscode.CodeActionKind.QuickFix);
            a.edit = new vscode.WorkspaceEdit();
            a.edit.replace(
              doc.uri,
              new vscode.Range(doc.positionAt(f.fix.pos), doc.positionAt(f.fix.end)),
              f.fix.text,
            );
            a.diagnostics = [f.d];
            a.isPreferred = true;
            return a;
          }),
    }),
    vscode.commands.registerCommand('curtain.run', async () => {
      const d = vscode.window.activeTextEditor?.document;
      if (!d) return;
      await d.save();
      const t =
        vscode.window.terminals.find((x) => x.name === 'Curtain') || vscode.window.createTerminal('Curtain');
      t.show();
      t.sendText(`${cmd()} run "${d.fileName}"`);
    }),
  );
  vscode.workspace.textDocuments.forEach(check);
};
