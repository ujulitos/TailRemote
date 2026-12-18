#!/usr/bin/env node
/**
 * Local 2-machine / 2-network TailRemote File Manager simulator.
 *
 * Launches:
 *   - Dashboard:              http://127.0.0.1:7440
 *   - Machine A (macOS 13.7): http://127.0.0.1:7441/?files=1  (Network A · 45ms RTT)
 *   - Machine B (Windows 11): http://127.0.0.1:7442/?files=1  (Network B · 65ms RTT)
 *
 * All filesystem operations stay sandboxed inside .sim-hosts/<machine>/.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_ROOT = path.join(REPO_ROOT, 'web');
const SIM_ROOT = path.join(REPO_ROOT, '.sim-hosts');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
};

function sleep(ms) {
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

function validateSegment(raw) {
  const name = String(raw || '').trim();
  if (!name || name === '.' || name === '..') return null;
  if (/[\\/\0<>:"|?*]/.test(name)) return null;
  if (/[\x00-\x1f\x7f]/.test(name)) return null;
  return name;
}

function seedMachine(baseDir, volumes, samples) {
  fs.mkdirSync(path.join(baseDir, '.Trash'), { recursive: true });
  for (const vol of volumes) {
    fs.mkdirSync(path.join(baseDir, vol.diskFolder), { recursive: true });
  }
  for (const s of samples) {
    const target = path.join(baseDir, s.rel);
    if (fs.existsSync(target)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (s.sizeBytes) {
      const buf = Buffer.alloc(s.sizeBytes, 0x41);
      fs.writeFileSync(target, buf);
    } else {
      fs.writeFileSync(target, s.content, 'utf8');
    }
  }
}

function buildSimDemoClientScript({ name, platform, networkLabel }) {
  const cfg = JSON.stringify({ name, platform, networkLabel });
  return `(function () {
  const CFG = ${cfg};
  if (localStorage.getItem('tailremote.pinBar') === null) {
    localStorage.setItem('tailremote.pinBar', '1');
  }

  function createDesktopStream() {
    const canvas = document.createElement('canvas');
    canvas.width = 1920;
    canvas.height = 1080;
    const ctx = canvas.getContext('2d');
    const isMac = CFG.platform === 'macos';
    let tick = 0;

    function drawRoundedRect(x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }

    function render() {
      tick++;
      // Wallpaper gradient
      const bg = ctx.createLinearGradient(0, 0, 1920, 1080);
      if (isMac) {
        bg.addColorStop(0, '#1e293b');
        bg.addColorStop(0.45, '#3b1d5a');
        bg.addColorStop(1, '#c2410c');
      } else {
        bg.addColorStop(0, '#0f172a');
        bg.addColorStop(0.5, '#1d4ed8');
        bg.addColorStop(1, '#0c4a6e');
      }
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, 1920, 1080);

      // Subtle glowing orb
      const ox = 960 + Math.sin(tick * 0.015) * 90;
      const oy = 520 + Math.cos(tick * 0.012) * 50;
      const orb = ctx.createRadialGradient(ox, oy, 40, ox, oy, 460);
      orb.addColorStop(0, isMac ? 'rgba(251,146,60,0.34)' : 'rgba(56,189,248,0.34)');
      orb.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = orb;
      ctx.fillRect(0, 0, 1920, 1080);

      const now = new Date();
      const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

      if (isMac) {
        // macOS menu bar
        ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
        ctx.fillRect(0, 0, 1920, 34);
        ctx.fillStyle = '#f8fafc';
        ctx.font = '600 15px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText('   Finder   Archivo   Edición   Visualización   Ir   Ventana   Ayuda', 20, 22);
        ctx.textAlign = 'right';
        ctx.fillText(CFG.name + ' · ' + CFG.networkLabel + '   ' + timeStr, 1900, 22);
        ctx.textAlign = 'left';
      }

      // Simulated Desktop App Window
      const wx = 310, wy = 165, ww = 1300, wh = 700;
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = 42;
      ctx.shadowOffsetY = 18;
      drawRoundedRect(wx, wy, ww, wh, 16);
      ctx.fillStyle = 'rgba(20, 20, 24, 0.92)';
      ctx.fill();
      ctx.restore();
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 1.5;
      drawRoundedRect(wx, wy, ww, wh, 16);
      ctx.stroke();

      // Window title bar
      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      ctx.fillRect(wx + 1, wy + 1, ww - 2, 48);
      if (isMac) {
        [['#ef4444', 24], ['#f59e0b', 46], ['#22c55e', 68]].forEach(([c, dx]) => {
          ctx.beginPath();
          ctx.arc(wx + dx, wy + 25, 7, 0, Math.PI * 2);
          ctx.fillStyle = c;
          ctx.fill();
        });
      }
      ctx.fillStyle = '#e4e4e7';
      ctx.font = '600 16px system-ui, sans-serif';
      ctx.fillText((isMac ? 'macOS 13.7.1 Intel — ' : 'Windows 11 — ') + CFG.name + ' (' + CFG.networkLabel + ')', wx + 100, wy + 31);

      // Content card inside window
      ctx.fillStyle = '#f4f4f5';
      ctx.font = '700 34px system-ui, sans-serif';
      ctx.fillText('Escritorio remoto conectado (Demo en vivo)', wx + 64, wy + 135);
      ctx.fillStyle = '#a1a1aa';
      ctx.font = '400 20px system-ui, sans-serif';
      ctx.fillText('Esta es la interfaz principal real de TailRemote mostrando el escritorio remoto.', wx + 64, wy + 178);
      ctx.fillText('Haz clic en el botón «Archivos» en la barra superior para abrir el Gestor tipo AnyDesk.', wx + 64, wy + 212);

      // Highlight callout box
      drawRoundedRect(wx + 64, wy + 260, ww - 128, 175, 14);
      ctx.fillStyle = 'rgba(59, 130, 246, 0.14)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(96, 165, 250, 0.45)';
      ctx.stroke();
      ctx.fillStyle = '#93c5fd';
      ctx.font = '600 20px system-ui, sans-serif';
      ctx.fillText('Cómo funciona integrado en la interfaz principal:', wx + 92, wy + 305);
      ctx.fillStyle = '#e4e4e7';
      ctx.font = '400 18px system-ui, sans-serif';
      ctx.fillText('1. En la barra flotante superior tienes: Pantalla · Stream · Sonido · Archivos · Pantalla completa.', wx + 92, wy + 345);
      ctx.fillText('2. Al pulsar «Archivos» se abre el doble panel sobre el escritorio sin cortar tu sesión remota.', wx + 92, wy + 378);
      ctx.fillText('3. Arrastra archivos o carpetas entre ambos paneles; al cerrar (× o Esc) vuelves al escritorio.', wx + 92, wy + 411);

      // Simulated status pills
      ctx.fillStyle = '#86efac';
      ctx.font = '600 17px ui-monospace, monospace';
      ctx.fillText('● CONECTADO · 1920×1080 · 60 FPS · ' + CFG.networkLabel + ' · ' + timeStr, wx + 64, wy + 505);

      if (isMac) {
        // macOS Dock
        drawRoundedRect(610, 994, 700, 72, 22);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.65)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.18)';
        ctx.stroke();
        const colors = ['#38bdf8', '#f472b6', '#34d399', '#fbbf24', '#818cf8', '#fb7185', '#60a5fa', '#a78bfa'];
        colors.forEach((c, idx) => {
          drawRoundedRect(640 + idx * 80, 1006, 48, 48, 12);
          ctx.fillStyle = c;
          ctx.fill();
        });
      } else {
        // Windows 11 taskbar
        ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
        ctx.fillRect(0, 1024, 1920, 56);
        const colors = ['#38bdf8', '#fbbf24', '#60a5fa', '#34d399', '#c084fc'];
        colors.forEach((c, idx) => {
          drawRoundedRect(820 + idx * 58, 1034, 36, 36, 8);
          ctx.fillStyle = c;
          ctx.fill();
        });
        ctx.fillStyle = '#e2e8f0';
        ctx.font = '500 15px Segoe UI, sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText(CFG.networkLabel + '   ' + timeStr, 1896, 1058);
        ctx.textAlign = 'left';
      }
    }

    render();
    const timer = setInterval(render, 500);
    const stream = canvas.captureStream(15);
    stream._simStop = () => clearInterval(timer);
    return stream;
  }

  class SimRTCPeerConnection {
    constructor() {
      this.connectionState = 'new';
      this.iceConnectionState = 'new';
      this.localDescription = null;
      this.remoteDescription = null;
      this._stream = null;
      this._dcs = [];
    }
    addTransceiver() {
      return { setCodecPreferences() {} };
    }
    createDataChannel(label) {
      const dc = {
        label,
        readyState: 'connecting',
        bufferedAmount: 0,
        send() {},
        close() { this.readyState = 'closed'; },
        addEventListener() {},
        removeEventListener() {},
      };
      this._dcs.push(dc);
      return dc;
    }
    async createOffer() {
      return { type: 'offer', sdp: 'v=0\\r\\no=- 0 0 IN IP4 127.0.0.1\\r\\ns=Offer\\r\\nt=0 0\\r\\n' };
    }
    async setLocalDescription(desc) {
      this.localDescription = desc;
    }
    async setRemoteDescription(desc) {
      this.remoteDescription = desc;
      setTimeout(() => {
        if (this.connectionState === 'closed') return;
        this._stream = createDesktopStream();
        const track = this._stream.getVideoTracks()[0];
        this.iceConnectionState = 'connected';
        this.connectionState = 'connected';
        if (typeof this.oniceconnectionstatechange === 'function') this.oniceconnectionstatechange();
        if (typeof this.onconnectionstatechange === 'function') this.onconnectionstatechange();
        if (track && typeof this.ontrack === 'function') {
          this.ontrack({ track, receiver: { playoutDelayHint: 0 } });
        }
        for (const dc of this._dcs) {
          dc.readyState = 'open';
          if (typeof dc.onopen === 'function') dc.onopen();
        }
      }, 120);
    }
    async getStats() {
      const map = new Map();
      map.set('in-v', {
        type: 'inbound-rtp',
        kind: 'video',
        framesDecoded: 180,
        framesPerSecond: 60,
        packetsReceived: 4200,
        packetsLost: 0,
        bytesReceived: 1200000,
        codecId: 'c-1',
      });
      map.set('c-1', { type: 'codec', mimeType: 'video/H265' });
      return map;
    }
    close() {
      this.connectionState = 'closed';
      this.iceConnectionState = 'closed';
      try { this._stream?._simStop?.(); } catch {}
      try { this._stream?.getTracks().forEach((tr) => tr.stop()); } catch {}
    }
  }

  window.RTCPeerConnection = SimRTCPeerConnection;
})();
`;
}

export function createSimulatedHost(config) {
  const {
    name,
    platform,
    networkLabel,
    latencyMs = 45,
    bytesPerSec = 4 * 1024 * 1024,
    baseDir,
    peerPort = null,
  } = config;
  const sep = platform === 'windows' ? '\\' : '/';
  const defaultVolumes =
    platform === 'windows'
      ? [
          { name: 'Disco Local (C:)', path: 'C:\\', diskFolder: 'Drive_C' },
          { name: 'Datos (D:)', path: 'D:\\', diskFolder: 'Drive_D' },
        ]
      : [
          { name: 'Macintosh HD', path: '/', diskFolder: 'MacintoshHD' },
          { name: 'Datos USB', path: '/Volumes/Datos', diskFolder: 'Volumes_Datos' },
        ];
  const volumes = (config.volumes || defaultVolumes).map((v) => ({
    ...v,
    diskRoot: path.resolve(baseDir, v.diskFolder),
    normVirtual: v.path.replace(/[\\/]+/g, '/').replace(/\/+$/, '') || '/',
  }));
  // Sort longest virtual prefix first so /Volumes/Datos matches before /
  const matchOrder = [...volumes].sort((a, b) => b.normVirtual.length - a.normVirtual.length);
  const defaultRoot = volumes[0];
  const trashDisk = path.resolve(baseDir, '.Trash');

  function findVolumeForDisk(diskPath) {
    for (const vol of volumes) {
      const rel = path.relative(vol.diskRoot, diskPath);
      if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
        return { vol, rel };
      }
    }
    return null;
  }

  function toVirtual(diskPath) {
    const found = findVolumeForDisk(diskPath);
    if (!found) return defaultRoot.path;
    const { vol, rel } = found;
    if (!rel || rel === '.') return vol.path;
    const parts = rel.split(path.sep).filter(Boolean);
    if (vol.path === '/') return '/' + parts.join('/');
    return vol.path.endsWith(sep) ? vol.path + parts.join(sep) : vol.path + sep + parts.join(sep);
  }

  function isVolumeRootDisk(diskPath) {
    return volumes.some((v) => path.resolve(v.diskRoot) === path.resolve(diskPath));
  }

  function toDisk(virtualPath) {
    if (!virtualPath || !String(virtualPath).trim()) return defaultRoot.diskRoot;
    let raw = String(virtualPath).trim();
    const normVirtual = raw.replace(/[\\/]+/g, '/').replace(/\/+$/, '') || '/';
    let matchedVol = null;
    let rel = '';
    for (const vol of matchOrder) {
      if (vol.normVirtual === '/') {
        if (normVirtual.startsWith('/')) {
          matchedVol = vol;
          rel = normVirtual.slice(1);
          break;
        }
      } else if (normVirtual.toLowerCase() === vol.normVirtual.toLowerCase()) {
        matchedVol = vol;
        rel = '';
        break;
      } else if (normVirtual.toLowerCase().startsWith(vol.normVirtual.toLowerCase() + '/')) {
        matchedVol = vol;
        rel = normVirtual.slice(vol.normVirtual.length + 1);
        break;
      }
    }
    if (!matchedVol) return null;
    const parts = rel ? rel.split('/').filter(Boolean) : [];
    for (const seg of parts) {
      if (seg === '.' || seg === '..') return null;
    }
    const resolved = path.resolve(matchedVol.diskRoot, ...parts);
    const check = path.relative(matchedVol.diskRoot, resolved);
    if (check.startsWith('..') || path.isAbsolute(check)) return null;
    return resolved;
  }

  function sendJson(res, status, obj) {
    const payload = JSON.stringify(obj);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(payload);
  }

  function readJsonBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', (c) => {
        total += c.length;
        if (total > 512 * 1024) {
          reject(Object.assign(new Error('Request body too large'), { status: 413 }));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        try {
          resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
        } catch {
          reject(Object.assign(new Error('Invalid JSON body'), { status: 400 }));
        }
      });
      req.on('error', reject);
    });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = url.pathname;

    try {
      // Proxy /api/local-fs/* to the peer machine on the other simulated network
      if (peerPort && pathname.startsWith('/api/local-fs/')) {
        const targetPath = '/api/fs/' + pathname.slice('/api/local-fs/'.length) + url.search;
        const proxyHeaders = { ...req.headers, host: `127.0.0.1:${peerPort}` };
        const proxyReq = http.request(
          {
            hostname: '127.0.0.1',
            port: peerPort,
            path: targetPath,
            method: req.method,
            headers: proxyHeaders,
          },
          (proxyRes) => {
            res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
            proxyRes.pipe(res);
          },
        );
        proxyReq.on('error', (err) => {
          sendJson(res, 502, { error: 'Peer unreachable: ' + err.message });
        });
        req.pipe(proxyReq);
        return;
      }

      if (pathname.startsWith('/api/')) {
        await sleep(latencyMs);
      }

      if (req.method === 'GET' && pathname === '/api/status') {
        return sendJson(res, 200, {
          name: `${name} (${networkLabel})`,
          platform,
          codecs: ['H265', 'H264'],
          sameDevice: false,
          screenRecording: true,
          accessibility: true,
          displays: [{ id: 'sim-1', name: `${name}`, width: 1920, height: 1080, refreshRate: 60, primary: true }],
          connections: 1,
          sessions: [],
        });
      }

      if (req.method === 'POST' && pathname === '/api/offer') {
        return sendJson(res, 200, {
          sessionID: 'sim-session-1',
          sdp: 'v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=TailRemoteSim\r\nt=0 0\r\n',
        });
      }

      if (req.method === 'DELETE' && pathname.startsWith('/api/sessions/')) {
        return sendJson(res, 200, {});
      }

      if (req.method === 'GET' && pathname.startsWith('/api/sessions/') && pathname.endsWith('/stats')) {
        return sendJson(res, 200, {
          fps: 60,
          bitrateKbps: 11800,
          encoder: platform === 'macos' ? 'VideoToolbox HEVC' : 'NVENC HEVC',
        });
      }

      if (req.method === 'GET' && pathname === '/api/control-state') {
        return sendJson(res, 200, { viewing: false });
      }

      if (req.method === 'GET' && pathname === '/sim-demo.js') {
        res.writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(buildSimDemoClientScript({ name, platform, networkLabel }));
        return;
      }

      if (req.method === 'GET' && pathname === '/api/fs/roots') {
        const roots = volumes.map((v) => ({ name: v.name, path: v.path, kind: 'volume' }));
        return sendJson(res, 200, {
          name: `${name} (${networkLabel})`,
          platform,
          separator: sep,
          home: defaultRoot.path,
          roots,
        });
      }

      if (req.method === 'GET' && pathname === '/api/fs/list') {
        const rawPath = url.searchParams.get('path') || '';
        const diskDir = toDisk(rawPath);
        if (!diskDir || !fs.existsSync(diskDir)) {
          return sendJson(res, 404, { error: 'Folder not found.' });
        }
        const stat = fs.statSync(diskDir);
        if (!stat.isDirectory()) {
          return sendJson(res, 400, { error: 'Path is not a folder.' });
        }
        const names = fs.readdirSync(diskDir);
        const entries = [];
        for (const itemName of names) {
          if (itemName === '.DS_Store') continue;
          const full = path.join(diskDir, itemName);
          let st;
          try { st = fs.statSync(full); } catch { continue; }
          entries.push({
            name: itemName,
            path: toVirtual(full),
            isDir: st.isDirectory(),
            size: st.isDirectory() ? 0 : st.size,
            mtime: Math.floor(st.mtimeMs / 1000),
          });
        }
        entries.sort((a, b) => {
          if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
          return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
        });
        const curVirtual = toVirtual(diskDir);
        const parentVirtual = isVolumeRootDisk(diskDir) ? '' : toVirtual(path.dirname(diskDir));
        return sendJson(res, 200, { path: curVirtual, parent: parentVirtual, entries });
      }

      if (req.method === 'GET' && pathname === '/api/fs/download') {
        const rawPath = url.searchParams.get('path') || '';
        const diskFile = toDisk(rawPath);
        if (!diskFile || !fs.existsSync(diskFile)) {
          return sendJson(res, 404, { error: 'File not found.' });
        }
        const st = fs.statSync(diskFile);
        if (st.isDirectory()) {
          return sendJson(res, 400, { error: 'Cannot download a folder directly.' });
        }
        const fileName = path.basename(diskFile);
        const ascii = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(st.size),
          'Cache-Control': 'no-store',
          'X-Frame-Options': 'DENY',
          'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        });
        const stream = fs.createReadStream(diskFile, { highWaterMark: 128 * 1024 });
        for await (const chunk of stream) {
          if (bytesPerSec > 0) {
            await sleep(Math.min(120, Math.round((chunk.length / bytesPerSec) * 1000)));
          }
          if (!res.write(chunk)) {
            await new Promise((r) => res.once('drain', r));
          }
        }
        res.end();
        return;
      }

      if (req.method === 'POST' && pathname === '/api/fs/upload') {
        const rawDir = decodeURIComponent(String(req.headers['x-path'] || ''));
        const rawFilename = decodeURIComponent(String(req.headers['x-filename'] || 'file'));
        const rawRel = req.headers['x-relative-path']
          ? decodeURIComponent(String(req.headers['x-relative-path']))
          : '';
        const overwrite = req.headers['x-overwrite'] === '1';

        const diskDir = toDisk(rawDir);
        if (!diskDir || !fs.existsSync(diskDir) || !fs.statSync(diskDir).isDirectory()) {
          return sendJson(res, 404, { error: 'Destination folder not found.' });
        }

        let segs;
        if (rawRel) {
          const cleaned = rawRel.replace(/\\/g, '/');
          if (cleaned.startsWith('/')) return sendJson(res, 400, { error: 'Invalid relative path.' });
          const rawParts = cleaned.split('/').filter(Boolean);
          segs = rawParts.map(validateSegment);
          if (!segs.length || segs.some((s) => !s)) {
            return sendJson(res, 400, { error: 'Invalid relative path.' });
          }
        } else {
          const leaf = validateSegment(path.basename(rawFilename.replace(/\\/g, '/')));
          if (!leaf) return sendJson(res, 400, { error: 'Invalid file name.' });
          segs = [leaf];
        }

        const parentDir = segs.length > 1 ? path.join(diskDir, ...segs.slice(0, -1)) : diskDir;
        fs.mkdirSync(parentDir, { recursive: true });
        let targetName = segs[segs.length - 1];
        let targetFile = path.join(parentDir, targetName);
        if (!overwrite && fs.existsSync(targetFile)) {
          const ext = path.extname(targetName);
          const stem = ext ? targetName.slice(0, -ext.length) : targetName;
          for (let i = 1; i < 1000; i++) {
            const cand = ext ? `${stem} (${i})${ext}` : `${stem} (${i})`;
            const p = path.join(parentDir, cand);
            if (!fs.existsSync(p)) {
              targetName = cand;
              targetFile = p;
              break;
            }
          }
        }

        const ws = fs.createWriteStream(targetFile);
        let written = 0;
        for await (const chunk of req) {
          written += chunk.length;
          if (bytesPerSec > 0) {
            await sleep(Math.min(80, Math.round((chunk.length / bytesPerSec) * 1000)));
          }
          if (!ws.write(chunk)) {
            await new Promise((r) => ws.once('drain', r));
          }
        }
        await new Promise((resolve, reject) => {
          ws.end((err) => (err ? reject(err) : resolve()));
        });
        return sendJson(res, 200, { name: targetName, path: toVirtual(targetFile), size: written });
      }

      if (req.method === 'POST' && pathname === '/api/fs/mkdir') {
        const body = await readJsonBody(req);
        const diskDir = toDisk(body.path);
        const seg = validateSegment(body.name);
        if (!diskDir || !fs.existsSync(diskDir)) return sendJson(res, 404, { error: 'Parent folder not found.' });
        if (!seg) return sendJson(res, 400, { error: 'Invalid folder name.' });
        const target = path.join(diskDir, seg);
        if (fs.existsSync(target)) return sendJson(res, 409, { error: 'An item with that name already exists.' });
        fs.mkdirSync(target);
        return sendJson(res, 200, { name: seg, path: toVirtual(target), isDir: true });
      }

      if (req.method === 'POST' && pathname === '/api/fs/rename') {
        const body = await readJsonBody(req);
        const src = toDisk(body.path);
        const newName = validateSegment(body.newName);
        if (!src || isVolumeRootDisk(src)) return sendJson(res, 403, { error: 'This folder cannot be renamed.' });
        if (!fs.existsSync(src)) return sendJson(res, 404, { error: 'Item not found.' });
        if (!newName) return sendJson(res, 400, { error: 'Invalid name.' });
        const dst = path.join(path.dirname(src), newName);
        if (src.toLowerCase() !== dst.toLowerCase() && fs.existsSync(dst)) {
          return sendJson(res, 409, { error: 'An item with that name already exists.' });
        }
        fs.renameSync(src, dst);
        return sendJson(res, 200, { name: newName, path: toVirtual(dst) });
      }

      if (req.method === 'POST' && pathname === '/api/fs/delete') {
        const body = await readJsonBody(req);
        const paths = Array.isArray(body.paths) ? body.paths : body.path ? [body.path] : [];
        if (!paths.length) return sendJson(res, 400, { error: 'No paths provided.' });
        const deleted = [];
        for (const p of paths) {
          const target = toDisk(p);
          if (!target || isVolumeRootDisk(target)) {
            return sendJson(res, 403, { error: 'Protected folder cannot be deleted.' });
          }
          if (!fs.existsSync(target)) {
            return sendJson(res, 404, { error: 'Item not found.' });
          }
          const trashTarget = path.join(trashDisk, `${Date.now()}-${path.basename(target)}`);
          fs.renameSync(target, trashTarget);
          deleted.push(toVirtual(target));
        }
        return sendJson(res, 200, { deleted });
      }

      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: 'Not found.' });
      }

      // Serve static web assets (including /i18n/es.json so Spanish works offline)
      let relFile = pathname === '/' || pathname.startsWith('/display/') ? 'index.html' : pathname.replace(/^\/+/, '');
      const filePath = path.resolve(WEB_ROOT, relFile);
      const relCheck = path.relative(WEB_ROOT, filePath);
      if (relCheck.startsWith('..') || path.isAbsolute(relCheck) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      let data = fs.readFileSync(filePath);
      if (relFile === 'index.html') {
        const localFsSnippet = peerPort ? `window.__TAILREMOTE_LOCAL_FS__='/api/local-fs';` : '';
        const inject = `<script>window.__TAILREMOTE_I18N_BASE__='/i18n';${localFsSnippet}</script><script src="/sim-demo.js"></script>`;
        data = Buffer.from(data.toString('utf8').replace('<script>', inject + '<script>'), 'utf8');
      }
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(data);
    } catch (err) {
      sendJson(res, err.status || 500, { error: err.message || 'Internal error' });
    }
  });

  return server;
}

function createDashboardServer(hosts) {
  const html = `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <title>TailRemote · Simulador 2 Equipos / 2 Redes</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #09090b; color: #f4f4f5; margin: 0; padding: 32px; }
    .wrap { max-width: 860px; margin: 0 auto; }
    h1 { margin-top: 0; font-size: 24px; }
    p { color: #a1a1aa; line-height: 1.5; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px; margin-top: 24px; }
    .card { background: #141417; border: 1px solid #27272a; border-radius: 14px; padding: 20px; }
    .badge { display: inline-block; font-size: 12px; padding: 3px 9px; border-radius: 999px; background: rgba(59,130,246,0.16); color: #93c5fd; margin-bottom: 10px; }
    .path { font-family: monospace; font-size: 12px; color: #d4d4d8; background: #09090b; padding: 8px 10px; border-radius: 8px; word-break: break-all; margin: 10px 0 16px; }
    a.btn { display: inline-block; background: #3b82f6; color: #fff; text-decoration: none; font-weight: 600; padding: 9px 14px; border-radius: 8px; }
    a.btn:hover { background: #2563eb; }
    ol { color: #d4d4d8; line-height: 1.7; padding-left: 20px; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>TailRemote · Simulador de 2 Equipos en 2 Redes</h1>
    <p>Cada equipo tiene su propio sistema de archivos aislado y latencia de red simulada para probar el Gestor de Archivos tipo AnyDesk/FTP.</p>
    <div class="grid">
      ${hosts.map((h) => `
      <div class="card">
        <span class="badge">${h.networkLabel} · ${h.latencyMs} ms RTT</span>
        <h2>${h.name}</h2>
        <p>Plataforma simulada: <strong>${h.platform}</strong></p>
        <div class="path">${path.join(h.baseDir, 'Home')}</div>
        <a class="btn" href="http://127.0.0.1:${h.port}/" target="_blank">Abrir Interfaz Principal (Demo) →</a>
        <a class="btn" style="background:#27272a;margin-left:8px" href="http://127.0.0.1:${h.port}/?files=1" target="_blank">Ir directo a Archivos</a>
      </div>`).join('')}
    </div>
    <div class="card" style="margin-top: 20px;">
      <h3>Cómo probar la transferencia tipo AnyDesk (doble panel con arrastrar y soltar)</h3>
      <ol>
        <li>Abre cualquiera de los dos equipos arriba: verás <strong>ambos equipos cargados automáticamente lado a lado</strong> (Izquierda: equipo local de una red · Derecha: equipo remoto de la otra red).</li>
        <li><strong>Arrastra cualquier archivo o carpeta</strong> de un panel al otro (o directamente sobre una subcarpeta) para iniciar la transferencia automáticamente.</li>
        <li>También puedes usar los botones <strong>→ / ←</strong>, <strong>+ Carpeta</strong>, <strong>Renombrar</strong> y <strong>Eliminar</strong> en cualquiera de los dos paneles.</li>
      </ol>
    </div>
  </div>
</body>
</html>`;
  return http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const hosts = [
    {
      name: 'MacBook-Intel-13.7',
      platform: 'macos',
      networkLabel: 'Red A (Oficina)',
      port: 7441,
      peerPort: 7442,
      latencyMs: 45,
      bytesPerSec: 3 * 1024 * 1024,
      baseDir: path.join(SIM_ROOT, 'MacBook-Intel-13.7'),
      volumes: [
        { name: 'Macintosh HD', path: '/', diskFolder: 'MacintoshHD' },
        { name: 'Datos USB', path: '/Volumes/Datos', diskFolder: 'Volumes_Datos' },
      ],
      samples: [
        { rel: 'MacintoshHD/Users/demo/Desktop/notas-mac.txt', content: 'Hola desde MacBook Intel macOS 13.7.1!\n' },
        { rel: 'MacintoshHD/Users/demo/Downloads/archivo-prueba-2MB.bin', sizeBytes: 2 * 1024 * 1024 },
        { rel: 'MacintoshHD/Users/demo/Documents/Proyecto/readme.md', content: '# Proyecto en Mac\n\nArchivo de prueba.\n' },
        { rel: 'MacintoshHD/Users/demo/Documents/Proyecto/src/index.txt', content: 'Subarchivo dentro de carpeta para probar descarga recursiva.\n' },
        { rel: 'MacintoshHD/Applications/TailRemote.txt', content: 'App instalada.\n' },
        { rel: 'Volumes_Datos/Respaldos/fotos-2026.txt', content: 'Archivo en unidad externa USB.\n' },
      ],
    },
    {
      name: 'Windows-11-PC',
      platform: 'windows',
      networkLabel: 'Red B (Casa)',
      port: 7442,
      peerPort: 7441,
      latencyMs: 65,
      bytesPerSec: 3 * 1024 * 1024,
      baseDir: path.join(SIM_ROOT, 'Windows-11-PC'),
      volumes: [
        { name: 'Disco Local (C:)', path: 'C:\\', diskFolder: 'Drive_C' },
        { name: 'Datos (D:)', path: 'D:\\', diskFolder: 'Drive_D' },
      ],
      samples: [
        { rel: 'Drive_C/Users/Demo/Desktop/reporte-win.csv', content: 'equipo,red,estado\nWindows-11-PC,Red B,online\n' },
        { rel: 'Drive_C/Users/Demo/Downloads/respaldo-3MB.bin', sizeBytes: 3 * 1024 * 1024 },
        { rel: 'Drive_C/Users/Demo/Documents/Facturas/enero.txt', content: 'Factura #001\n' },
        { rel: 'Drive_C/Users/Demo/Documents/Facturas/2026/febrero.txt', content: 'Factura #002\n' },
        { rel: 'Drive_D/Proyectos/diseño.txt', content: 'Proyecto en unidad D:\\.\n' },
        { rel: 'Drive_D/Backups/notas-backup.txt', content: 'Backup en D:\\.\n' },
      ],
    },
  ];

  for (const h of hosts) {
    seedMachine(h.baseDir, h.volumes, h.samples);
    createSimulatedHost(h).listen(h.port, '127.0.0.1', () => {
      console.log(`[${h.networkLabel}] ${h.name} (${h.platform}) -> http://127.0.0.1:${h.port}/?files=1`);
    });
  }

  createDashboardServer(hosts).listen(7440, '127.0.0.1', () => {
    console.log(`\nDashboard del simulador -> http://127.0.0.1:7440/`);
    console.log('Presiona Ctrl+C para detener el simulador.\n');
  });
}

