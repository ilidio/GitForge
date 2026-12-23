const { app, BrowserWindow, ipcMain, dialog, Menu, shell } = require('electron');
const path = require('path');
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const { MAX_BUFFER, runGit, operand, remoteUrl, integer, parseLogCommand, countLines } = require('./git');
const { unstage, discard, discardUnstaged } = require('./discard');
const { appendToGitignore, writeConflictedFile, outsideGitDir } = require('./safe-fs');
const { createTerminalWindows } = require('./terminal-window');
const { restrictNavigation } = require('./navigation');

// The sidecar and every git call inherit this
process.env.PATH = require('./tool-path').withToolDirs(process.env.PATH);

let loadURL;

// Where `next dev` is listening (see scripts/dev.js). Never used when packaged,
// and only a localhost address is accepted.
const DEV_URL = /^http:\/\/localhost:\d+$/.test(process.env.GITFORGE_DEV_URL || '')
    ? process.env.GITFORGE_DEV_URL
    : 'http://localhost:3000';

const WRITABLE_CONFIG = /^(user\.(name|email)|github\.(token|tokenhost)|color\.ui|core\.excludesfile|gitflow\.(branch|prefix)\.[a-z]+)$/;

(async () => {
    // Only the packaged app serves files. Loading electron-serve elsewhere (tests)
    // pulls in the real Electron, which may download its binary first.
    if (!app.isPackaged) return;
    try {
        const serve = (await import('electron-serve')).default;
        loadURL = serve({ directory: 'out' });
    } catch (e) {
        console.error("Failed to load electron-serve", e);
    }
})();

app.setName('GitForge');

let sidecarProcess = null;
let mainWindow = null;

const terminals = createTerminalWindows({ BrowserWindow, ipcMain, shell, restrictNavigation });
// Archive destinations the user picked in the native save dialog.
const chosenArchives = new Set();
// A second instance would fight the first one for the sidecar port.
const hasInstanceLock = app.requestSingleInstanceLock();
if (!hasInstanceLock) app.quit();

// Shared only with the sidecar and our renderer, so other local pages can't use the API.
const sidecarToken = crypto.randomBytes(32).toString('hex');

function createMenu() {
    const isMac = process.platform === 'darwin';
    const template = [
        ...(isMac ? [{
            label: 'GitForge',
            submenu: [
                { 
                    label: 'About GitForge', 
                    click: () => mainWindow?.webContents.send('menu:open-about') 
                },
                { type: 'separator' },
                { 
                    label: 'Preferences...', 
                    accelerator: 'CmdOrCtrl+,', 
                    click: () => mainWindow?.webContents.send('menu:open-settings') 
                },
                { type: 'separator' },
                { role: 'services' },
                { type: 'separator' },
                { role: 'hide' },
                { role: 'hideOthers' },
                { role: 'unhide' },
                { type: 'separator' },
                { role: 'quit' }
            ]
        }] : []),
        {
            label: 'File',
            submenu: [
                { 
                    label: 'Open Repository...', 
                    accelerator: 'CmdOrCtrl+O',
                    click: async () => {
                        const { canceled, filePaths } = await dialog.showOpenDialog({ properties: ['openDirectory'] });
                        if (!canceled && filePaths.length > 0) {
                            mainWindow?.webContents.send('menu:open-repo', filePaths[0]);
                        }
                    }
                },
                { type: 'separator' },
                isMac ? { role: 'close' } : { role: 'quit' }
            ]
        },
        {
            label: 'Edit',
            submenu: [
                { role: 'undo' },
                { role: 'redo' },
                { type: 'separator' },
                { role: 'cut' },
                { role: 'copy' },
                { role: 'paste' },
                { role: 'delete' },
                { role: 'selectAll' }
            ]
        },
        {
            label: 'View',
            submenu: [
                { role: 'reload' },
                { role: 'forceReload' },
                { role: 'toggleDevTools' },
                { type: 'separator' },
                { role: 'resetZoom' },
                { role: 'zoomIn' },
                { role: 'zoomOut' },
                { type: 'separator' },
                { role: 'togglefullscreen' }
            ]
        },
        {
            label: 'Window',
            submenu: [
                { role: 'minimize' },
                { role: 'zoom' },
                ...(isMac ? [
                    { type: 'separator' },
                    { role: 'front' },
                    { type: 'separator' },
                    { role: 'window' }
                ] : [
                    { role: 'close' }
                ])
            ]
        },
        {
            role: 'help',
            submenu: [
                {
                    label: 'About GitForge',
                    click: () => {
                        mainWindow?.webContents.send('menu:open-about');
                    }
                },
                { type: 'separator' },
                {
                    label: 'Learn More',
                    click: async () => {
                        await shell.openExternal('https://github.com/ilidiomartins/gitforge');
                    }
                }
            ]
        }
    ];

    const menu = Menu.buildFromTemplate(template);
    Menu.setApplicationMenu(menu);
}

function stopSidecar() {
  if (!sidecarProcess) return;
  const { pid } = sidecarProcess;
  if (!app.isPackaged && pid) {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F']);
      return;
    }
    try {
      process.kill(-pid);
      return;
    } catch {
      // The group is already gone
    }
  }
  sidecarProcess.kill();
}

function startSidecar() {
  const isWindows = process.platform === 'win32';
  const dotnetCmd = isWindows ? 'dotnet.exe' : 'dotnet';
  const env = { ...process.env, GITFORGE_TOKEN: sidecarToken };
  delete env.GITFORGE_DEV_ORIGIN;
  if (!app.isPackaged) env.GITFORGE_DEV_ORIGIN = DEV_URL;

  if (!app.isPackaged) {
    console.log('Starting sidecar in dev mode...');
    const serverPath = path.resolve(__dirname, '..', 'gitforge-server');
    
    // 'dotnet run' starts the server as a child of its own, so outside Windows it
    // gets its own process group, which stopSidecar() signals as a whole.
    sidecarProcess = spawn(dotnetCmd, ['run', '--project', 'GitForge.Server.csproj'], {
      cwd: serverPath,
      env,
      stdio: 'inherit',
      shell: isWindows,
      detached: !isWindows
    });
  } else {
    const binaryName = isWindows ? 'GitForge.Server.exe' : 'GitForge.Server';
    const sidecarPath = path.join(process.resourcesPath, 'server', binaryName);
    
    console.log(`Starting production sidecar: ${sidecarPath}`);
    
    if (!fs.existsSync(sidecarPath)) {
        console.error(`Sidecar binary not found at: ${sidecarPath}`);
        return;
    }

    sidecarProcess = spawn(sidecarPath, ['--urls', 'http://localhost:5030'], { 
        env,
        stdio: 'inherit',
        cwd: path.dirname(sidecarPath)
    });
  }

  sidecarProcess.on('error', (err) => {
    console.error('Failed to start sidecar process:', err);
  });

  sidecarProcess.on('exit', (code, signal) => {
    console.log(`Sidecar process exited with code ${code} and signal ${signal}`);
    sidecarProcess = null;
  });
}

async function createWindow() {
  const isMac = process.platform === 'darwin';
  
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    icon: path.join(__dirname, 'public', 'logo.png'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
    },
    // Only use hiddenInset on macOS for the modern integrated look
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    frame: true,
  });

  const window = mainWindow;
  const contents = window.webContents;
  restrictNavigation(contents, app.isPackaged ? 'app://-' : DEV_URL, shell);
  window.on('closed', () => {
    if (mainWindow !== window) return;
    mainWindow = null;
    terminals.closeAll();
  });

  if (process.platform === 'darwin') {
      try {
        app.dock.setIcon(path.join(__dirname, 'public', 'logo.png'));
      } catch { console.error("Failed to set dock icon"); }
  }

  if (app.isPackaged) {
      await loadURL(mainWindow);
  } else {
      await mainWindow.loadURL(DEV_URL);
      mainWindow.webContents.openDevTools();
  }
}

app.whenReady().then(() => {
  if (!hasInstanceLock) return;
  createMenu();
  ipcMain.handle('dialog:openDirectory', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      properties: ['openDirectory']
    });
    return { canceled, filePaths: filePaths || [] };
  });

  ipcMain.handle('sidecar:getToken', () => sidecarToken);

  ipcMain.on('menu:open-repo', (event, repoPath) => {
    if (typeof repoPath === 'string') event.sender.send('menu:open-repo', repoPath);
  });

  // --- Git IPC Handlers ---

  ipcMain.handle('git:commitChanges', async (_, { repoPath, sha }) => {
      // Get file list and statuses for a commit
      // --name-status gives A/M/D etc.
      // --pretty=format: ensures we don't get the commit message again
      const output = await runGit(['show', '--name-status', '--pretty=format:', operand(sha, 'commit'), '--'], repoPath);
      if (!output) return [];
      
      return output.split('\n').filter(Boolean).map(line => {
          const parts = line.split('\t');
          if (parts.length < 2) return null;
          // Renames list the old path first
          let path = parts[parts.length - 1];
          // Unquote if git quoted the path
          if (path.startsWith('"') && path.endsWith('"')) {
              path = path.substring(1, path.length - 1).replace(/\\"/g, '"');
          }
          return { path, status: parts[0] };
      }).filter(Boolean);
  });

  ipcMain.handle('git:getCommitFileDiff', async (_, { repoPath, sha, filePath }) => {
      operand(sha, 'commit');
      // Get the patch - do NOT trim
      const patch = await runGit(['show', sha, '--', filePath], repoPath, { trim: false });
      
      // Get original content (from parent) - do NOT trim
      let original = '';
      try {
          original = await runGit(['show', `${sha}^:${filePath}`], repoPath, { trim: false });
      } catch {
          // Might be a new file
      }
      
      // Get modified content (from this commit) - do NOT trim
      let modified = '';
      try {
          modified = await runGit(['show', `${sha}:${filePath}`], repoPath, { trim: false });
      } catch {
          // Might be a deleted file
      }
      
      return { patch, originalContent: original, modifiedContent: modified };
  });

  ipcMain.handle('git:log', async (_, { repoPath, count = 50 }) => {
      // Added %G? for GPG signature status: G=Good, B=Bad, U=Unknown, X=Expired, Y=ExpiredKey, R=RevokedKey, E=CantCheck, N=None
      return runGit(['log', '-n', integer(count), '--pretty=format:%H%x1f%an%x1f%ad%x1f%s%x1f%G?', '--date=iso'], repoPath);
  });

  ipcMain.handle('git:getCommitsForDate', async (_, { repoPath, since, until }) => {
      // git log --since="since" --until="until" --pretty=format:"%H%x1f%an%x1f%ad%x1f%s" --date=iso
      const output = await runGit(['log', `--since=${since}`, `--until=${until}`, '--pretty=format:%H%x1f%an%x1f%ad%x1f%s', '--date=iso'], repoPath);
      if (!output) return [];
      
      const commits = output.split('\n').filter(Boolean).map((line) => {
          const [id, author, timestamp, message] = line.split('\x1f');
          return { id, author, timestamp, message };
      });

      // For each commit, get a short diff summary
      for (const commit of commits) {
          try {
              commit.diff = await runGit(['show', '--stat', commit.id], repoPath, { trim: false });
          } catch {
              commit.diff = "";
          }
      }

      return commits;
  });

  ipcMain.handle('git:stashPush', async (_, { repoPath, message, files }) => {
      // git stash push -m "message" -- file1 file2
      const args = ['stash', 'push'];
      if (message) args.push('-m', message);
      if (files && files.length > 0) args.push('--', ...files);
      return runGit(args, repoPath);
  });

  ipcMain.handle('ai:generateCommitMessage', async (_, { diff, apiKey, endpoint, model, context }) => {
      if (!diff) throw new Error("No diff provided");
      if (!apiKey) throw new Error("API Key is required");
      
      const apiEndpoint = endpoint || 'https://api.openai.com/v1/chat/completions';
      const apiModel = model || 'gpt-3.5-turbo';

      let systemPrompt = "You are a helpful assistant that writes semantic commit messages.";
      if (context) {
          systemPrompt += `\nAdditional requirements:\n${context}`;
      }

      const prompt = `Generate a concise commit message (Conventional Commits style) for the following git diff. 
      Provide ONLY the commit message, no explanations.
      
      Diff:
      ${diff.substring(0, 3000)}`; // Truncate to avoid huge context

      try {
          // Special handling for Gemini API
          if (apiEndpoint.includes('generativelanguage.googleapis.com')) {
              const geminiUrl = `${apiEndpoint}?key=${apiKey}`;
              const geminiPrompt = `${systemPrompt}\n\n${prompt}`;
              
              const response = await fetch(geminiUrl, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                      contents: [{
                          parts: [{ text: geminiPrompt }]
                      }]
                  })
              });

              if (!response.ok) {
                  const err = await response.text();
                  throw new Error(`Gemini API Error: ${err}`);
              }

              const data = await response.json();
              return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
          } 
          
          // Standard OpenAI-compatible API
          const response = await fetch(apiEndpoint, {
              method: 'POST',
              headers: {
                  'Content-Type': 'application/json',
                  'Authorization': `Bearer ${apiKey}`
              },
              body: JSON.stringify({
                  model: apiModel,
                  messages: [
                      { role: "system", content: systemPrompt },
                      { role: "user", content: prompt }
                  ],
                  temperature: 0.7
              })
          });

          if (!response.ok) {
              const err = await response.text();
              throw new Error(`AI API Error: ${err}`);
          }

          const data = await response.json();
          return data.choices[0]?.message?.content?.trim();
      } catch (error) {
          console.error("AI Generation Failed:", error);
          throw error;
      }
  });

  ipcMain.handle('ai:generateDailyBrief', async (_, { commits, apiKey, endpoint, model, language = 'English' }) => {
      if (!commits || commits.length === 0) throw new Error("No commits provided");
      if (!apiKey) throw new Error("API Key is required");
      
      const apiEndpoint = endpoint || 'https://api.openai.com/v1/chat/completions';
      const apiModel = model || 'gpt-3.5-turbo';

      const systemPrompt = `You are a helpful assistant that summarizes daily progress in a software project. 
      Output the summary in ${language}.
      The summary should be concise and professional, suitable for a daily stand-up meeting.
      Highlight key features, bug fixes, and refactorings.`;

      let commitsContext = "Commits from today:\n\n";
      commits.forEach(c => {
          commitsContext += `- ${c.message} (SHA: ${c.id})\n`;
          if (c.diff) {
              commitsContext += `  Diff summary: ${c.diff.substring(0, 500)}\n`;
          }
          commitsContext += "\n";
      });

      const prompt = `Please summarize the following work progress:\n\n${commitsContext}`;

      try {
          if (apiEndpoint.includes('generativelanguage.googleapis.com')) {
              const geminiUrl = `${apiEndpoint}?key=${apiKey}`;
              const geminiPrompt = `${systemPrompt}\n\n${prompt}`;
              
              const response = await fetch(geminiUrl, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                      contents: [{
                          parts: [{ text: geminiPrompt }]
                      }]
                  })
              });

              if (!response.ok) {
                  const err = await response.text();
                  throw new Error(`Gemini API Error: ${err}`);
              }

              const data = await response.json();
              return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
          } 
          
          const response = await fetch(apiEndpoint, {
              method: 'POST',
              headers: {
                  'Content-Type': 'application/json',
                  'Authorization': `Bearer ${apiKey}`
              },
              body: JSON.stringify({
                  model: apiModel,
                  messages: [
                      { role: "system", content: systemPrompt },
                      { role: "user", content: prompt }
                  ],
                  temperature: 0.7
              })
          });

          if (!response.ok) {
              const err = await response.text();
              throw new Error(`AI API Error: ${err}`);
          }

          const data = await response.json();
          return data.choices[0]?.message?.content?.trim();
      } catch (error) {
          console.error("AI Generation Failed:", error);
          throw error;
      }
  });

  ipcMain.handle('ai:reviewChanges', async (_, { diff, apiKey, endpoint, model, context }) => {
    if (!diff) throw new Error("No diff provided");
    if (!apiKey) throw new Error("API Key is required");
    
    const apiEndpoint = endpoint || 'https://api.openai.com/v1/chat/completions';
    const apiModel = model || 'gpt-3.5-turbo';

    const systemPrompt = `You are an expert senior software engineer and security researcher. 
    Review the following git diff for bugs, security vulnerabilities, and code style improvements. 
    Provide your feedback as a concise bulleted list in Markdown. 
    Focus on high-impact issues and be specific.
    ${context ? `\nAdditional requirements:\n${context}` : ''}`;

    const prompt = `Please review these staged changes:\n\n${diff.substring(0, 5000)}`;

    try {
        if (apiEndpoint.includes('generativelanguage.googleapis.com')) {
            const geminiUrl = `${apiEndpoint}?key=${apiKey}`;
            const geminiPrompt = `${systemPrompt}\n\n${prompt}`;
            
            const response = await fetch(geminiUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{
                        parts: [{ text: geminiPrompt }]
                    }]
                })
            });

            if (!response.ok) {
                const err = await response.text();
                throw new Error(`Gemini API Error: ${err}`);
            }

            const data = await response.json();
            return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        } 
        
        const response = await fetch(apiEndpoint, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify({
                model: apiModel,
                messages: [
                    { role: "system", content: systemPrompt },
                    { role: "user", content: prompt }
                ],
                temperature: 0.7
            })
        });

        if (!response.ok) {
            const err = await response.text();
            throw new Error(`AI API Error: ${err}`);
        }

        const data = await response.json();
        return data.choices[0]?.message?.content?.trim();
    } catch (error) {
        console.error("AI Review Failed:", error);
        throw error;
    }
});

  ipcMain.handle('git:showBinary', async (_, { repoPath, ref, filePath }) => {
      // Returns base64 string
      if (String(ref).startsWith('-')) return null;
      return new Promise((resolve) => {
          // git show ref:path
          const child = spawn('git', ['show', `${ref}:${filePath}`], { cwd: repoPath });
          const chunks = [];
          child.stdout.on('data', c => chunks.push(c));
          child.on('close', (code) => {
              if (code === 0) {
                  const buffer = Buffer.concat(chunks);
                  resolve(buffer.toString('base64'));
              } else {
                  resolve(null);
              }
          });
      });
  });

  ipcMain.handle('git:diffDetails', async (_, { repoPath, filePath, staged }) => {
      const diffArgs = staged ? ['diff', '--staged', '--', filePath] : ['diff', '--', filePath];
      
      // We use a custom execFile here because git diff returns 1 if differences are found
      const patch = await new Promise((resolve) => {
          execFile('git', diffArgs, { cwd: repoPath, maxBuffer: MAX_BUFFER }, (err, stdout, stderr) => {
              // exit code 1 is fine for diff
              resolve(stdout || stderr || '');
          });
      });
      
      let original = '';
      let modified = '';

      if (staged) {
          // Staged: HEAD vs Index
          try {
              original = await runGit(['show', `HEAD:${filePath}`], repoPath, { trim: false });
          } catch {}
          try {
              // Quote the entire refspec for index lookup
              modified = await runGit(['show', `:${filePath}`], repoPath, { trim: false });
          } catch {}
      } else {
          // Unstaged: Index vs Workdir
          try {
              original = await runGit(['show', `:${filePath}`], repoPath, { trim: false });
          } catch {
              // If not in index (untracked), original is empty
          }
          try {
              const normalizedPath = path.normalize(path.join(repoPath, filePath));
              if (fs.existsSync(normalizedPath)) {
                  modified = fs.readFileSync(normalizedPath, 'utf8');
              }
          } catch {}
      }

      return { patch, original, modified };
  });

  ipcMain.handle('git:compareFiles', async (_, { repoPath, pathA, refA, pathB, refB }) => {
      // refA/refB can be "HEAD", a SHA, or null/empty for working directory
      let contentA = '';
      let contentB = '';

      try {
          if (refA) {
              contentA = await runGit(['show', `${operand(refA, 'ref')}:${pathA}`], repoPath, { trim: false });
          } else {
              const fullPathA = path.normalize(path.join(repoPath, pathA));
              if (fs.existsSync(fullPathA)) {
                  contentA = fs.readFileSync(fullPathA, 'utf8');
              }
          }
      } catch {
          console.error("Failed to read file A");
      }

      try {
          if (refB) {
              contentB = await runGit(['show', `${operand(refB, 'ref')}:${pathB}`], repoPath, { trim: false });
          } else {
              const fullPathB = path.normalize(path.join(repoPath, pathB));
              if (fs.existsSync(fullPathB)) {
                  contentB = fs.readFileSync(fullPathB, 'utf8');
              }
          }
      } catch {
          console.error("Failed to read file B");
      }

      // Generate patch using git diff --no-index
      // We need to write to temp files
      const tmpDir = app.getPath('temp');
      const fileATmp = path.join(tmpDir, `gitforge_a_${Date.now()}.txt`);
      const fileBTmp = path.join(tmpDir, `gitforge_b_${Date.now()}.txt`);

      fs.writeFileSync(fileATmp, contentA);
      fs.writeFileSync(fileBTmp, contentB);

      return new Promise((resolve) => {
          execFile('git', ['diff', '--no-index', '--color=never', '--', fileATmp, fileBTmp], { cwd: repoPath, maxBuffer: MAX_BUFFER }, (err, stdout, stderr) => {
              try {
                fs.unlinkSync(fileATmp);
                fs.unlinkSync(fileBTmp);
              } catch {}
              resolve({
                  patch: stdout || stderr || '',
                  original: contentA,
                  modified: contentB
              });
          });
      });
  });

  ipcMain.handle('git:apply', async (_, { repoPath, patch, reverse = false, cached = false }) => {
      // git apply [--reverse] [--cached] -
      const args = ['apply', '--ignore-space-change', '--ignore-whitespace'];
      if (reverse) args.push('--reverse');
      if (cached) args.push('--cached');
      args.push('-'); // Read from stdin

      return new Promise((resolve, reject) => {
          const child = spawn('git', args, { cwd: repoPath });
          
          let stderr = '';
          child.stderr.on('data', d => stderr += d.toString());
          
          child.on('close', (code) => {
              if (code === 0) resolve();
              else reject(new Error(`git apply failed: ${stderr}`));
          });
          
          child.stdin.write(patch);
          child.stdin.end();
      });
  });

  ipcMain.handle('git:ls-files', async (_, repoPath) => {
      // List all tracked files + untracked files
      return runGit(['ls-files', '-co', '--exclude-standard'], repoPath);
  });

  // Opens the terminal window; input and output never pass through this renderer
  ipcMain.handle('terminal:open', (_, repoPath) => terminals.open(repoPath));

  ipcMain.handle('github:fetchStatus', async (_, { owner, repo, sha, token }) => {
      // https://api.github.com/repos/OWNER/REPO/commits/REF/status
      if (!token) return null;
      try {
          const response = await fetch(`https://api.github.com/repos/${owner}/${repo}/commits/${sha}/status`, {
              headers: {
                  'Authorization': `token ${token}`,
                  'Accept': 'application/vnd.github.v3+json',
                  'User-Agent': 'GitForge'
              }
          });
          if (!response.ok) return null;
          const data = await response.json();
          // data.state can be 'pending', 'success', 'error', 'failure'
          return data.state;
      } catch {
          return null;
      }
  });

  ipcMain.handle('git:getTags', async (_, repoPath) => {
      return runGit(['tag', '--sort=-creatordate', '--format=%(refname:short)|%(subject)'], repoPath);
  });

  ipcMain.handle('git:createTag', async (_, { repoPath, name, message, sha }) => {
      const args = ['tag', '-a', '-m', message || name, operand(name, 'tag name')];
      if (sha) args.push(operand(sha, 'commit'));
      return runGit(args, repoPath);
  });

  ipcMain.handle('git:deleteTag', async (_, { repoPath, name }) => {
      return runGit(['tag', '-d', operand(name, 'tag name')], repoPath);
  });

  ipcMain.handle('git:blame', async (_, { repoPath, filePath }) => {
      return runGit(['blame', '--', filePath], repoPath);
  });

  ipcMain.handle('git:blamePorcelain', async (_, { repoPath, filePath }) => {
      return runGit(['blame', '--line-porcelain', '--', filePath], repoPath);
  });

  ipcMain.handle('git:getConfig', async (_, repoPath) => {
      return runGit(['config', '--list'], repoPath);
  });

  ipcMain.handle('git:setConfig', async (_, { repoPath, key, value }) => {
      // Many git config keys run commands, so only the ones the UI edits are writable.
      if (!WRITABLE_CONFIG.test(key)) throw new Error(`Config key not allowed: "${key}"`);
      return runGit(['config', '--', operand(key, 'config key'), value], repoPath);
  });

  ipcMain.handle('git:getRemotes', async (_, repoPath) => {
      return runGit(['remote', '-v'], repoPath);
  });

  ipcMain.handle('git:addRemote', async (_, { repoPath, name, url }) => {
      return runGit(['remote', 'add', operand(name, 'remote name'), remoteUrl(url)], repoPath);
  });

  ipcMain.handle('git:removeRemote', async (_, { repoPath, name }) => {
      return runGit(['remote', 'remove', operand(name, 'remote name')], repoPath);
  });

  ipcMain.handle('git:logFile', async (_, { repoPath, filePath, limit = 50 }) => {
      return runGit(['log', '-n', integer(limit), '--pretty=format:%H|%an|%ad|%s', '--date=iso', '--', filePath], repoPath);
  });

  ipcMain.handle('git:reflog', async (_, { repoPath, limit = 20 }) => {
      return runGit(['reflog', '-n', integer(limit), '--pretty=format:%H|%gd|%gs'], repoPath);
  });

  ipcMain.handle('git:reset', async (_, { repoPath, target, mode = 'mixed' }) => {
      if (!['soft', 'mixed', 'hard', 'keep'].includes(mode)) throw new Error(`Invalid reset mode: "${mode}"`);
      return runGit(['reset', `--${mode}`, operand(target, 'target'), '--'], repoPath);
  });

  ipcMain.handle('git:checkout', async (_, { repoPath, target }) => {
      return runGit(['checkout', operand(target, 'target'), '--'], repoPath);
  });

  ipcMain.handle('git:openDifftool', async (_, { repoPath, filePath }) => {
      return runGit(['difftool', '-y', '--', filePath], repoPath);
  });

  ipcMain.handle('git:getCustomGraph', async (_, { repoPath, command }) => {
      return runGit(parseLogCommand(command), repoPath);
  });

  ipcMain.handle('git:globalGrep', async (_, { repoPaths, pattern }) => {
      const results = [];
      for (const repoPath of repoPaths) {
          try {
              const output = await runGit(['log', `-G${pattern}`, '--pretty=format:%H%x1f%an%x1f%ad%x1f%s', '--date=iso'], repoPath);
              if (output) {
                  const parsed = output.split('\n').map(line => {
                      const [id, author, date, message] = line.split('\x1f');
                      return { id, author, date, message, repoPath };
                  });
                  results.push(...parsed);
              }
          } catch (e) {
              console.error(`Grep failed for ${repoPath}`, e);
          }
      }
      return results;
  });

  ipcMain.handle('git:getSubmodules', async (_, repoPath) => {
      return runGit(['submodule', 'status'], repoPath);
  });

  ipcMain.handle('git:updateSubmodule', async (_, { repoPath, name }) => {
      return runGit(['submodule', 'update', '--init', '--recursive', '--', name], repoPath);
  });

  ipcMain.handle('git:getRepoStats', async (_, repoPath) => {
      const authors = await runGit(['shortlog', '-sn', '--all'], repoPath);
      const activity = await runGit(['log', '--date=short', '--pretty=format:%ad'], repoPath);
      const hotFiles = await countLines(await runGit(['log', '--name-only', '--pretty=format:'], repoPath));
      
      return { authors, activity, hotFiles };
  });

  ipcMain.handle('git:grep', async (_, { repoPath, pattern }) => {
      // Find commits where content matching pattern was changed
      return runGit(['log', `-G${pattern}`, '--pretty=format:%H|%an|%ad|%s', '--date=iso'], repoPath);
  });

  ipcMain.handle('git:restoreAll', async (_, repoPath) => {
      // Discard ALL changes (staged, unstaged) and clean untracked files
      // git reset --hard HEAD ensures working tree and index match HEAD
      await runGit(['reset', '--hard', 'HEAD'], repoPath);
      return runGit(['clean', '-fd'], repoPath);
  });

  ipcMain.handle('git:clone', async (_, { url, destination }) => {
      // git clone <url> <destination>
      // We run this in the parent directory of destination, or just use the full command.
      // runGit expects a valid cwd, so run it in the parent directory.
      
      outsideGitDir(destination);
      const parentDir = path.dirname(destination);
      const dirName = path.basename(destination);
      
      // Ensure parent directory exists
      if (!fs.existsSync(parentDir)) {
          throw new Error(`Parent directory ${parentDir} does not exist`);
      }
      
      return runGit(['clone', '--', remoteUrl(url), dirName], parentDir);
  });

  ipcMain.handle('git:init', async (_, repoPath) => {
      outsideGitDir(repoPath);
      const normalizedPath = path.normalize(repoPath);
      // Ensure directory exists
      if (!fs.existsSync(normalizedPath)) {
          fs.mkdirSync(normalizedPath, { recursive: true });
      }
      return runGit(['init'], normalizedPath);
  });

  ipcMain.handle('git:stage', async (_, { repoPath, filePath }) => {
      return runGit(['--literal-pathspecs', 'add', '--', filePath], repoPath);
  });

  ipcMain.handle('git:unstage', async (_, { repoPath, filePath }) => {
      return unstage(repoPath, filePath);
  });

  ipcMain.handle('git:discardPath', async (_, { repoPath, filePath }) => {
      // Back to HEAD: staged, unstaged and untracked
      return discard(repoPath, filePath);
  });

  ipcMain.handle('git:discardUnstaged', async (_, { repoPath, filePath }) => {
      // Revert workdir to Index (keeps staged changes)
      return discardUnstaged(repoPath, filePath);
  });

  ipcMain.handle('git:status', async (_, repoPath) => {
      // Porcelain v1 for easy parsing
      // XY PATH
      return runGit(['status', '--porcelain=v1', '-z'], repoPath, { trim: false });
  });

  ipcMain.handle('git:branches', async (_, repoPath) => {
      // SHA|RefName|HEAD(*)
      return runGit(['for-each-ref', '--sort=-committerdate', '--format=%(objectname)|%(refname)|%(HEAD)', 'refs/heads', 'refs/remotes'], repoPath);
  });

  ipcMain.handle('git:diffFile', async (_, { repoPath, filePath, staged }) => {
      const flags = staged ? ['--staged'] : [];
      return runGit(['diff', ...flags, '--', filePath], repoPath);
  });

  ipcMain.handle('git:stashDrop', async (_, { repoPath, index }) => {
      return runGit(['stash', 'drop', `stash@{${integer(index)}}`], repoPath);
  });

  ipcMain.handle('git:rm', async (_, { repoPath, filePath }) => {
      return runGit(['rm', '-f', '--', filePath], repoPath);
  });
  
  // Bisect
  ipcMain.handle('git:bisectStart', async (_, { repoPath, bad, good }) => {
      // bad is usually HEAD, good is older
      // git bisect start <bad> <good>
      return runGit(['bisect', 'start', operand(bad, 'bad commit'), operand(good, 'good commit'), '--'], repoPath);
  });

  ipcMain.handle('git:bisectReset', async (_, repoPath) => {
      return runGit(['bisect', 'reset'], repoPath);
  });

  ipcMain.handle('git:bisectGood', async (_, repoPath) => {
      return runGit(['bisect', 'good'], repoPath);
  });

  ipcMain.handle('git:bisectBad', async (_, repoPath) => {
      return runGit(['bisect', 'bad'], repoPath);
  });
  
  ipcMain.handle('git:revert', async (_, { repoPath, sha }) => {
      // --no-edit to avoid launching editor
      return runGit(['revert', '--no-edit', operand(sha, 'commit')], repoPath);
  });

  // Archive
  ipcMain.handle('git:archive', async (_, { repoPath, ref, outputPath }) => {
      if (!chosenArchives.has(outputPath)) throw new Error('Choose the archive destination in the save dialog');
      outsideGitDir(outputPath);
      return runGit(['archive', '--format=zip', `--output=${outputPath}`, operand(ref, 'ref')], repoPath);
  });

  // Worktree
  ipcMain.handle('git:worktreeList', async (_, repoPath) => {
      return runGit(['worktree', 'list'], repoPath);
  });

  ipcMain.handle('git:worktreeAdd', async (_, { repoPath, path: wtPath, branch }) => {
      outsideGitDir(path.resolve(repoPath, wtPath));
      return runGit(['worktree', 'add', '--', wtPath, operand(branch, 'branch')], repoPath);
  });

  ipcMain.handle('git:worktreeRemove', async (_, { repoPath, path: wtPath }) => {
      return runGit(['worktree', 'remove', '--', wtPath], repoPath);
  });

  // GC
  ipcMain.handle('git:gc', async (_, repoPath) => {
      return runGit(['gc'], repoPath);
  });

  // MV
  ipcMain.handle('git:mv', async (_, { repoPath, oldPath, newPath }) => {
      return runGit(['mv', '--', oldPath, newPath], repoPath);
  });

  ipcMain.handle('dialog:saveFile', async (_, { defaultPath }) => {
      const { canceled, filePath } = await dialog.showSaveDialog({
          defaultPath,
          filters: [{ name: 'Zip Files', extensions: ['zip'] }]
      });
      if (!canceled && filePath) chosenArchives.add(filePath);
      return { canceled, filePath };
  });

  // --- File System IPC Handlers ---

  // Only the two writes the UI needs: ignoring a path and saving a conflict resolution.
  ipcMain.handle('fs:appendFile', async (_, { path: filePath, content }) => {
      return appendToGitignore(filePath, content);
  });

  ipcMain.handle('fs:writeFile', async (_, { path: filePath, content }) => {
      return writeConflictedFile(filePath, content);
  });

  startSidecar();
  createWindow();
});


// On macOS the app stays alive without windows, so the sidecar must too.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  terminals.killAll();
  stopSidecar();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    if (!sidecarProcess) startSidecar();
    createWindow();
  }
});

app.on('second-instance', () => {
  if (!mainWindow) {
    if (app.isReady()) createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});
