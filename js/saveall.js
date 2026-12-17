// "Baixar tudo": a biblioteca inteira no computador ou no celular, uma pasta por álbum ou
// single, com a capa dentro e as músicas na mesma ordem do app ("01 - Nome.mp3").
//   apps de Mac e iPhone/iPad: o app baixa direto para a pasta rytmo (mac/SaveAll.swift)
//   Chrome/Edge no computador: a pessoa escolhe a pasta e tudo é gravado nela
//   outros navegadores: um .zip por álbum
// O que já foi baixado é pulado, então dá para parar e continuar depois.
import * as drive from './drive.js';

const MIME_EXT = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac',
  'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/ogg': 'ogg', 'audio/opus': 'opus', 'audio/webm': 'webm' };

const clean = (s) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').replace(/[. ]+$/, '').slice(0, 120) || 'Sem nome';

function extOf(t) {
  const m = /\.([a-z0-9]{2,5})$/i.exec(t.fileName || '');
  return (m ? m[1] : MIME_EXT[t.mimeType] || 'mp3').toLowerCase();
}

// Lista de pastas e arquivos, na ordem do app.
export function savePlan(library, sortAlbums) {
  const folders = new Set();
  const uniq = (set, name, ext = '') => {
    let n = name;
    for (let i = 2; set.has(`${n}${ext}`.toLowerCase()); i++) n = `${name} (${i})`;
    set.add(`${n}${ext}`.toLowerCase());
    return `${n}${ext}`;
  };
  return [...library.albums].filter((a) => a.tracks?.length).sort(sortAlbums).map((a) => {
    const single = a.kind === 'single';
    const folder = uniq(folders, clean(a.artist ? `${a.artist} - ${a.title}` : a.title) + (single ? ' (Single)' : ''));
    const names = new Set(['capa.jpg']);
    const pad = Math.max(2, String(a.tracks.length).length);
    const files = a.tracks.map((t, i) => ({
      path: `${folder}/${uniq(names, single && a.tracks.length === 1 ? clean(t.title) : `${String(i + 1).padStart(pad, '0')} - ${clean(t.title)}`, `.${extOf(t)}`)}`,
      id: t.id,
      size: t.size || 0,
    }));
    const cover = a.coverFileId ? { path: `${folder}/capa.jpg`, id: a.coverFileId, size: 0 }
      : /^data:image\//.test(a.cover || '') ? { path: `${folder}/capa.jpg`, dataUrl: a.cover } : null;
    return { album: a, folder, files: cover ? [cover, ...files] : files };
  });
}

export function saveMode() {
  if (drive.NATIVE && window.webkit?.messageHandlers?.rytmoSave) return 'native';
  if (typeof window.showDirectoryPicker === 'function') return 'folder';
  return 'zip';
}

// ---------- ZIP simples (sem compressão: música já é comprimida) ----------
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export function makeZip(entries) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const { name, data } of entries) {
    const nameBytes = enc.encode(name);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
    local.setUint16(10, time, true); local.setUint16(12, date, true); local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true); local.setUint32(22, data.length, true); local.setUint16(26, nameBytes.length, true);
    parts.push(local.buffer, nameBytes, data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true);
    cen.setUint16(12, time, true); cen.setUint16(14, date, true); cen.setUint32(16, crc, true);
    cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true); cen.setUint16(28, nameBytes.length, true);
    cen.setUint32(42, offset, true);
    central.push(cen.buffer, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const size = central.reduce((n, b) => n + b.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

// ---------- Baixar ----------
const native = (msg) => window.webkit.messageHandlers.rytmoSave.postMessage(msg);
const dataBytes = async (dataUrl) => new Uint8Array(await (await fetch(dataUrl)).arrayBuffer());
const b64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };

async function attempt(fn) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      if (i >= 2) throw e;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
}

// job: { cancel, done, total, failed: [], current, phase }
export async function runSave(plan, job, onProgress) {
  const mode = saveMode();
  const all = plan.flatMap((g) => g.files.map((f) => ({ ...f, group: g })));
  job.total = all.length;
  job.done = 0;
  job.failed = [];
  let dir = null;
  if (mode === 'native') job.where = await native({ op: 'begin' });
  if (mode === 'folder') {
    const picked = await window.showDirectoryPicker({ id: 'rytmo', mode: 'readwrite' });
    dir = await picked.getDirectoryHandle('rytmo', { create: true });
    job.where = `${picked.name}/rytmo`;
  }
  const step = (f) => { job.done++; job.current = f.path; onProgress(); };

  if (mode === 'zip') {
    for (const g of plan) {
      if (job.cancel) break;
      const entries = [];
      for (const f of g.files) {
        if (job.cancel) break;
        job.current = f.path;
        onProgress();
        try {
          const data = f.dataUrl ? await dataBytes(f.dataUrl) : new Uint8Array(await (await attempt(() => drive.fetchFile(f.id))).arrayBuffer());
          entries.push({ name: f.path, data });
        } catch (e) { console.error(e); job.failed.push(f.path); }
        step(f);
      }
      if (job.cancel || !entries.length) continue;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(makeZip(entries));
      a.download = `${g.folder}.zip`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      await new Promise((r) => setTimeout(r, 1200)); // o navegador aceita um download por vez
    }
  } else {
    for (const f of all) {
      if (job.cancel) break;
      job.current = f.path;
      onProgress();
      try {
        if (mode === 'native') {
          if (f.dataUrl) await native({ op: 'data', path: f.path, data: b64(await dataBytes(f.dataUrl)) });
          else await attempt(async () => native({ op: 'file', path: f.path, id: f.id, size: f.size, token: await drive.getToken() }));
        } else {
          const [folderName, fileName] = f.path.split('/');
          const sub = await dir.getDirectoryHandle(folderName, { create: true });
          const handle = await sub.getFileHandle(fileName, { create: true });
          const have = (await handle.getFile()).size;
          if (!(f.size && have === f.size)) {
            const body = f.dataUrl ? await (await fetch(f.dataUrl)).blob() : (await attempt(() => drive.fetchFile(f.id))).body;
            const out = await handle.createWritable();
            if (body instanceof Blob) { await out.write(body); await out.close(); } else await body.pipeTo(out);
          }
        }
      } catch (e) { console.error(e); job.failed.push(f.path); }
      step(f);
    }
  }
  if (mode === 'native') { try { await native({ op: 'end' }); } catch {} }
  return mode;
}

export function fmtBytes(n) {
  if (!n) return '';
  if (n >= 1e9) return `${(n / 1e9).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} GB`;
  return `${Math.max(1, Math.round(n / 1e6))} MB`;
}
