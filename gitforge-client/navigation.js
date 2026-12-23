// The window only ever shows our own UI; web links go to the system browser.
const isWebUrl = url => /^https?:\/\//i.test(url);

function restrictNavigation(contents, appOrigin, shell) {
  const isOwn = url => url === appOrigin || url.startsWith(`${appOrigin}/`);
  const openExternal = (url) => {
    if (isWebUrl(url)) shell.openExternal(url);
  };

  contents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (isOwn(url)) return;
    event.preventDefault();
    openExternal(url);
  });
}

module.exports = { restrictNavigation };
