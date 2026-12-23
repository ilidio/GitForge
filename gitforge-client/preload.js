// The only bridge between the sandboxed renderer and the main process. A
// sandboxed preload cannot require local files, so the channel lists live here.
const { contextBridge, ipcRenderer } = require('electron');

const INVOKE = [
  'ai:generateCommitMessage', 'ai:generateDailyBrief', 'ai:reviewChanges',
  'dialog:openDirectory', 'dialog:saveFile', 'fs:appendFile', 'fs:writeFile',
  'git:addRemote', 'git:apply', 'git:archive', 'git:bisectBad', 'git:bisectGood', 'git:bisectReset',
  'git:bisectStart', 'git:blame', 'git:blamePorcelain', 'git:branches', 'git:checkout', 'git:clone',
  'git:commitChanges', 'git:compareFiles', 'git:createTag', 'git:deleteTag', 'git:diffDetails',
  'git:diffFile', 'git:discardPath', 'git:discardUnstaged', 'git:gc', 'git:getCommitFileDiff',
  'git:getCommitsForDate', 'git:getConfig', 'git:getCustomGraph', 'git:getRemotes', 'git:getRepoStats',
  'git:getSubmodules', 'git:getTags', 'git:globalGrep', 'git:grep', 'git:init', 'git:log',
  'git:logFile', 'git:ls-files', 'git:mv', 'git:openDifftool', 'git:reflog', 'git:removeRemote',
  'git:reset', 'git:restoreAll', 'git:revert', 'git:rm', 'git:setConfig', 'git:showBinary',
  'git:stage', 'git:stashDrop', 'git:stashPush', 'git:status', 'git:unstage', 'git:updateSubmodule',
  'git:worktreeAdd', 'git:worktreeList', 'git:worktreeRemove', 'github:fetchStatus', 'sidecar:getToken',
];
const SEND = ['menu:open-repo', 'terminal:input', 'terminal:kill', 'terminal:resize', 'terminal:spawn'];
const RECEIVE = ['menu:open-about', 'menu:open-repo', 'menu:open-settings', 'terminal:data', 'terminal:exit'];

function allow(list, channel) {
  if (!list.includes(channel)) throw new Error(`IPC channel not allowed: ${channel}`);
  return channel;
}

const bridge = {
  invoke: (channel, ...args) => ipcRenderer.invoke(allow(INVOKE, channel), ...args),
  send: (channel, ...args) => ipcRenderer.send(allow(SEND, channel), ...args),
  // Listeners never see the IPC event object, which would expose the sender
  on: (channel, listener) => {
    ipcRenderer.on(allow(RECEIVE, channel), (_, ...args) => listener(null, ...args));
  },
  removeAllListeners: (channel) => {
    ipcRenderer.removeAllListeners(allow(RECEIVE, channel));
  },
};

contextBridge.exposeInMainWorld('gitforge', bridge);
