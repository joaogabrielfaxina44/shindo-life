/* Shindo Spin Monitor — JS puro, sem build. */
'use strict';

/* ============ 1. BASE DE DADOS ============ */
const B = (tier, list) => list.map(([name, note]) => ({ name, tier, note }));
const BLOODLINES = [
  ...B('S+', [
    ['Shado', 'PvE / Derrete Bosses'], ['Apollo-Sand', 'PvE / Melhor combo com Shado'],
    ['Xeno-Dokei', 'PvE / Farm em área'], ['Xeno-Azure', 'PvE / Farm em área'],
    ['Emerald', 'PvE / Dano contínuo em Bosses'], ['RELL', 'Ultra Rara / Meta Absoluto'],
    ['Code-Gaiden', 'PvP & Geral / Limited'], ['Aizden', 'PvP & Farm / Muito forte'],
    ['Aizden-Inverse', 'PvP & Farm / Limited'], ['Indra-Akuma', 'PvP & Mobilidade'],
    ['Indra-Akuma-Purple', 'PvP & Mobilidade / Limited'], ['Shindai-Rengoku', 'PvP & PvE / Limited'],
    ['Shindai-Rengoku-Yang', 'PvP & PvE / Limited'], ['Raion-Gaiden', 'PvP / Combos fortes'],
    ['Sengoku-Gaiden', 'PvP / Meta'], ['Borumaki-Gaiden', 'PvP / Meta'],
    ['Minakaze', 'PvP / Velocidade absurda'], ['Minakaze-Azure', 'PvP / Limited'],
    ['Minakaze-Ruby', 'PvP / Limited'], ['Getsuga', 'PvP & Farm'],
    ['Getsuga-Black', 'PvP & Farm / Limited'], ['Tetsuo-Kaijin', 'PvP / Dano massivo'],
    ['Ashura-Shizen', 'PvP & Bosses'], ['Ashura-Ruby', 'PvP & Bosses / Limited'],
  ]),
  ...B('A', [
    ['Bankai-Akuma', 'PvP & Stun'], ['Bankai-Inferno', 'PvP & Stun / Limited'],
    ['Shiver-Akuma', 'Farm & Mobilidade'], ['Shiver-Ragnarok', 'PvP / Limited'],
    ['Ray-Kerada', 'PvP / Combos'], ['Ray-Kerada-Yang', 'PvP / Limited'],
    ['Bruce-Kenichi', 'Taijutsu / Combos'], ['Snakeman', 'PvP / Stun'],
    ['SnakeMan-Platinum', 'PvP / Limited'], ['Eastwood-Korashi', 'PvP / Distância'],
    ['Kamaki-Akuma', 'PvP & Farm'], ['Kamaki-Inferno', 'PvP & Farm / Limited'],
    ['Deva-Rengoku', 'PvP & Área'], ['Deva-Sengoku', 'PvP & Área'],
    ['Ragnar', 'PvP / Forte'], ['Doku-Tengoku', 'PvP / Dano'],
    ['Rykan-Shizen', 'PvP & PvE'], ['Kagoku', 'PvP / Versátil'],
    ['Kagoku-Platinum', 'PvP / Limited'],
  ]),
  ...['Mud','Wood','Crystal','Ice','Explosion','Nature','Steam','Smoke','Sand','Boil','Clay','Ink',
      'Paper','Bubble','Bolt','Chalk','Kenichi','Akuma','Jokei','Senko','Renshiki']
    .map(name => ({ name, tier: 'COMMON', note: 'Comum' })),
];
// Forma normalizada de cada nome (minúsculo, sem hífen/símbolos/espaços)
const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
BLOODLINES.forEach(b => { b.key = norm(b.name); });

/* ============ 2. LEVENSHTEIN / MATCH ============ */
function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}
const similarity = (a, b) => 1 - levenshtein(a, b) / Math.max(a.length, b.length, 1);
// Limiar: 80% para nomes curtos (<=5 letras), 75% para os demais
const threshold = b => (b.key.length <= 5 ? 0.80 : 0.75);

/** Procura a melhor Bloodline para um texto. Candidatos: texto inteiro, palavras e pares de palavras. */
function findMatch(raw) {
  const words = raw.split(/\s+/).filter(Boolean);
  const cands = new Set([norm(raw)]);
  words.forEach((w, i) => {
    cands.add(norm(w));
    if (words[i + 1]) cands.add(norm(w + words[i + 1]));
    if (words[i + 1] && words[i + 2]) cands.add(norm(w + words[i + 1] + words[i + 2]));
  });
  let best = null;
  for (const c of cands) {
    if (c.length < 3) continue;
    for (const b of BLOODLINES) {
      const s = similarity(c, b.key);
      if (s >= threshold(b) && (!best || s > best.score)) best = { bloodline: b, score: s };
    }
  }
  return best; // null se não reconhecida
}

/* ============ 3. ÁUDIO ============ */
let audioCtx = null, muted = false;
function getCtx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}
function tone(freq, start, dur, type = 'sine', vol = 0.25) {
  const ctx = getCtx(), o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type; o.frequency.value = freq;
  const t = ctx.currentTime + start;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(ctx.destination);
  o.start(t); o.stop(t + dur + 0.02);
}
function playSound(tier) {
  if (muted) return;
  if (tier === 'S+') { tone(880, 0, .12, 'square'); tone(1175, .13, .12, 'square'); tone(1568, .26, .25, 'square'); }
  else if (tier === 'A') { tone(660, 0, .18); tone(880, .2, .25); }
}

/* ============ 4. ELEMENTOS ============ */
const $ = id => document.getElementById(id);
const video = $('video'), overlay = $('overlay'), octx = overlay.getContext('2d');
const preview = $('preview'), pctx = preview.getContext('2d');
const work = document.createElement('canvas'), wctx = work.getContext('2d', { willReadFrequently: true });

let stream = null, roi = null, monitoring = false, worker = null, workerReady = false;
let loopTimer = null, lastKey = null;
const history = [];
const ROI_KEY = 'shindoSpinROI';

/* ============ 5. CAPTURA ============ */
async function selectWindow() {
  try {
    stopStream();
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { cursor: 'never' }, audio: false });
    video.srcObject = stream;
    $('placeholder').style.display = 'none';
    $('btnToggle').disabled = false;
    // Usuário clicou em "Parar compartilhamento" no navegador
    stream.getVideoTracks()[0].onended = resetUI;
    setStatus('neutral', 'Selecione a área do nome', '—', 'Arraste sobre o vídeo para desenhar a caixa.');
    video.onloadedmetadata = resizeOverlay;
    drawOverlay();
  } catch (e) {
    console.warn('Captura cancelada ou indisponível:', e);
  }
}
function stopStream() {
  if (stream) { stream.getTracks().forEach(t => { t.onended = null; t.stop(); }); stream = null; }
  video.srcObject = null;
}
function resetUI() {
  stopMonitoring();
  stopStream();
  $('placeholder').style.display = '';
  $('btnToggle').disabled = true;
  lastKey = null;
  setStatus('neutral', 'Aguardando captura...', '—', '');
  drawOverlay();
}

/* ============ 6. ROI (mapeamento com object-fit: contain) ============ */
function resizeOverlay() {
  const r = overlay.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  overlay.width = Math.round(r.width * dpr);
  overlay.height = Math.round(r.height * dpr);
  drawOverlay();
}
/** Retângulo (em px CSS) onde o vídeo realmente aparece dentro do elemento, descontando letterbox. */
function videoRect() {
  const r = overlay.getBoundingClientRect();
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return { x: 0, y: 0, w: r.width, h: r.height, valid: false };
  const scale = Math.min(r.width / vw, r.height / vh);
  const w = vw * scale, h = vh * scale;
  return { x: (r.width - w) / 2, y: (r.height - h) / 2, w, h, valid: true };
}
const clamp01 = v => Math.min(1, Math.max(0, v));
/** Evento do mouse -> coordenada proporcional 0..1 relativa ao vídeo */
function toNorm(e) {
  const r = overlay.getBoundingClientRect(), vr = videoRect();
  return { x: clamp01((e.clientX - r.left - vr.x) / vr.w), y: clamp01((e.clientY - r.top - vr.y) / vr.h) };
}
function drawOverlay() {
  const dpr = window.devicePixelRatio || 1;
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  octx.clearRect(0, 0, overlay.width, overlay.height);
  if (!roi) return;
  const vr = videoRect();
  octx.strokeStyle = '#ff2d2d'; octx.lineWidth = 2; octx.setLineDash([6, 4]);
  octx.fillStyle = 'rgba(255,45,45,.12)';
  const x = vr.x + roi.x * vr.w, y = vr.y + roi.y * vr.h, w = roi.w * vr.w, h = roi.h * vr.h;
  octx.fillRect(x, y, w, h); octx.strokeRect(x, y, w, h);
}
let dragStart = null;
overlay.addEventListener('pointerdown', e => {
  if (!video.videoWidth) return;
  overlay.setPointerCapture(e.pointerId);
  dragStart = toNorm(e);
});
overlay.addEventListener('pointermove', e => {
  if (!dragStart) return;
  const p = toNorm(e);
  roi = { x: Math.min(dragStart.x, p.x), y: Math.min(dragStart.y, p.y), w: Math.abs(p.x - dragStart.x), h: Math.abs(p.y - dragStart.y) };
  drawOverlay();
});
const endDrag = () => {
  if (!dragStart) return;
  dragStart = null;
  if (roi && (roi.w < 0.005 || roi.h < 0.005)) roi = null; // clique sem arrastar
  if (roi) localStorage.setItem(ROI_KEY, JSON.stringify(roi));
  drawOverlay();
};
overlay.addEventListener('pointerup', endDrag);
overlay.addEventListener('pointercancel', endDrag);
window.addEventListener('resize', resizeOverlay);
new ResizeObserver(resizeOverlay).observe(overlay);

function loadROI() {
  try {
    const r = JSON.parse(localStorage.getItem(ROI_KEY));
    if (r && [r.x, r.y, r.w, r.h].every(Number.isFinite)) roi = r;
  } catch (_) { /* ignora */ }
}

/* ============ 7. PRÉ-PROCESSAMENTO ============ */
/** Recorta o ROI do vídeo, amplia 2x, cinza + threshold + inversão. Retorna o canvas oculto ou null. */
function preprocess() {
  if (!roi || !video.videoWidth) return null;
  const sx = roi.x * video.videoWidth, sy = roi.y * video.videoHeight;
  const sw = Math.max(1, roi.w * video.videoWidth), sh = Math.max(1, roi.h * video.videoHeight);
  work.width = Math.round(sw * 2); work.height = Math.round(sh * 2);
  wctx.drawImage(video, sx, sy, sw, sh, 0, 0, work.width, work.height);
  const img = wctx.getImageData(0, 0, work.width, work.height), d = img.data;
  const thr = +$('threshold').value, inv = $('invert').checked;
  for (let i = 0; i < d.length; i += 4) {
    const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    let v = g >= thr ? 255 : 0;   // binarização
    if (inv) v = 255 - v;         // texto claro/fundo escuro -> texto preto/fundo branco
    d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
  }
  wctx.putImageData(img, 0, 0);
  // Prévia
  const ratio = work.width / work.height;
  preview.width = 300; preview.height = Math.max(1, Math.round(300 / ratio));
  pctx.drawImage(work, 0, 0, preview.width, preview.height);
  return work;
}

/* ============ 8. OCR ============ */
async function initOCR() {
  if (typeof Tesseract === 'undefined') { $('ocrState').textContent = 'falha ao carregar Tesseract (offline?)'; return; }
  try {
    worker = await Tesseract.createWorker('eng');   // criado UMA vez e reutilizado
    await worker.setParameters({
      tessedit_char_whitelist: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 -',
      tessedit_pageseg_mode: '7', // linha única
    });
    workerReady = true;
    $('ocrState').textContent = 'pronto';
  } catch (e) {
    console.error(e); $('ocrState').textContent = 'erro ao iniciar OCR';
  }
}
/** Loop sequencial: só agenda a próxima leitura após terminar a atual. */
async function ocrLoop() {
  if (!monitoring) return;
  try {
    const c = preprocess();
    if (c && workerReady) {
      const { data } = await worker.recognize(c);
      const text = (data.text || '').trim();
      if (monitoring) handleReading(text);
    } else if (!roi) {
      setStatus('neutral', 'Desenhe a área de leitura', '—', 'Arraste sobre o vídeo.');
    }
  } catch (e) { console.error('Erro no OCR:', e); }
  if (monitoring) loopTimer = setTimeout(ocrLoop, +$('interval').value);
}
function startMonitoring() {
  if (!stream) return;
  monitoring = true;
  $('btnToggle').classList.add('running');
  getCtx(); // desbloqueia áudio com gesto do usuário
  ocrLoop();
}
function stopMonitoring() {
  monitoring = false; clearTimeout(loopTimer);
  $('btnToggle').classList.remove('running');
}

/* ============ 9. RESULTADO / UI ============ */
function setStatus(cls, title, name, note) {
  $('statusCard').className = 'card status ' + cls;
  $('statusTitle').textContent = title;
  $('statusName').textContent = name;
  $('statusNote').textContent = note;
}
function handleReading(text, manual = false) {
  $('rawText').textContent = text || '(vazio)';
  const m = text ? findMatch(text) : null;
  $('similarity').textContent = m ? Math.round(m.score * 100) + '%' : '—';
  if (!text) return;
  const b = m && m.bloodline;
  const key = b ? b.key : 'none';
  const isNew = key !== lastKey;
  if (!b || b.tier === 'COMMON') {
    setStatus('reroll', 'PODE GIRAR DE NOVO', b ? b.name : 'Não reconhecida', b ? 'Comum' : '');
  } else if (b.tier === 'S+') {
    setStatus('splus', 'PARE! TIER S+', b.name, b.note);
  } else {
    setStatus('a', 'BOA! TIER A', b.name, b.note);
  }
  if (isNew || manual) {
    lastKey = key;
    // Som só para nova Bloodline S+/A (anti-spam)
    if (b && (b.tier === 'S+' || b.tier === 'A')) playSound(b.tier);
    if (b) addHistory(b);
  }
}
function addHistory(b) {
  history.unshift({ name: b.name, tier: b.tier, time: new Date().toLocaleTimeString('pt-BR') });
  if (history.length > 10) history.pop();
  const cls = b.tier === 'S+' ? 'splus' : b.tier === 'A' ? 'a' : 'common';
  $('history').innerHTML = '';
  history.forEach(h => {
    const li = document.createElement('li');
    const c = h.tier === 'S+' ? 'splus' : h.tier === 'A' ? 'a' : 'common';
    const l = document.createElement('span'); l.textContent = `${h.time} — ${h.name}`;
    const t = document.createElement('span'); t.className = 'tag ' + c; t.textContent = h.tier === 'COMMON' ? 'Comum' : 'Tier ' + h.tier;
    li.append(l, t); $('history').appendChild(li);
  });
}

/* ============ 10. EVENTOS ============ */
$('btnSelect').onclick = selectWindow;
$('btnToggle').onclick = () => (monitoring ? stopMonitoring() : startMonitoring());
$('btnClear').onclick = () => { roi = null; localStorage.removeItem(ROI_KEY); lastKey = null; drawOverlay(); };
$('btnSound').onclick = () => { const was = muted; muted = false; playSound('S+'); setTimeout(() => playSound('A'), 700); muted = was; };
$('btnMute').onclick = () => {
  muted = !muted; $('btnMute').textContent = muted ? '🔇 Som mutado' : '🔊 Som ligado';
};
$('threshold').oninput = e => { $('thrVal').textContent = e.target.value; if (!monitoring) preprocess(); };
$('invert').onchange = () => { if (!monitoring) preprocess(); };
const manualTest = () => { const v = $('manual').value.trim(); if (v) handleReading(v, true); };
$('btnManual').onclick = manualTest;
$('manual').addEventListener('keydown', e => { if (e.key === 'Enter') manualTest(); });

loadROI();
resizeOverlay();
initOCR();
