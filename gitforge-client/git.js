// Every git invocation from the main process goes through here. Arguments are
// passed as an array (no shell), so file names, messages and refs are never
// interpreted. Values that git itself could read as options are validated.
const { execFile } = require('child_process');
const path = require('path');

const MAX_BUFFER = 1024 * 1024 * 10;

function runGit(args, repoPath, options = { trim: true }) {
  return new Promise((resolve, reject) => {
    execFile('git', ['-c', 'core.quotePath=false', ...args], { cwd: path.normalize(repoPath), maxBuffer: MAX_BUFFER }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr ? stderr.trim() : error.message));
      } else {
        resolve(options.trim ? stdout.trim() : stdout);
      }
    });
  });
}

/** For positional values (refs, names, keys) that must never be parsed as an option. */
function operand(value, what = 'value') {
  const text = String(value ?? '');
  if (!text || text.startsWith('-')) {
    throw new Error(`Invalid ${what}: "${text}"`);
  }
  return text;
}

/** Remote URLs: also rejects "<helper>::" transports such as ext::, which run commands. */
function remoteUrl(value) {
  const url = operand(value, 'URL');
  if (/^[A-Za-z0-9+.-]+::/.test(url)) {
    throw new Error(`Unsupported URL transport: "${url}"`);
  }
  return url;
}

function integer(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) {
    throw new Error(`Invalid number: "${value}"`);
  }
  return String(number);
}

/** Splits a command line into words, honouring quotes. Nothing is expanded. */
function tokenize(command) {
  const words = [];
  let word = null;
  let quote = null;
  for (const char of String(command)) {
    if (quote) {
      if (char === quote) quote = null;
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      word ??= '';
    } else if (/\s/.test(char)) {
      if (word !== null) words.push(word);
      word = null;
    } else {
      word = (word ?? '') + char;
    }
  }
  if (quote) throw new Error('Unterminated quote in command');
  if (word !== null) words.push(word);
  return words;
}

const GRAPH_OPTIONS = /^(--(graph|all|oneline|decorate|branches|tags|remotes|abbrev-commit|color=always|color|(pretty|format|date)=.*)|-n|\d+)$/;

/** Turns a graph view command into git arguments. Only read-only `git log` options pass. */
function parseLogCommand(command) {
  const [program, subcommand, ...rest] = tokenize(command);
  if (program !== 'git' || subcommand !== 'log') {
    throw new Error('Only "git log" commands are allowed for graph views');
  }
  const rejected = rest.find(word => !GRAPH_OPTIONS.test(word));
  if (rejected !== undefined) {
    throw new Error(`Option not allowed in graph view: "${rejected}"`);
  }
  if (!rest.some(word => word.startsWith('--color'))) rest.push('--color=always');
  return ['log', ...rest];
}

/** Equivalent of `sort | uniq -c | sort -nr | head`, without a shell. */
function countLines(output, limit = 10) {
  const counts = new Map();
  for (const line of output.split('\n')) {
    if (line) counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([line, count]) => `${count} ${line}`)
    .join('\n');
}

module.exports = { MAX_BUFFER, runGit, operand, remoteUrl, integer, tokenize, parseLogCommand, countLines };
