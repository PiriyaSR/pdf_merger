'use strict';
/* PDF Merger: everything happens in this browser tab. Nothing is uploaded or stored. */
const { PDFDocument, StandardFonts, degrees, rgb } = PDFLib;
const $ = id => document.getElementById(id);
const COLORS = ['#1f5fd1', '#c2410c', '#15803d', '#7e22ce', '#be123c', '#0e7490', '#a16207'];

const sources = new Map();   // id -> loaded file
let order = [];              // file ids, in list order
let pages = [];              // output order: {key, src, index, on, rot}
let history = [];
let mode = 'files';
let nextId = 1;
let session = 0;             // goes up on "Clear all"

/* ---------- small helpers ---------- */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
function button(label, title, onClick) {
  return el('button', { type: 'button', className: 'small', textContent: label, title, ariaLabel: title, onclick: onClick });
}
let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 7000);
}
const snapshot = () => ({ order: [...order], pages: pages.map(p => ({ ...p })) });
function remember() {
  history.push(snapshot());
  if (history.length > 50) history.shift();
}
function move(array, from, to) {
  array.splice(to, 0, array.splice(from, 1)[0]);
}

/* ---------- loading files ---------- */
async function imageToPdf(file) {
  // Drawing on a canvas applies the phone camera's rotation setting.
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, 3500 / Math.max(bitmap.width, bitmap.height));
  const canvas = el('canvas', { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
  const isPng = /\.png$/i.test(file.name) || file.type === 'image/png';
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise(done => canvas.toBlob(done, isPng ? 'image/png' : 'image/jpeg', 0.92));
  const doc = await PDFDocument.create();
  const bytes = await blob.arrayBuffer();
  const image = await (isPng ? doc.embedPng(bytes) : doc.embedJpg(bytes));
  const size = image.width > image.height ? [841.89, 595.28] : [595.28, 841.89];  // A4
  const page = doc.addPage(size);
  const fit = Math.min((size[0] - 40) / image.width, (size[1] - 40) / image.height);
  const w = image.width * fit, h = image.height * fit;
  page.drawImage(image, { x: (size[0] - w) / 2, y: (size[1] - h) / 2, width: w, height: h });
  return doc.save();
}

async function readPdf(file) {
  let bytes = new Uint8Array(await file.arrayBuffer());
  const signed = new TextDecoder('latin1').decode(bytes).includes('/ByteRange');
  let doc = await PDFDocument.load(bytes);   // throws for encrypted files
  // Flatten filled forms so the typed values survive merging.
  try {
    const form = doc.getForm();
    if (form.getFields().length) {
      form.flatten();
      bytes = await doc.save();
      doc = await PDFDocument.load(bytes);
    }
  } catch (error) {
    doc = await PDFDocument.load(bytes);
    toast(`${file.name}: form fields could not be locked in. Check them in the preview.`);
  }
  return { bytes, doc, signed };
}

async function addFiles(fileList) {
  const files = [...fileList];
  const problems = [];
  const started = session;
  let before = null;
  for (const file of files) {
    $('status').textContent = `Reading ${file.name}…`;
    try {
      const isImage = /\.(jpe?g|png)$/i.test(file.name);
      if (!isImage && !/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
        problems.push(`${file.name}: only PDF, JPG and PNG are supported.`);
        continue;
      }
      const data = isImage
        ? await readPdf({ name: file.name, arrayBuffer: async () => (await imageToPdf(file)).slice().buffer })
        : await readPdf(file);
      const view = await pdfjsLib.getDocument({ data: data.bytes.slice(), isEvalSupported: false }).promise;
      if (started !== session) return;
      const id = nextId++;
      sources.set(id, { id, name: file.name, doc: data.doc, view, signed: data.signed, thumbs: [], color: COLORS[(id - 1) % COLORS.length] });
      before = before || snapshot();
      order.push(id);
      for (let i = 0; i < data.doc.getPageCount(); i++) {
        pages.push({ key: `${id}:${i}`, src: id, index: i, on: true, rot: 0 });
      }
    } catch (error) {
      console.warn(error);
      problems.push(/encrypt|password/i.test(`${error.name} ${error.message}`)
        ? `${file.name}: password-protected or restricted. Open it, use Print → Save as PDF, then add that copy.`
        : `${file.name}: could not be read. It may be damaged.`);
    }
  }
  $('status').textContent = '';
  if (before) { history.push(before); changed(); }
  if (problems.length) toast(problems.join('\n'));
}

/* ---------- page ranges ---------- */
function parseRange(text, max) {
  const wanted = new Set();
  const value = text.trim().toLowerCase();
  if (value === '' || value === 'all') {
    for (let i = 0; i < max; i++) wanted.add(i);
    return wanted;
  }
  if (value === 'none') return wanted;
  for (const part of value.split(',')) {
    const match = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!match) return null;
    const a = Number(match[1]), b = Number(match[2] || match[1]);
    if (a < 1 || b < a || b > max) return null;
    for (let i = a; i <= b; i++) wanted.add(i - 1);
  }
  return wanted;
}
function formatRange(id) {
  const all = pages.filter(p => p.src === id);
  const on = all.filter(p => p.on).map(p => p.index + 1).sort((a, b) => a - b);
  if (!on.length) return 'none';
  if (on.length === all.length) return 'all';
  const parts = [];
  for (let i = 0; i < on.length; i++) {
    let j = i;
    while (on[j + 1] === on[j] + 1) j++;
    parts.push(i === j ? `${on[i]}` : `${on[i]}-${on[j]}`);
    i = j;
  }
  return parts.join(', ');
}

/* ---------- side panel ---------- */
function moveFile(from, to) {
  if (to < 0 || to >= order.length || from === to) return;
  remember();
  move(order, from, to);
  pages = order.flatMap(id => pages.filter(p => p.src === id));  // keep each file together
  changed();
}
function movePage(from, to) {
  if (to < 0 || to >= pages.length || from === to) return;
  remember();
  move(pages, from, to);
  changed();
}
let dragFrom = null;
function draggable(node, i, mover) {
  node.draggable = true;
  node.ondragstart = e => { dragFrom = i; e.dataTransfer.setData('text/plain', String(i)); };
  node.ondragend = () => { dragFrom = null; };
  node.ondragover = e => { if (dragFrom !== null) { e.preventDefault(); node.classList.add('dragover'); } };
  node.ondragleave = () => node.classList.remove('dragover');
  node.ondrop = e => {
    if (dragFrom === null) return;
    e.preventDefault();
    mover(dragFrom, i);
  };
}

function fileItem(id, i) {
  const source = sources.get(id);
  const own = pages.filter(p => p.src === id);
  const range = el('input', { type: 'text', value: formatRange(id), ariaLabel: `Pages to keep from ${source.name}` });
  range.onchange = () => {
    const wanted = parseRange(range.value, own.length);
    if (!wanted) {
      range.classList.add('bad');
      toast(`Use page numbers from 1 to ${own.length}, like 1-3, 5. Or type all or none.`);
      return;
    }
    remember();
    own.forEach(p => { p.on = wanted.has(p.index); });
    changed();
  };
  range.onfocus = () => { node.draggable = false; };
  range.onblur = () => { node.draggable = true; };
  const node = el('li', { className: 'item file' },
    el('div', { className: 'top' },
      el('span', { className: 'name', textContent: source.name, title: source.name }),
      button('▲', 'Move up', () => moveFile(i, i - 1)),
      button('▼', 'Move down', () => moveFile(i, i + 1)),
      button('✕', 'Remove file', () => {
        remember();
        order = order.filter(x => x !== id);
        pages = pages.filter(p => p.src !== id);
        changed();
      })),
    el('div', { className: 'meta', textContent: `${own.filter(p => p.on).length} of ${own.length} pages selected` }),
    range);
  if (source.signed) node.append(el('div', { className: 'warn', textContent: 'Digitally signed: the signature will not stay valid after merging. Keep the original.' }));
  node.style.borderLeftColor = source.color;
  draggable(node, i, moveFile);
  return node;
}

// Thumbnails are drawn one at a time, only when scrolled into view.
let thumbQueue = Promise.resolve();
const thumbWatcher = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    thumbWatcher.unobserve(entry.target);
    const { src, index } = entry.target.page;
    const source = sources.get(src);
    thumbQueue = thumbQueue.then(async () => {
      if (!source) return;
      if (!source.thumbs[index]) {
        const page = await source.view.getPage(index + 1);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: 220 / Math.max(base.width, base.height) });
        const canvas = el('canvas', { width: viewport.width, height: viewport.height });
        await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
        source.thumbs[index] = canvas.toDataURL();
      }
      entry.target.querySelector('img').src = source.thumbs[index];
    }).catch(console.warn);
  }
});

function pageItem(p, i) {
  const source = sources.get(p.src);
  const image = el('img', { alt: `${source.name} page ${p.index + 1}`, draggable: false });
  image.style.transform = `rotate(${p.rot}deg)`;
  const thumb = el('div', { className: 'thumb' }, image);
  thumb.page = p;
  const check = el('input', { type: 'checkbox', checked: p.on, title: 'Include this page', ariaLabel: 'Include this page' });
  check.onchange = () => { remember(); p.on = check.checked; changed(); };
  const node = el('li', { className: `item page${p.on ? '' : ' off'}`, title: `${source.name}, page ${p.index + 1}` },
    thumb,
    el('div', { className: 'cap', textContent: `p${p.index + 1} · ${source.name}` }),
    el('div', { className: 'actions' },
      check,
      button('◀', 'Move earlier', () => movePage(i, i - 1)),
      button('⟳', 'Rotate', () => { remember(); p.rot = (p.rot + 90) % 360; changed(); }),
      button('▶', 'Move later', () => movePage(i, i + 1))));
  node.style.borderTopColor = source.color;
  draggable(node, i, movePage);
  thumbWatcher.observe(thumb);
  return node;
}

function render() {
  const scroll = document.querySelector('aside').scrollTop;
  thumbWatcher.disconnect();
  $('list').className = mode === 'pages' ? 'grid' : '';
  $('list').replaceChildren(...(mode === 'files' ? order.map(fileItem) : pages.map(pageItem)));
  document.querySelector('aside').scrollTop = scroll;
  $('tabFiles').classList.toggle('active', mode === 'files');
  $('tabPages').classList.toggle('active', mode === 'pages');
  $('undo').disabled = !history.length;
  $('clear').disabled = !order.length && !history.length;
  const mixed = pages.some((p, i) => i && p.src !== pages[i - 1].src && pages.slice(0, i - 1).some(q => q.src === p.src));
  $('hint').textContent = !order.length ? ''
    : mode === 'pages' ? 'Drag pages (or use ◀ ▶) to set the order. Untick to leave a page out. ⟳ rotates.'
    : 'Drag files to reorder. Type pages to keep, like 1-3, 5.' + (mixed ? ' Pages are mixed right now: moving a file will group them by file again.' : '');
}

function changed() {
  render();
  schedulePreview();
}

/* ---------- building the merged PDF ---------- */
// Converts a position on the page as you see it into PDF coordinates.
function place(box, rot, x, y) {
  const { width: w, height: h } = box;
  const [px, py] = rot === 90 ? [w - y, x] : rot === 180 ? [w - x, h - y] : rot === 270 ? [y, h - x] : [x, y];
  return { x: box.x + px, y: box.y + py };
}

function readOptions() {
  return {
    numbers: $('numbers').checked,
    position: $('numPos').value,
    start: parseInt($('numStart').value, 10) || 0,
    watermark: $('watermark').value.trim(),
    opacity: Number($('opacity').value) / 100
  };
}

async function build(selected, options) {
  const out = await PDFDocument.create();
  const copies = new Map();
  for (const id of new Set(selected.map(p => p.src))) {
    const wanted = selected.filter(p => p.src === id);
    const copied = await out.copyPages(sources.get(id).doc, wanted.map(p => p.index));
    wanted.forEach((p, i) => copies.set(p.key, copied[i]));
  }
  const font = await out.embedFont(StandardFonts.Helvetica);
  const bold = await out.embedFont(StandardFonts.HelveticaBold);
  let watermark = options.watermark;
  if (watermark) {
    try { bold.encodeText(watermark); }
    catch { toast('Watermark supports English letters, numbers and common symbols only (₹ is not supported).'); watermark = ''; }
  }
  selected.forEach((p, i) => {
    const page = out.addPage(copies.get(p.key));
    const rot = (((page.getRotation().angle + p.rot) % 360) + 360) % 360;
    page.setRotation(degrees(rot));
    const box = page.getCropBox();
    const sideways = rot === 90 || rot === 270;
    const width = sideways ? box.height : box.width;
    const height = sideways ? box.width : box.height;
    if (watermark) {
      const size = Math.min(110, (Math.min(width, height) * 1.1) / bold.widthOfTextAtSize(watermark, 1));
      const half = bold.widthOfTextAtSize(watermark, size) / 2, lift = size * 0.36, c = Math.SQRT1_2;
      const at = place(box, rot, width / 2 - half * c + lift * c, height / 2 - half * c - lift * c);
      page.drawText(watermark, { ...at, size, font: bold, rotate: degrees(rot + 45), color: rgb(0.45, 0.45, 0.45), opacity: options.opacity });
    }
    if (options.numbers) {
      const label = String(options.start + i), size = 10, textWidth = font.widthOfTextAtSize(label, size);
      const x = options.position === 'left' ? 30 : options.position === 'right' ? width - 30 - textWidth : (width - textWidth) / 2;
      page.drawText(label, { ...place(box, rot, x, 18), size, font, rotate: degrees(rot), color: rgb(0, 0, 0) });
    }
  });
  return out.save();
}

/* ---------- preview ---------- */
let version = 0;
let result = null;          // the bytes shown in the preview; also what gets downloaded
let previewTimer;
let previewView = null;
let previewWatcher = null;

function emptyPreview(text) {
  $('preview').replaceChildren(el('p', { className: 'empty', textContent: text }));
}

function schedulePreview() {
  version++;
  result = null;
  $('download').disabled = true;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(showPreview, 350);
}

async function showPreview() {
  const mine = version;
  const selected = pages.filter(p => p.on).map(p => ({ ...p }));
  if (!selected.length) {
    previewWatcher?.disconnect();
    emptyPreview(order.length ? 'No pages selected.' : 'Your merged PDF will appear here.');
    $('status').textContent = '';
    return;
  }
  $('status').textContent = 'Preparing preview…';
  try {
    const bytes = await build(selected, readOptions());
    if (mine !== version) return;
    const view = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
    if (mine !== version) return view.destroy();
    const sheets = [], nodes = [];
    for (let n = 1; n <= view.numPages; n++) {
      const viewport = (await view.getPage(n)).getViewport({ scale: 1 });
      const sheet = el('div', { className: 'sheet' });
      sheet.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
      sheet.number = n;
      sheets.push(sheet);
      nodes.push(sheet, el('div', { className: 'num', textContent: `Page ${n} of ${view.numPages}` }));
    }
    if (mine !== version) return view.destroy();
    const scroll = $('preview').scrollTop;
    previewWatcher?.disconnect();
    previewView?.destroy();
    previewView = view;
    $('preview').replaceChildren(...nodes);
    $('preview').scrollTop = scroll;
    // Only pages near the screen are drawn, to save memory.
    previewWatcher = new IntersectionObserver(entries => entries.forEach(async entry => {
      const sheet = entry.target;
      if (!entry.isIntersecting) { sheet.replaceChildren(); return; }
      if (sheet.firstChild) return;
      const canvas = el('canvas');
      sheet.append(canvas);
      try {
        const page = await view.getPage(sheet.number);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: (sheet.clientWidth / base.width) * Math.min(devicePixelRatio, 2) });
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      } catch (error) { if (view === previewView) console.warn(error); }
    }), { root: $('preview'), rootMargin: '600px' });
    sheets.forEach(sheet => previewWatcher.observe(sheet));
    result = bytes;
    $('download').disabled = false;
    $('status').textContent = `${selected.length} page${selected.length > 1 ? 's' : ''} · ${(bytes.length / 1048576).toFixed(2)} MB`;
  } catch (error) {
    console.warn(error);
    if (mine !== version) return;
    previewWatcher?.disconnect();
    emptyPreview('Could not build the PDF. Remove the last file you added and try again.');
    $('status').textContent = '';
  }
}

/* ---------- events ---------- */
$('fileInput').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
$('drop').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('fileInput').click(); } };
// Accept files dropped anywhere, and never let the browser open a dropped file.
window.addEventListener('dragover', e => {
  if (!e.dataTransfer.types.includes('Files')) return;
  e.preventDefault();
  $('drop').classList.add('over');
});
window.addEventListener('dragleave', e => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
window.addEventListener('drop', e => {
  $('drop').classList.remove('over');
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  addFiles(e.dataTransfer.files);
});
$('tabFiles').onclick = () => { mode = 'files'; render(); };
$('tabPages').onclick = () => { mode = 'pages'; render(); };
$('undo').onclick = () => {
  const last = history.pop();
  if (!last) return;
  ({ order, pages } = last);
  changed();
};
$('clear').onclick = () => {
  if (!confirm('Remove all files?')) return;
  session++;
  sources.forEach(s => s.view.destroy());
  sources.clear();
  order = []; pages = []; history = [];
  changed();
};
['numbers', 'numPos', 'numStart', 'watermark', 'opacity'].forEach(id => $(id).addEventListener('input', schedulePreview));
$('download').onclick = () => {
  if (!result) return;
  const name = $('outName').value.replace(/[\\/:*?"<>|]/g, '').replace(/\.pdf$/i, '').trim() || 'merged';
  const url = URL.createObjectURL(new Blob([result], { type: 'application/pdf' }));
  el('a', { href: url, download: `${name}.pdf` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
};
window.addEventListener('beforeunload', e => { if (order.length) e.preventDefault(); });

emptyPreview('Your merged PDF will appear here.');
