/* global Terminal, FitAddon, terminal */
const term = new Terminal({
  theme: { background: '#020617', foreground: '#f8fafc', cursor: '#ffffff' },
  fontFamily: 'Menlo, Consolas, monospace',
  fontSize: 12,
  cursorBlink: true,
});
const fit = new FitAddon.FitAddon();
term.loadAddon(fit);
term.open(document.getElementById('terminal'));
fit.fit();

let running = true;
const start = () => {
  running = true;
  terminal.start({ cols: term.cols, rows: term.rows });
};
terminal.onData(data => term.write(data));
terminal.onExit(() => {
  running = false;
  term.write('\r\n[process exited - press Enter to restart]\r\n');
});
term.onData((data) => {
  if (running) terminal.input(data);
  else if (data === '\r') start();
});
term.onResize(size => terminal.resize(size));
window.addEventListener('resize', () => fit.fit());
start();
term.focus();
