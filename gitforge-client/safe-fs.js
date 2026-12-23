// The renderer may only write what the UI actually needs, never inside .git.
const fs = require('fs');
const path = require('path');
const { runGit } = require('./git');

const insideGitDir = file => file.split(/[\\/]/).some(part => part.toLowerCase() === '.git');

/** Real location of a file that may not exist yet. */
function realTarget(filePath) {
  if (!path.isAbsolute(filePath) || insideGitDir(path.normalize(filePath))) {
    throw new Error(`Refusing to write to "${filePath}"`);
  }
  const directory = fs.realpathSync(path.dirname(filePath));
  const target = path.join(directory, path.basename(filePath));
  if (insideGitDir(target) || fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`Refusing to write to "${filePath}"`);
  }
  return target;
}

async function appendToGitignore(filePath, content) {
  const target = realTarget(filePath);
  if (path.basename(target) !== '.gitignore') {
    throw new Error('Only .gitignore can be appended to');
  }
  await runGit(['rev-parse', '--show-toplevel'], path.dirname(target)); // throws outside a repository
  await fs.promises.appendFile(target, content);
}

async function writeConflictedFile(filePath, content) {
  const target = realTarget(filePath);
  const unmerged = await runGit(
    ['--literal-pathspecs', 'ls-files', '-u', '--', path.basename(target)],
    path.dirname(target),
  );
  if (!unmerged) {
    throw new Error(`Not a file with merge conflicts: "${filePath}"`);
  }
  await fs.promises.writeFile(target, content);
}

module.exports = { appendToGitignore, writeConflictedFile };
