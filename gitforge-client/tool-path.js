// Apps started from the Finder or a desktop launcher get a minimal PATH, so
// tools installed by a package manager (git-lfs, gpg, a newer git) are missed.
const EXTRA_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin'];

/** Appends the usual install directories, so whatever PATH already finds still wins. */
function withToolDirs(value, platform = process.platform) {
  if (platform === 'win32') return value;
  const dirs = (value || '/usr/bin:/bin').split(':').filter(Boolean);
  return [...dirs, ...EXTRA_DIRS.filter(dir => !dirs.includes(dir))].join(':');
}

module.exports = { withToolDirs };
