/* ==========================================================================
   Bluetooth Transport & Printer Wire Protocols (PeriPage A6 + YHK/WalkPrint)
   ========================================================================== */

import { BT, S } from './state.js';
import {
  clamp, sleep, KNOWN_SERVICES, PREFERRED_WRITE, PREFERRED_NOTIFY,
  PRINTER_SERVICES, GENERIC_SERVICES, ISSC_SERVICE
} from './constants.js';
import { $ } from './dom.js';
import { packRows, compose, blankCtx, toMono, lumFrom } from './raster.js';

export const PROTOCOL_LABELS = {
  peripage: 'PeriPage A6',
  yhk: 'YHK / WalkPrint',
};

export function detectProtocol(deviceName, serviceUuid){
  const name = String(deviceName || '').trim();
  if (/^(?:yhk|x6)/i.test(name) || /yhk|walkprint/i.test(name)) {
    return { proto: 'yhk', reason: `device name "${name}"` };
  }
  if (/peripage|ppg|a6|^pp(?:[^a-z0-9]|$)/i.test(name)) {
    return { proto: 'peripage', reason: `device name "${name}"` };
  }
  if (serviceUuid === ISSC_SERVICE) {
    return { proto: 'yhk', reason: 'ISSC UART service' };
  }
  return { proto: 'peripage', reason: 'default fallback' };
}

export function resolveProtocol(){
  if (S.protocol === 'peripage' || S.protocol === 'yhk') return S.protocol;
  if (BT.activeProtocol === 'peripage' || BT.activeProtocol === 'yhk') return BT.activeProtocol;
  return 'peripage';
}

export const YHK_DENSITY = [25, 40, 55]; // light (WalkPrint default), normal, dark
let pendingYhkQuery = null;

export function updateProtocolBadge(){
  const info = $('#protocolInfo');
  if (info) {
    if (S.protocol === 'auto') {
      if (BT.activeProtocol) {
        info.textContent = `Auto → ${PROTOCOL_LABELS[BT.activeProtocol]}`;
      } else {
        info.textContent = 'Auto';
      }
    } else {
      info.textContent = `Manual: ${PROTOCOL_LABELS[S.protocol]}`;
    }
  }
  const isYhk = resolveProtocol() === 'yhk';
  const btnStatus = $('#btnStatus');
  if (btnStatus) btnStatus.hidden = !isYhk;
  const yhkHeatRow = $('#yhkHeatRow');
  if (yhkHeatRow) yhkHeatRow.hidden = !isYhk;
  const yhkOptsRow = $('#yhkOptsRow');
  if (yhkOptsRow) yhkOptsRow.hidden = !isYhk;
}

export function setProtocol(mode){
  const next = (mode === 'peripage' || mode === 'yhk') ? mode : 'auto';
  S.protocol = next;
  updateProtocolBadge();
  const active = resolveProtocol();
  if (BT.write) {
    if (next === 'auto') {
      log(`Protocol → Auto-detect (active: ${PROTOCOL_LABELS[active]}).`, 'o');
    } else {
      log(`Protocol → ${PROTOCOL_LABELS[next]} (manual override).`, 'o');
    }
  }
}

export const shortUuid = u => {
  if (!u) return '';
  const m16 = /^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$/.exec(u);
  if (m16) return m16[1];
  const mIssc = /^49535343-([0-9a-f]{4})-/.exec(u);
  if (mIssc) return `issc:${mIssc[1]}`;
  return String(u).slice(0,8);
};

export function scoreWritable(x){
  const i = PREFERRED_WRITE.indexOf(x.c.uuid);
  let n = i >= 0 ? 100 - i : 0;
  if (PRINTER_SERVICES.has(x.svc)) n += 50;
  if (GENERIC_SERVICES.has(x.svc)) n -= 200;
  if (x.c.properties.writeWithoutResponse) n += 5;
  return n;
}

export function log(msg, cls){
  const el = $('#log');
  if (!el) return;
  const t = new Date().toLocaleTimeString('en-GB');
  el.insertAdjacentHTML('beforeend',
    `<span class="${cls||''}">[${t}] ${String(msg).replace(/[<&]/g, c => c==='<'?'&lt;':'&amp;')}</span>\n`);
  el.scrollTop = el.scrollHeight;
}

export const hex = s => new Uint8Array(s.match(/../g).map(b => parseInt(b,16)));

function formatNotifyPayload(bytes){
  const hexStr = Array.from(bytes).map(b => b.toString(16).padStart(2,'0')).join(' ');
  const nonZero = Array.from(bytes).filter(b => b !== 0);
  const printable = nonZero.length >= 3 && nonZero.every(b => b >= 0x20 && b <= 0x7e);
  if (printable) {
    const ascii = nonZero.map(b => String.fromCharCode(b)).join('');
    return `${hexStr}  "${ascii}"`;
  }
  return hexStr;
}

function logDecodedYhkReply(bytes){
  if (!bytes.length) return;
  const nonZero = Array.from(bytes).filter(b => b !== 0);
  const ascii = nonZero.every(b => b >= 0x20 && b <= 0x7e)
    ? nonZero.map(b => String.fromCharCode(b)).join('')
    : '';
  if (ascii && ascii.includes('HV=')) {
    const hv = /HV=([^,]+)/.exec(ascii)?.[1] || '?';
    const sv = /SV=([^,]+)/.exec(ascii)?.[1] || '?';
    const mv = parseInt(/VOLT=(\d+)mv/i.exec(ascii)?.[1] || '', 10);
    const dpi = /DPI=([^,]+)/.exec(ascii)?.[1] || '?';
    const volt = Number.isFinite(mv) ? `${(mv / 1000).toFixed(2)} V` : '?';
    log(`  ↳ Status: HW ${hv} · FW ${sv} · Battery ${volt} · Width ${dpi} dots`, 'o');
    if (pendingYhkQuery === 'info') pendingYhkQuery = null;
    return;
  }
  if (ascii.startsWith('err:')) {
    log('  ↳ Printer reported an error (possible overheat/pause).', 'w');
    pendingYhkQuery = null;
    return;
  }
  if (bytes.length === 1 && pendingYhkQuery) {
    const b = bytes[0];
    if (pendingYhkQuery === 'error') {
      if (b & 0x40) log('  ↳ Heat/Error: OVERHEATING (bit 0x40 set) — let the head cool down.', 'w');
      else if (b === 0x12) log('  ↳ Heat/Error: OK (normal temperature).', 'o');
      else log(`  ↳ Heat/Error byte: 0x${b.toString(16).padStart(2,'0')}`, 'd');
    } else if (pendingYhkQuery === 'paper') {
      if (b === 0x12) log('  ↳ Paper: Present.', 'o');
      else log(`  ↳ Paper: Check roll (byte 0x${b.toString(16).padStart(2,'0')}).`, 'w');
    }
    pendingYhkQuery = null;
  }
}

export function setConnected(on){
  const dot = $('#dot');
  if (dot) dot.classList.toggle('on', on);
  const btnDisconnect = $('#btnDisconnect');
  if (btnDisconnect) btnDisconnect.disabled = !on;
  const btnConnect = $('#btnConnect');
  if (btnConnect) btnConnect.disabled = on;
  ['#btnPrint','#btnTest','#btnFeed','#btnReset','#btnProbe','#btnStatus'].forEach(s => {
    const el = $(s);
    if (el) el.disabled = !on;
  });
  if (!on){
    const devName = $('#devName');
    if (devName) devName.textContent = 'Not connected';
  }
  updateProtocolBadge();
}

export async function connect(){
  if (!navigator.bluetooth){ log('Web Bluetooth unavailable in this browser.', 'e'); return; }
  const mode = $('#filterMode')?.value || 'supported';
  const peripageFilters = [
    {namePrefix:'PeriPage'}, {namePrefix:'Peripage'}, {namePrefix:'PPG'},
    {namePrefix:'PERIPAGE'}, {namePrefix:'A6'}, {namePrefix:'PP'}
  ];
  const yhkFilters = [
    {namePrefix:'YHK'}, {namePrefix:'X6'}, {services:[ISSC_SERVICE]}
  ];
  let opts;
  if (mode === 'all') {
    opts = { acceptAllDevices:true, optionalServices:KNOWN_SERVICES };
  } else if (mode === 'peripage') {
    opts = { filters:peripageFilters, optionalServices:KNOWN_SERVICES };
  } else if (mode === 'yhk') {
    opts = { filters:yhkFilters, optionalServices:KNOWN_SERVICES };
  } else {
    opts = { filters:[...peripageFilters, ...yhkFilters], optionalServices:KNOWN_SERVICES };
  }
  try{
    log('Requesting device…');
    const dev = await navigator.bluetooth.requestDevice(opts);
    BT.device = dev;
    dev.addEventListener('gattserverdisconnected', () => {
      log('Disconnected.', 'w');
      BT.write = null;
      BT.notify = null;
      BT._notifies = [];
      BT.activeProtocol = null;
      pendingYhkQuery = null;
      setConnected(false);
    });
    log(`Selected "${dev.name || dev.id}" — connecting GATT…`);
    BT.server = await dev.gatt.connect();

    const svcs = await BT.server.getPrimaryServices();
    BT.chars = [];
    for (const s of svcs){
      let cs = [];
      try { cs = await s.getCharacteristics(); } catch(e){ continue; }
      for (const c of cs){
        const p = c.properties;
        BT.chars.push({ c, svc:s.uuid,
          w: p.write || p.writeWithoutResponse, n: p.notify || p.indicate });
        log(`  ${shortUuid(s.uuid || s.svc)} / ${shortUuid(c.uuid)}  ` +
            [p.read&&'r', p.write&&'w', p.writeWithoutResponse&&'W', p.notify&&'n', p.indicate&&'i']
              .filter(Boolean).join('') , 'd');
      }
    }
    const writable = BT.chars.filter(x => x.w);
    if (!writable.length){
      log('No writable characteristic found. This printer is probably Bluetooth Classic (SPP) only.', 'e');
      $('#devName').textContent = dev.name || 'Connected';
      setConnected(true); $('#btnPrint').disabled = true; $('#btnTest').disabled = true;
      return;
    }
    const sel = $('#charSel');
    sel.innerHTML = writable.map((x,i) =>
      `<option value="${i}">#${i} ${shortUuid(x.svc)} → ${shortUuid(x.c.uuid)}</option>`).join('');
    let pick = 0, best = -Infinity;
    writable.forEach((x,i) => { const n = scoreWritable(x); if (n > best){ best = n; pick = i; } });
    sel.value = String(pick);
    BT.write = writable[pick].c;
    BT._writable = writable;
    log(`Write characteristic #${pick}: ${shortUuid(writable[pick].svc)}/${shortUuid(BT.write.uuid)}`, 'o');
    if (best <= 0)
      log('None of these look like a known printer endpoint. Use "Probe every characteristic".', 'w');

    const detected = detectProtocol(dev.name, writable[pick].svc);
    BT.activeProtocol = detected.proto;
    const active = resolveProtocol();
    if (S.protocol === 'auto') {
      log(`Protocol: ${PROTOCOL_LABELS[active]} (auto-detected from ${detected.reason})`, 'o');
    } else {
      log(`Protocol: ${PROTOCOL_LABELS[active]} (manual override; detected ${PROTOCOL_LABELS[detected.proto]})`, 'o');
    }
    await sleep(250);

    // Subscribe to all preferred notify/indicate characteristics (e.g. ISSC 1e4d and aca3)
    const prefNotifies = BT.chars.filter(x => x.n && PREFERRED_NOTIFY.includes(x.c.uuid));
    const notifyList = prefNotifies.length ? prefNotifies : BT.chars.filter(x => x.n).slice(0, 1);
    BT._notifies = [];
    BT.notify = null;
    for (const nt of notifyList) {
      try{
        await nt.c.startNotifications();
        const tag = shortUuid(nt.c.uuid);
        nt.c.addEventListener('characteristicvaluechanged', ev => {
          const v = new Uint8Array(ev.target.value.buffer, ev.target.value.byteOffset, ev.target.value.byteLength);
          log(`← [${tag}] ${formatNotifyPayload(v)}`, 'd');
          if (resolveProtocol() === 'yhk') logDecodedYhkReply(v);
        });
        BT._notifies.push(nt.c);
        if (!BT.notify) BT.notify = nt.c;
        log(`Subscribed notify: ${tag}`, 'd');
      }catch(e){}
    }
    $('#devName').textContent = dev.name || 'Connected';
    setConnected(true);
    log('Ready to print.', 'o');
  }catch(e){
    if (e.name === 'NotFoundError' && /cancell?ed/i.test(e.message))
      log('Device chooser dismissed.', 'w');
    else
      log('Connect failed: ' + e.message, 'e');
  }
}

export function disconnect(){
  try{ BT.device?.gatt?.disconnect(); }catch(e){}
  BT.write = null;
  BT.notify = null;
  BT._notifies = [];
  BT.activeProtocol = null;
  pendingYhkQuery = null;
  setConnected(false);
}

export function selectCharacteristic(idx){
  const w = BT._writable?.[+idx];
  if (w){
    BT.write = w.c;
    const detected = detectProtocol(BT.device?.name, w.svc);
    BT.activeProtocol = detected.proto;
    updateProtocolBadge();
    log('Write characteristic → ' + w.c.uuid, 'o');
  }
}

export async function writeBytes(bytes, onProgress, opts){
  if (!BT.write) throw new Error('not connected');
  opts = opts || {};
  const size = opts.chunkSize ? clamp(opts.chunkSize, 1, 512) : parseInt($('#mtu').value, 10);
  const delay = opts.delay != null ? opts.delay : (parseInt($('#delay').value, 10) || 0);
  const forceWithRsp = !!opts.forceWithResponse;
  const noRsp = !forceWithRsp && BT.write.properties.writeWithoutResponse;
  for (let i=0; i<bytes.length; i+=size){
    const slice = bytes.subarray(i, Math.min(i+size, bytes.length));
    let tries = 0;
    for(;;){
      try{
        if (noRsp && BT.write.writeValueWithoutResponse) await BT.write.writeValueWithoutResponse(slice);
        else if (BT.write.writeValueWithResponse)        await BT.write.writeValueWithResponse(slice);
        else                                             await BT.write.writeValue(slice);
        break;
      }catch(err){
        if (++tries > 3) throw err;
        log('retry write @' + i + ' (' + err.message + ')', 'w');
        await sleep(120);
      }
    }
    if (delay) await sleep(delay);
    if (onProgress) onProgress(Math.min(i+size, bytes.length), bytes.length);
  }
}

export const CMD = {
  reset:   () => hex('10fffe01000000000000000000000000'),
  density: d => hex('10ff1000' + String(clamp(d,0,2)).padStart(2,'0')),
  feed:    n => new Uint8Array([0x1b, 0x4a, clamp(n|0, 0, 255)]),
};

function getYhkDensity(){
  const input = $('#yhkHeat');
  if (input && input.value !== '') {
    const val = parseInt(input.value, 10);
    if (Number.isFinite(val)) return clamp(val, 15, 65);
  }
  return YHK_DENSITY[clamp(S.density|0, 0, 2)];
}

function getYhkAntiBanding(){
  const sel = $('#yhkAntiBanding');
  const val = sel ? parseInt(sel.value, 10) : 0;
  return (val === 75 || val === 66 || val === 50) ? val : 0;
}

function getYhkLowSpeed(){
  const cb = $('#yhkLowSpeed');
  return !!(cb && cb.checked);
}

const POPCOUNT8 = new Uint8Array(256);
for (let i = 1; i < 256; i++) POPCOUNT8[i] = POPCOUNT8[i >> 1] + (i & 1);

/* Optional YHK workaround: cap per-row black dot coverage with a staggered
   screen pattern only on rows exceeding maxPct (leaves text rows untouched). */
function applyAntiBandingToRow(src, dst, w, y, maxPct){
  let black = 0;
  for (let i = 0; i < src.length; i++) black += POPCOUNT8[src[i]];
  if (black * 100 <= maxPct * w) {
    dst.set(src);
    return false;
  }
  dst.set(src);
  if (maxPct === 75) {
    const phase = ((y & 1) << 1) + ((y & 2) >> 1); // 0, 2, 1, 3 stagger
    for (let x = 0; x < w; x++) {
      if (((x + phase) & 3) === 0) dst[x >> 3] &= ~(0x80 >> (x & 7));
    }
  } else if (maxPct === 66) {
    const phase = y % 3;
    for (let x = 0; x < w; x++) {
      if ((x + phase) % 3 === 0) dst[x >> 3] &= ~(0x80 >> (x & 7));
    }
  } else {
    const phase = y & 1;
    for (let x = 0; x < w; x++) {
      if (((x + phase) & 1) === 0) dst[x >> 3] &= ~(0x80 >> (x & 7));
    }
  }
  return true;
}

export const CMD_YHK = {
  reset:       () => new Uint8Array([0x1b, 0x40]),
  density:     d  => new Uint8Array([0x1d, 0x49, 0xf0, clamp(d|0, 15, 65)]),
  lowSpeed:    () => new Uint8Array([0x1d, 0x49, 0xf1, 0x1e]),
  feedLines:   n  => new Uint8Array(clamp(n|0, 0, 20)).fill(0x0a),
  status:      () => new Uint8Array([0x1e, 0x47, 0x03]),
  errorStatus: () => new Uint8Array([0x10, 0x04, 0x03]),
  paperStatus: () => new Uint8Array([0x10, 0x04, 0x04]),
};

function pxToYhkLines(px){
  const v = clamp(px|0, 0, 255);
  return v > 0 ? clamp(Math.round(v / 24), 1, 20) : 0;
}

/* YHK / WalkPrint over ISSC BLE:
   - 1D 49 F0 nn for thermal density (NO ESC @ after it: ESC @ discards the
     print buffer and resets density back to the printer default)
   - one GS v 0 command per raster row (some firmware prints only row 0 of multi-row GS v 0)
   - writeWithResponse required so packets are acknowledged and not dropped
   - 0x0A repeated for trailing feed */
async function printMonoYhk(mono, w, h, opts){
  opts = opts || {};
  const { data, bpr } = packRows(mono, w, h);
  const bar = $('#progbar');
  const writeOpts = { forceWithResponse: true, chunkSize: 180, delay: 0 };
  const heat = getYhkDensity();
  const maxPct = getYhkAntiBanding();
  const lowSpeed = getYhkLowSpeed();
  if (opts.progress !== false && bar) bar.style.width = '0%';

  if (lowSpeed) {
    await writeBytes(CMD_YHK.lowSpeed(), null, writeOpts);
    await sleep(40);
  }
  await writeBytes(CMD_YHK.density(heat), null, writeOpts);
  await sleep(60);

  const pkt = new Uint8Array(8 + bpr);
  pkt.set([0x1d, 0x76, 0x30, 0x00, bpr & 0xff, (bpr >> 8) & 0xff, 0x01, 0x00], 0);
  const rowDst = pkt.subarray(8);
  let thinned = 0;
  for (let y = 0; y < h; y++) {
    const rowSrc = data.subarray(y * bpr, (y + 1) * bpr);
    if (maxPct > 0) {
      if (applyAntiBandingToRow(rowSrc, rowDst, w, y, maxPct)) thinned++;
    } else {
      rowDst.set(rowSrc);
    }
    await writeBytes(pkt, null, writeOpts);
    if (opts.progress !== false && bar && (y % 4 === 0 || y + 1 >= h)) {
      bar.style.width = Math.round(((y + 1) / h) * 100) + '%';
    }
  }
  if (maxPct > 0 && thinned > 0) {
    log(`YHK anti-banding ${maxPct}%: thinned ${thinned}/${h} dense rows.`, 'd');
  }

  if (opts.feed !== false) {
    const lines = pxToYhkLines(parseInt($('#feed').value, 10) || 0);
    if (lines > 0) await writeBytes(CMD_YHK.feedLines(lines), null, writeOpts);
  }
  await sleep(800);
  if (opts.progress !== false && bar) {
    bar.style.width = '100%';
    setTimeout(() => { if (bar) bar.style.width = '0%'; }, 900);
  }
}

export async function printMono(mono, w, h, opts){
  if (resolveProtocol() === 'yhk') {
    await printMonoYhk(mono, w, h, opts);
    return;
  }
  opts = opts || {};
  const { data, bpr } = packRows(mono, w, h);
  const rowsPer = clamp(parseInt($('#chunkRows').value,10) || 48, 1, 255);
  const byRow   = $('#txMode').value === 'rows';
  const bar = $('#progbar');
  if (opts.progress !== false && bar) bar.style.width = '0%';

  await writeBytes(CMD.density(S.density));
  await sleep(30);

  for (let y=0; y<h; y+=rowsPer){
    const rows = Math.min(rowsPer, h-y);
    await writeBytes(CMD.reset());
    await sleep(20);
    await writeBytes(new Uint8Array(
      [0x1d,0x76,0x30,0x00, bpr & 0xff, (bpr>>8)&0xff, rows & 0xff, (rows>>8)&0xff]));
    if (byRow){
      for (let r=0; r<rows; r++)
        await writeBytes(data.subarray((y+r)*bpr, (y+r+1)*bpr));
    } else {
      await writeBytes(data.subarray(y*bpr, (y+rows)*bpr));
    }
    if (opts.progress !== false && bar) bar.style.width = Math.round((y+rows)/h*100) + '%';
  }

  if (opts.feed !== false){
    const f = clamp(parseInt($('#feed').value,10)||0, 0, 255);
    if (f) await writeBytes(CMD.feed(f));
  }
  if (opts.progress !== false && bar){
    bar.style.width = '100%';
    setTimeout(() => { if (bar) bar.style.width = '0%'; }, 900);
  }
}

export async function sendLabel(text){
  const W = S.width, H = 44;
  const ctx = blankCtx(W, H);
  ctx.fillStyle = '#000';
  ctx.font = '700 26px ui-monospace, monospace';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 4, H/2);
  await printMono(toMono(lumFrom(ctx,W,H), W, H, 'threshold', 160), W, H,
                  {feed:false, progress:false});
}

export async function probeChars(){
  const all = BT._writable || [];
  const list = all.filter(x => !GENERIC_SERVICES.has(x.svc));
  const skipped = all.length - list.length;
  if (!list.length){ log('No non-generic writable characteristics to probe.', 'w'); return; }
  const saved = BT.write;
  const btn = $('#btnProbe');
  if (btn) btn.disabled = true;
  log(`Probing ${list.length} characteristics (${PROTOCOL_LABELS[resolveProtocol()]})${skipped ? `, skipped ${skipped} generic` : ''}. Watch the paper.`);
  for (let i=0; i<list.length; i++){
    const idx = all.indexOf(list[i]);
    const tag = `#${idx} ${shortUuid(list[i].svc)}/${shortUuid(list[i].c.uuid)}`;
    BT.write = list[i].c;
    log('  → ' + tag);
    try { await sendLabel(tag); await sleep(400); }
    catch(e){ log('    write rejected: ' + e.message, 'w'); }
  }
  BT.write = saved;
  try {
    if (resolveProtocol() === 'yhk') {
      await writeBytes(CMD_YHK.feedLines(3), null, { forceWithResponse: true, chunkSize: 180, delay: 0 });
    } else {
      await writeBytes(CMD.feed(70));
    }
  } catch(e){}
  log('Probe done.', 'o');
  if (btn) btn.disabled = false;
}

export async function doPrint(){
  const {mono, w, h} = compose();
  if (!h || !S.els.length){ log('Nothing to print.', 'w'); return; }
  const btn = $('#btnPrint');
  if (btn) btn.disabled = true;
  let extra = '';
  if (resolveProtocol() === 'yhk') {
    const parts = [`heat=${getYhkDensity()}`];
    const ab = getYhkAntiBanding();
    if (ab) parts.push(`anti-band=${ab}%`);
    if (getYhkLowSpeed()) parts.push('low-speed');
    extra = ', ' + parts.join(', ');
  }
  log(`Printing ${w}×${h} via ${PROTOCOL_LABELS[resolveProtocol()]} (${(Math.ceil(w/8)*h/1024).toFixed(1)} KiB${extra})…`);
  try{
    await printMono(mono, w, h);
    log('Print finished.', 'o');
  }catch(e){ log('Print failed: ' + e.message, 'e'); }
  if (btn) btn.disabled = false;
}

export async function doTest(){
  const W = S.width, H = 130;
  const ctx = blankCtx(W, H);
  ctx.fillStyle = '#000';
  ctx.fillRect(0,0,W,4);
  ctx.font = '700 30px sans-serif'; ctx.textBaseline = 'top';
  ctx.fillText('TEST STRIP', 6, 12);
  ctx.font = '18px sans-serif';
  let protoTag = PROTOCOL_LABELS[resolveProtocol()];
  if (resolveProtocol() === 'yhk') {
    const parts = [`heat ${getYhkDensity()}`];
    const ab = getYhkAntiBanding();
    if (ab) parts.push(`AB ${ab}%`);
    if (getYhkLowSpeed()) parts.push('low speed');
    protoTag = `${PROTOCOL_LABELS.yhk} · ${parts.join(' · ')}`;
  }
  ctx.fillText(`${W} dots · ${protoTag}`, 6, 50);
  for (let x=0;x<W;x++){
    const v = Math.round(255 * x/(W-1));
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(x, 76, 1, 26);
  }
  ctx.fillStyle = '#000';
  for (let x=0;x<W;x+=2) ctx.fillRect(x, 108, 1, 8);
  ctx.fillRect(0, H-4, W, 4);
  const lum  = lumFrom(ctx, W, H);
  const mono = toMono(lum, W, H, 'floyd', 128);
  const btn = $('#btnTest');
  if (btn) btn.disabled = true;
  try{ await printMono(mono, W, H); log(`Test strip sent (${protoTag}).`, 'o'); }
  catch(e){ log('Test failed: ' + e.message, 'e'); }
  if (btn) btn.disabled = false;
}

export async function feedPaper(){
  try{
    const px = clamp(parseInt($('#feed').value,10)||60, 1, 255);
    if (resolveProtocol() === 'yhk') {
      const lines = Math.max(1, pxToYhkLines(px));
      await writeBytes(CMD_YHK.feedLines(lines), null, { forceWithResponse: true, chunkSize: 180, delay: 0 });
      log(`Fed paper (${lines} line${lines === 1 ? '' : 's'}).`);
    } else {
      await writeBytes(CMD.feed(px));
      log('Fed paper.');
    }
  }catch(e){ log('Feed failed: ' + e.message, 'e'); }
}

export async function resetPrinter(){
  try{
    if (resolveProtocol() === 'yhk') {
      await writeBytes(CMD_YHK.reset(), null, { forceWithResponse: true, chunkSize: 180, delay: 0 });
    } else {
      await writeBytes(CMD.reset());
    }
    log(`Reset sent (${PROTOCOL_LABELS[resolveProtocol()]}).`);
  }catch(e){ log('Reset failed: ' + e.message, 'e'); }
}

export async function queryStatus(){
  if (resolveProtocol() !== 'yhk') {
    log('Status query is only available for the YHK / WalkPrint protocol.', 'w');
    return;
  }
  const writeOpts = { forceWithResponse: true, chunkSize: 180, delay: 0 };
  try{
    log('Querying YHK status (version/battery, error, paper)…', 'd');
    pendingYhkQuery = 'info';
    await writeBytes(CMD_YHK.status(), null, writeOpts);
    await sleep(250);
    pendingYhkQuery = 'error';
    await writeBytes(CMD_YHK.errorStatus(), null, writeOpts);
    await sleep(250);
    pendingYhkQuery = 'paper';
    await writeBytes(CMD_YHK.paperStatus(), null, writeOpts);
    await sleep(400);
    pendingYhkQuery = null;
  }catch(e){
    pendingYhkQuery = null;
    log('Status query failed: ' + e.message, 'e');
  }
}
