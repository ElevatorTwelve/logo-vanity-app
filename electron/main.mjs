// Desktop wrapper: starts the local server on a free port and shows it in a window.
import { app, BrowserWindow, shell } from 'electron';
import path from 'node:path';

const data = app.getPath('userData');
process.env.LOGO_VANITY_EXPORTS_DIR ||= path.join(app.getPath('documents'), 'Vertice-3D Exports');
process.env.LOGO_VANITY_PRESETS_DIR ||= path.join(data, 'user-presets');

app.whenReady().then(async () => {
  const { start } = await import('../server.js');
  const server = await start(0);
  const url = `http://127.0.0.1:${server.address().port}`;
  const win = new BrowserWindow({ width: 1440, height: 900, title: 'Vertice-3D' });
  win.webContents.setWindowOpenHandler(({ url: u }) => {
    if (!u.startsWith(url)) shell.openExternal(u);
    return { action: u.startsWith(url) ? 'allow' : 'deny' };
  });
  win.loadURL(url);
  app.on('window-all-closed', () => { server.close(); app.quit(); });
});
