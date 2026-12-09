// index.js -- Myoni's main process.
//
// One frameless window, laid out like Atlantic: the shown tab's page fills
// it down to the bar, a full-width strip along the bottom (ui/bar.html, its
// own sandboxed view). The bar view grows to the whole window for the
// address editor, the menu and the tab grid. Settings come from MYONI_*
// variables (util.js), which tools/myoni.sh sets.
//
// (M0 had an iOS-style bar floating over the page; content ending under it,
// app-like pages and the folding cost more than they gave, so it went.)
'use strict';

const { app, BaseWindow, WebContentsView, Menu, ipcMain, session, clipboard, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const { log, cfg, fixup, displayHost, mobileUA } = require('./util');
const { TabManager } = require('./tabs');
const { Kbd } = require('./kbd');

const BAR_CSS = 52;  // the bar's height in CSS px; ui/bar.css keeps the same
const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write']);

app.setName('myoni');
app.enableSandbox();  // every renderer, whatever its webPreferences say
app.userAgentFallback = mobileUA(process.versions.chrome);
// Chromium's popup and dialog toolkits would be GTK here, which is a stand-in.
Menu.setApplicationMenu(null);

let win = null;
let bar = null;      // the bar's WebContentsView
let tabs = null;
const kbd = new Kbd();
const L = {
  full: false,       // the bar covers the window (editor, menu, tab grid)
  fullscreen: false, // a page is in HTML fullscreen (video)
};

// ------------------------------------------------------------------ layout

function layout() {
  if (!win || !tabs || !tabs.active)
    return;
  const { width: W, height: H } = win.getContentBounds();
  // Window and screen size, whenever the window size changes: the window
  // ought to cover the whole screen, notch area included.
  const sizeNow = `${W}x${H}`;
  if (sizeNow !== L.sizeLogged) {
    L.sizeLogged = sizeNow;
    const d = screen.getPrimaryDisplay();
    log(`window ${sizeNow} at ${JSON.stringify(win.getBounds())}; screen ${d.bounds.width}x${d.bounds.height} ` +
        `work area ${JSON.stringify(d.workArea)} scale ${d.scaleFactor}`);
  }
  const barH = Math.min(H, Math.round(BAR_CSS * cfg.zoom));
  const pageH = L.fullscreen ? H : Math.max(1, H - barH);
  tabs.active.view.setBounds({ x: 0, y: 0, width: W, height: pageH });
  if (L.fullscreen) {
    bar.setVisible(false);
    return;
  }
  bar.setVisible(true);
  if (L.full)
    bar.setBounds({ x: 0, y: 0, width: W, height: H });
  else
    bar.setBounds({ x: 0, y: H - barH, width: W, height: barH });
}

function pageCfg() {
  return { stats: cfg.stats };
}

// ------------------------------------------------------------------ bar state

let statePending = false;
function pushState() {
  if (statePending)
    return;
  statePending = true;
  setImmediate(() => {
    statePending = false;
    if (!bar || bar.webContents.isDestroyed() || !tabs.active)
      return;
    const t = tabs.active;
    const wc = t.wc;
    const h = wc.isDestroyed() ? null : wc.navigationHistory;
    bar.webContents.send('ui:state', {
      tabs: tabs.tabs.filter((x) => !x.priv).length,
      privTabs: tabs.tabs.filter((x) => x.priv).length,
      active: {
        id: t.id,
        url: t.pending || t.url,
        host: displayHost(t.pending || t.url),
        title: t.title,
        secure: /^https:/i.test(t.url),
        loading: t.loading,
        crashed: t.crashed,
        canBack: !!(h && h.canGoBack()),
        canFwd: !!(h && h.canGoForward()),
        priv: t.priv,
        desktop: t.desktop,
        theme: t.theme,
      },
      fullscreen: L.fullscreen,
    });
  });
}

function toast(text) {
  if (bar && !bar.webContents.isDestroyed())
    bar.webContents.send('ui:toast', text);
}

// ------------------------------------------------------------------ sessions

function setupSession(s) {
  s.setPermissionRequestHandler((wc, perm, cb, d) => {
    const ok = ALLOWED_PERMISSIONS.has(perm);
    if (!ok)
      log(`permission refused: ${perm} for ${displayHost(d && d.requestingUrl) || '?'}`);
    cb(ok);
  });
  s.setPermissionCheckHandler((wc, perm) => ALLOWED_PERMISSIONS.has(perm));
  s.setDevicePermissionHandler(() => false);
  s.on('select-hid-device', (e, d, cb) => { e.preventDefault(); cb(''); });
  s.on('select-serial-port', (e, ports, wc, cb) => { e.preventDefault(); cb(''); });
  s.on('select-usb-device', (e, d, cb) => { e.preventDefault(); cb(); });
  // Downloads go to ~/Downloads without asking (no file dialog yet; the
  // Transfers entry comes in M1).
  s.on('will-download', (e, item) => {
    const dir = app.getPath('downloads');
    const name = path.basename(item.getFilename() || 'download').replace(/^\.+/, '_') || 'download';
    let p = path.join(dir, name);
    const ext = path.extname(name);
    for (let i = 1; fs.existsSync(p) && i < 1000; i++)
      p = path.join(dir, `${path.basename(name, ext)} (${i})${ext}`);
    item.setSavePath(p);
    log(`download started: ${Math.round(item.getTotalBytes() / 1024)} kB`);
    toast(`Downloading ${path.basename(p)}`);
    item.once('done', (ev, state) => {
      log(`download ${state}`);
      toast(state === 'completed' ? `Saved ${path.basename(p)}` : `Download ${state}`);
    });
  });
  // Pages see a phone in the client hints too, not only in the user agent.
  s.webRequest.onBeforeSendHeaders((d, cb) => {
    const h = d.requestHeaders;
    const t = d.webContents && tabs ? tabs.byWebContents(d.webContents) : null;
    if (!(t && t.desktop)) {
      if ('sec-ch-ua-mobile' in h || 'Sec-CH-UA-Mobile' in h) {
        delete h['sec-ch-ua-mobile'];
        h['Sec-CH-UA-Mobile'] = '?1';
      }
      if ('sec-ch-ua-platform' in h || 'Sec-CH-UA-Platform' in h) {
        delete h['sec-ch-ua-platform'];
        h['Sec-CH-UA-Platform'] = '"Android"';
      }
    }
    cb({ requestHeaders: h });
  });
}

// ------------------------------------------------------------------ IPC

function fromBar(e) {
  return bar && e.sender === bar.webContents;
}

function activePage(e) {
  return tabs && tabs.active && e.sender === tabs.active.wc ? tabs.active : null;
}

function setupIpc() {
  // ---- from web pages (preload/page.js)
  ipcMain.handle('page:cfg', () => pageCfg());
  ipcMain.on('page:kbd', (e, d) => {
    const t = activePage(e);
    if (!t || !d || typeof d !== 'object')
      return;
    if (Array.isArray(d.vp)) {
      if (e.senderFrame === e.sender.mainFrame) {
        log(`page viewport now ${d.vp[0] | 0}x${d.vp[1] | 0} CSS px${kbd.shown ? ' (keyboard up)' : ''}`);
        // The page zoom is per site in Chromium: a page that comes up at
        // the wrong zoom (as wide as the screen in pixels) gets it again.
        const W = win.getContentBounds().width;
        if ((d.vp[0] | 0) > W / t.zoom() * 1.3) {
          log(`zoom lost on tab ${t.id}, setting it again`);
          t.ensureZoom();
        }
      }
      return;
    }
    const frame = e.senderFrame;
    kbd.focus({
      wc: t.wc,
      apply: (...a) => { try { frame.send('kbd:apply', ...a); } catch (err) { /* frame gone */ } },
      closed: () => { try { frame.send('kbd:closed'); } catch (err) { /* frame gone */ } },
    }, d, 'the page');
  });
  ipcMain.on('page:raf', (e, line) => {
    if (cfg.stats && activePage(e) && typeof line === 'string' && line.startsWith('[raf] '))
      process.stderr.write(line.slice(0, 200) + '\n');
  });
  // ---- from the bar (preload/bar.js)
  ipcMain.on('bar:nav', (e, d) => {
    const t = tabs.active;
    if (!fromBar(e) || !t || !d)
      return;
    const h = t.wc.navigationHistory;
    switch (d.a) {
      case 'back': if (h.canGoBack()) h.goBack(); break;
      case 'forward': if (h.canGoForward()) h.goForward(); break;
      case 'reload': t.crashed ? t.load(t.url) : t.wc.reload(); break;
      case 'stop': t.wc.stop(); break;
      case 'go': {
        const url = d.search ? cfg.search.replace('%s', encodeURIComponent(String(d.url || '')))
                             : fixup(d.url);
        if (url)
          t.load(url);
        break;
      }
    }
  });
  ipcMain.on('bar:tab', (e, d) => {
    if (!fromBar(e) || !d)
      return;
    switch (d.a) {
      case 'new': tabs.create({ priv: false }); openEditor(); break;
      case 'newPrivate': tabs.create({ priv: true }); openEditor(); break;
      case 'close': tabs.close(d.id ? tabs.byId(d.id) : tabs.active); break;
      case 'activate': tabs.activate(tabs.byId(d.id)); break;
      case 'step': {  // swipe along the bar: the next or previous tab of the same kind
        const cur = tabs.active;
        const same = tabs.tabs.filter((x) => x.priv === cur.priv);
        const i = same.indexOf(cur) + (d.dir > 0 ? 1 : -1);
        if (i >= 0 && i < same.length)
          tabs.activate(same[i]);
        break;
      }
    }
  });
  ipcMain.handle('bar:tabs', async (e) => {
    if (!fromBar(e))
      return [];
    if (tabs.active)
      await tabs.active.snapshot();
    return tabs.tabs.map((t) => t.info());
  });
  ipcMain.on('bar:size', (e, d) => {
    if (!fromBar(e) || !d)
      return;
    const full = !!d.full;
    if (full === L.full)
      return;
    L.full = full;
    // The bar takes keyboard focus while it covers the window; the page
    // gets it back afterwards.
    if (full)
      bar.webContents.focus();
    else if (tabs.active)
      tabs.active.wc.focus();
    layout();
  });
  ipcMain.on('bar:menu', (e, d) => {
    const t = tabs.active;
    if (!fromBar(e) || !t || !d)
      return;
    switch (d.a) {
      case 'copy':
        clipboard.writeText(t.url);
        toast('Link copied');
        break;
      case 'desktop':
        t.setDesktop(!t.desktop);
        pushState();
        break;
      case 'quit':
        app.quit();
        break;
    }
  });
  ipcMain.on('bar:kbd', (e, d) => {
    if (!fromBar(e) || !d || typeof d !== 'object' || Array.isArray(d.vp))
      return;
    const wc = bar.webContents;
    kbd.focus({
      wc,
      apply: (...a) => wc.send('ui:kbd-apply', ...a),
      closed: () => wc.send('ui:kbd-closed'),
    }, d, 'the address field');
  });
}

function openEditor() {
  if (bar && !bar.webContents.isDestroyed())
    bar.webContents.send('ui:open', 'editor');
}

// ------------------------------------------------------------------ startup

function createWindow() {
  const opts = { frame: false, show: true, backgroundColor: '#000000' };
  const m = /^(\d+)x(\d+)$/.exec(cfg.window);
  if (m) {
    opts.width = +m[1];
    opts.height = +m[2];
  }
  win = new BaseWindow(opts);
  // On a PC run the size option alone isn't always taken (Chromium's
  // headless display keeps 1x1); on the phone lipstick sizes the window.
  if (m)
    win.setBounds({ x: 0, y: 0, width: opts.width, height: opts.height });
  log('window created');

  bar = new WebContentsView({
    webPreferences: {
      partition: 'myoni-ui',   // not the pages' session
      preload: path.join(__dirname, '..', 'preload', 'bar.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      zoomFactor: cfg.zoom,
    },
  });
  bar.setBackgroundColor('#00000000');  // see-through around the menu
  const bwc = bar.webContents;
  bwc.on('will-navigate', (e) => e.preventDefault());
  bwc.setWindowOpenHandler(() => ({ action: 'deny' }));
  bwc.on('render-process-gone', (e, d) => log(`bar process gone: reason=${d.reason}`));
  bwc.on('console-message', (e) => {
    if (typeof e.message === 'string' && (cfg.verbose || e.level === 'error'))
      process.stderr.write(`[bar] ${e.message.slice(0, 300)}\n`);
  });
  bwc.on('did-finish-load', () => {
    log('bar ready');
    pushState();
    if (tabs.active && tabs.active.url === 'about:blank' && !tabs.active.pending)
      openEditor();
  });
  bwc.loadFile(path.join(__dirname, '..', 'ui', 'bar.html'));

  tabs = new TabManager(app.getPath('userData'));
  tabs.on('session', setupSession);
  tabs.on('changed', () => pushState());
  tabs.on('activated', (t, old) => {
    if (old) {
      kbd.forget(old.wc, 'tab switch');
      if (!old.wc.isDestroyed())
        win.contentView.removeChildView(old.view);
    }
    L.fullscreen = false;
    win.contentView.addChildView(t.view);
    win.contentView.addChildView(bar);  // back on top
    layout();
    t.wc.focus();
  });
  tabs.on('closing', (t) => {
    kbd.forget(t.wc, 'tab closed');
    win.contentView.removeChildView(t.view);
  });
  tabs.on('navigating', (t) => kbd.forget(t.wc, 'navigation'));
  tabs.on('dom-ready', (t) => t.wc.send('page:cfg', pageCfg()));
  tabs.on('fullscreen', (t, on) => {
    if (t !== tabs.active)
      return;
    L.fullscreen = on;
    log(`fullscreen ${on ? 'on' : 'off'}`);
    layout();
    pushState();
  });

  win.on('resize', layout);
  win.on('closed', () => {
    win = null;
    app.quit();
  });

  if (cfg.url) {
    tabs.create({ url: fixup(cfg.url) || 'about:blank' });
  } else if (!tabs.restore()) {
    tabs.create({});
  }
}

app.on('web-contents-created', (e, wc) => {
  wc.on('will-attach-webview', (ev) => ev.preventDefault());
  wc.on('select-bluetooth-device', (ev, list, cb) => { ev.preventDefault(); cb(''); });
});

// Chromium's own shutdown hangs here (in the GPU or EGL teardown; it was
// killed after 8 s every time), so Myoni saves what matters and then ends
// its process at once: session, cookies and site data flushed, the keyboard
// reset by sfoshelper. Child processes end with it.
let quitting = false;
app.on('before-quit', (e) => {
  if (quitting)
    return;
  quitting = true;
  e.preventDefault();
  if (tabs)
    tabs.saveNow();
  const s = session.defaultSession;
  s.flushStorageData();
  // The cookie flush never answers if the network process has already been
  // stopped (a SIGTERM to the whole process group does that): give it 1 s.
  const flush = Promise.race([s.cookies.flushStore(), new Promise((r) => setTimeout(r, 1000))]);
  const end = (why) => {
    log(`exit now (${why})`);
    process.kill(process.pid, 'SIGKILL');
  };
  Promise.allSettled([kbd.stop(), flush]).then(() => end('saved'));
  setTimeout(() => end('timed out'), 2500);
});

app.on('window-all-closed', () => app.quit());
app.on('child-process-gone', (e, d) =>
  log(`child process gone: type=${d.type} reason=${d.reason} exitCode=${d.exitCode}`));

// tools/myoni.sh stops a run with SIGTERM: close as if quit from the menu,
// so the session is saved and the keyboard left clean.
process.on('SIGTERM', () => app.quit());
process.on('SIGINT', () => app.quit());

app.whenReady().then(() => {
  log(`browser process: myoni ${app.getVersion()} electron ${process.versions.electron} ` +
      `(Chromium ${process.versions.chrome}) zoom=${cfg.zoom} ` +
      `stats=${cfg.stats ? 1 : 0} keyboard=${cfg.kbd ? 1 : 0}`);
  setupSession(session.defaultSession);
  setupIpc();
  kbd.start();
  createWindow();
  if (cfg.stats) {
    app.getGPUInfo('complete').then((i) => {
      const a = i.auxAttributes || {};
      log(`gpu: ${a.glRenderer || '?'} / ${a.glVersion || '?'}`);
    }).catch(() => {});
  }
});
