// Unstage and discard. Unlike a bare `git checkout`, these handle new files,
// renames and directories, and let failures reach the UI.
const { runGit } = require('./git');

const git = (repoPath, ...args) => runGit(['--literal-pathspecs', ...args], repoPath, { trim: false });
const list = async (repoPath, ...args) => (await git(repoPath, ...args)).split('\0').filter(Boolean);

/** The staged rename's source when filePath is its destination. */
async function renamedFrom(repoPath, filePath) {
  const fields = await list(repoPath, 'diff', '--cached', '--name-status', '-z', '-M');
  for (let i = 0; i < fields.length;) {
    const renamed = /^[RC]/.test(fields[i]);
    if (renamed && fields[i + 2] === filePath && fields[i].startsWith('R')) return fields[i + 1];
    i += renamed ? 3 : 2;
  }
  return null;
}

async function targets(repoPath, filePath) {
  // An empty path or "." would cover the whole repository
  if (!filePath || filePath === '.' || filePath === './') {
    throw new Error(`Invalid path: "${filePath}"`);
  }
  const source = await renamedFrom(repoPath, filePath);
  return source ? [source, filePath] : [filePath];
}

async function unstage(repoPath, filePath) {
  // Without "HEAD" this also works before the first commit
  await git(repoPath, 'reset', '-q', '--', ...await targets(repoPath, filePath));
}

async function discard(repoPath, filePath) {
  const paths = await targets(repoPath, filePath);
  const hasHead = await git(repoPath, 'rev-parse', '--verify', '-q', 'HEAD').then(() => true, () => false);
  const committed = hasHead ? await list(repoPath, 'ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', ...paths) : [];
  const known = new Set(committed);
  const added = [...new Set(await list(repoPath, 'ls-files', '-z', '--', ...paths))].filter(file => !known.has(file));

  if (added.length) await git(repoPath, 'rm', '-f', '-r', '-q', '--', ...added);

  const restorable = paths.filter((target) => {
    const prefix = target.endsWith('/') ? target : `${target}/`;
    return committed.some(file => file === target || file.startsWith(prefix));
  });
  if (restorable.length) await git(repoPath, 'checkout', '-q', 'HEAD', '--', ...restorable);

  await git(repoPath, 'clean', '-f', '-d', '-q', '--', ...paths);
}

async function discardUnstaged(repoPath, filePath) {
  await targets(repoPath, filePath);
  if ((await list(repoPath, 'ls-files', '-z', '--', filePath)).length) {
    await git(repoPath, 'checkout', '-q', '--', filePath);
  }
  await git(repoPath, 'clean', '-f', '-d', '-q', '--', filePath);
}

module.exports = { renamedFrom, unstage, discard, discardUnstaged };
