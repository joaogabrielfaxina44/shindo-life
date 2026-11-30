/* ============================================================================
 * Shindo Spin Monitor — Motor de 2 Slots Independentes + Zoom + Flutuante
 * ============================================================================ */
(function () {
  'use strict';

  /* ==================== 1. BASE DE DADOS ==================== */
  const norm = s => String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

  const BLOODLINES = (typeof RAW_BLOODLINES !== 'undefined' ? RAW_BLOODLINES : []).map(row => {
    const [name, category, rarity, score, farm, boss, pvp, bestFor, note, aliases = []] = row;
    const key = norm(name);
    const keys = Array.from(new Set([key, ...aliases.map(norm)].filter(Boolean)));
    return { name, key, keys, category, rarity, score, farm, boss, pvp, bestFor, note };
  });

  const BY_KEY = {};
  BLOODLINES.forEach(b => b.keys.forEach(k => { if (!BY_KEY[k]) BY_KEY[k] = b; }));

  // Palavras da tela do jogo após o giro que DEVEM ser ignoradas
  const IGNORE_WORDS = new Set([
    'click', 'to', 'spin', 'spins', 'spinning', 'girar', 'novamente', 'again',
    'slot', 'slot1', 'slot2', 'slot3', 'slot4', 'bloodline', 'bloodlines',
    'kekkei', 'genkai', 'element', 'elements', 'edit', 'back', 'menu', 'bag',
    'rarity', 'full', 'level', 'lvl', 'max', 'you', 'got', 'unlocked', 'equip',
    'locked', 'lock', 'roll', 'reroll'
  ]);

  /* ==================== 2. FUZZY MATCHING ==================== */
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

  const similarity = (a, b) => {
    const maxLen = Math.max(a.length, b.length);
    return maxLen ? 1 - levenshtein(a, b) / maxLen : 0;
  };

  const minThresholdForKey = k => (k.length <= 4 ? 0.86 : k.length === 5 ? 0.80 : 0.76);

  function extractCandidates(rawText) {
    const cands = new Set();
    for (const line of String(rawText || '').split(/[\r\n|]+/)) {
      const words = line
        .replace(/[^a-zA-Z0-9\s-]/g, ' ')
        .split(/\s+/)
        .map(w => w.trim())
        .filter(w => {
          const nw = norm(w);
          return nw.length >= 2 && !IGNORE_WORDS.has(nw);
        });
      if (!words.length) continue;
      cands.add(norm(words.join('')));
      for (let i = 0; i < words.length; i++) {
        cands.add(norm(words[i]));
        if (words[i + 1]) cands.add(norm(words[i] + words[i + 1]));
        if (words[i + 1] && words[i + 2]) cands.add(norm(words[i] + words[i + 1] + words[i + 2]));
      }
    }
    return Array.from(cands).filter(c => c.length >= 3);
  }

  function matchBloodlineText(rawText, isManual) {
    if (isManual) {
      const q = norm(rawText);
      if (!q) return null;
      if (BY_KEY[q]) return { b: BY_KEY[q], score: 1 };
      let bestM = null;
      for (const b of BLOODLINES) {
        for (const k of b.keys) {
          let s = similarity(q, k);
          if (k.includes(q) && q.length >= 3) s = Math.max(s, 0.82);
          if (s >= 0.65 && (!bestM || s > bestM.score)) bestM = { b, score: s };
        }
      }
      return bestM;
    }

    const candidates = extractCandidates(rawText);
    if (!candidates.length) return null;
    let best = null;
    for (const cand of candidates) {
      if (BY_KEY[cand]) {
        const b = BY_KEY[cand];
        if (!best || 1 > best.score || cand.length > best.matchedLen) best = { b, score: 1, matchedLen: cand.length };
        continue;
      }
      for (const b of BLOODLINES) {
        for (const k of b.keys) {
          if (Math.abs(cand.length - k.length) > 3) continue;
          const s = similarity(cand, k);
          if (s >= minThresholdForKey(k)) {
            if (!best || s > best.score + 0.01 || (Math.abs(s - best.score) <= 0.01 && k.length > best.matchedLen)) {
              best = { b, score: s, matchedLen: k.length };
            }
          }
        }
      }
    }
    return best;
  }

  /* ==================== 3. NOTAS & DECISÃO ==================== */
  const $ = id => document.getElementById(id);

  function activeScore(b) {
    const mode = $('goalMode').value;
    if (mode === 'pve') return Number(((b.farm + b.boss) / 2).toFixed(1));
    if (mode === 'boss') return b.boss;
    if (mode === 'pvp') return b.pvp;
    return b.score;
  }

  function getVerdict(b) {
    const s = activeScore(b);
    const minVal = parseFloat($('lockMin').value);
    const lockMin = Number.isFinite(minVal) ? minVal : 7.5;
    const isCommon = b.rarity.startsWith('7.29%') || b.rarity.startsWith('3.65%');
    if (!isCommon && s >= lockMin) return 'lock';
    if (s >= lockMin - 1.5) return 'maybe';
    return 'spin';
  }

  /* ==================== 4. ÁUDIO & VOZ EM SEGUNDO PLANO ==================== */
  let audioCtx = null;
  let muted = false;

  function ensureAudio() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      return audioCtx;
    } catch (_) { return null; }
  }

  function playTone(freq, delay, dur, type, vol) {
    const ctx = ensureAudio();
    if (!ctx) return;
    try {
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      const t = ctx.currentTime + delay;
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(vol || 0.22, t + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(t); osc.stop(t + dur + 0.02);
    } catch (_) {}
  }

  function playAlert(slotIdx, verdict, topTier) {
    if (muted) return;
    if (verdict === 'lock' && topTier) {
      // Vitória / Meta S+: 3 tons crescentes fortes
      playTone(880, 0.00, 0.12, 'triangle', 0.28);
      playTone(1174.66, 0.13, 0.12, 'triangle', 0.28);
      playTone(1567.98, 0.26, 0.28, 'triangle', 0.32);
    } else if (verdict === 'lock' || verdict === 'maybe') {
      // Boa: 2 tons suaves (Slot 2 um pouco mais agudo para diferenciar de ouvido)
      const base = slotIdx === 2 ? 740 : 659.25;
      playTone(base, 0.00, 0.15, 'sine', 0.22);
      playTone(base * 1.33, 0.17, 0.22, 'sine', 0.24);
    } else if ($('rerollBeep').checked) {
      // Bip curto grave indicando que já leu e pode girar de novo
      playTone(slotIdx === 2 ? 260 : 210, 0.00, 0.07, 'sine', 0.10);
    }
  }

  function speakResult(slotIdx, b, verdict) {
    if (muted || !$('voiceAlert').checked || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const acao = verdict === 'lock' ? 'Travar!' : verdict === 'maybe' ? 'Razoável' : 'Girar de novo';
      const u = new SpeechSynthesisUtterance(`Slot ${slotIdx}: ${b.name}. ${acao}`);
      u.lang = 'pt-BR';
      u.rate = 1.18;
      window.speechSynthesis.speak(u);
    } catch (_) {}
  }

  /* ==================== 5. ESTADO DOS 2 SLOTS, CAPTURA & ZOOM ==================== */
  const video = $('video'), overlay = $('overlay'), octx = overlay.getContext('2d');
  const viewport = $('videoViewport'), stage = $('videoStage');
  const AREA_COLORS = { 1: '#ff3b5c', 2: '#facc15' };
  const LS_ROIS = 'shindoSpin_rois_v4', LS_MEM = 'shindoSpin_vismem_v4';

  let stream = null, monitoring = false, loopTimer = null;
  let toolMode = '1'; // '1', '2', ou 'pan'
  let zoom = 1;
  let rois = { 1: null, 2: null };

  const slotState = {
    1: { current: null, pinned: false, lastKey: null, sawTransition: true, prevSig: null },
    2: { current: null, pinned: false, lastKey: null, sawTransition: true, prevSig: null }
  };

  const workCanvases = { 1: document.createElement('canvas'), 2: document.createElement('canvas') };
  const sigCanvas = document.createElement('canvas'); sigCanvas.width = 16; sigCanvas.height = 16;
  const sigCtx = sigCanvas.getContext('2d', { willReadFrequently: true });

  let worker = null, workerReady = false;
  let visualMem = [];
  const historyList = [];

  async function selectWindow() {
    try {
      stopStream();
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { cursor: 'never' }, audio: false });
      video.srcObject = stream;
      $('placeholder').style.display = 'none';
      $('btnToggle').disabled = false;
      const track = stream.getVideoTracks()[0];
      if (track) track.onended = resetCaptureUI;
      video.onloadedmetadata = () => { resizeOverlay(); renderPreviewsOnly(); };
    } catch (err) { console.warn('Captura cancelada:', err); }
  }

  function stopStream() {
    if (stream) { stream.getTracks().forEach(t => { t.onended = null; t.stop(); }); stream = null; }
    video.srcObject = null;
  }

  function resetCaptureUI() {
    stopMonitoring(); stopStream();
    $('placeholder').style.display = '';
    $('btnToggle').disabled = true;
    drawOverlay();
  }

  /* ---- ZOOM & PAN ---- */
  function setZoom(nextZoom, clientX, clientY) {
    const clamped = Math.min(4, Math.max(1, Math.round(nextZoom * 100) / 100));
    if (clamped === zoom) return;

    // Mantém o ponto sob o mouse (ou o centro) firme durante o zoom
    const rect = viewport.getBoundingClientRect();
    const relX = clientX != null ? (clientX - rect.left + viewport.scrollLeft) / (viewport.scrollWidth || 1) : 0.5;
    const relY = clientY != null ? (clientY - rect.top + viewport.scrollTop) / (viewport.scrollHeight || 1) : 0.5;

    zoom = clamped;
    stage.style.width = `${zoom * 100}%`;
    stage.style.height = `${zoom * 100}%`;
    $('zoomVal').textContent = `${Math.round(zoom * 100)}%`;

    resizeOverlay();
    viewport.scrollLeft = relX * viewport.scrollWidth - (clientX != null ? clientX - rect.left : viewport.clientWidth / 2);
    viewport.scrollTop = relY * viewport.scrollHeight - (clientY != null ? clientY - rect.top : viewport.clientHeight / 2);
  }

  function setToolMode(mode) {
    toolMode = mode;
    $('btnArea1').classList.toggle('active', mode === '1');
    $('btnArea2').classList.toggle('active', mode === '2');
    $('btnPanMode').classList.toggle('active', mode === 'pan');
    stage.classList.toggle('pan-mode', mode === 'pan');
  }

  /* ---- COORDENADAS PROPORCIONAIS (considerando object-fit: contain + zoom) ---- */
  function getVideoDisplayRect() {
    const r = overlay.getBoundingClientRect();
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh || !r.width || !r.height) return { x: 0, y: 0, w: r.width || 1, h: r.height || 1 };
    const sc = Math.min(r.width / vw, r.height / vh);
    const w = vw * sc, h = vh * sc;
    return { x: (r.width - w) / 2, y: (r.height - h) / 2, w, h };
  }

  const clamp01 = v => Math.min(1, Math.max(0, v));

  function pointerToNorm(e) {
    const r = overlay.getBoundingClientRect(), vr = getVideoDisplayRect();
    return { x: clamp01((e.clientX - r.left - vr.x) / vr.w), y: clamp01((e.clientY - r.top - vr.y) / vr.h) };
  }

  function resizeOverlay() {
    const r = overlay.getBoundingClientRect();
    const maxDim = Math.max(r.width, r.height, 1);
    const dpr = Math.min(window.devicePixelRatio || 1, 4096 / maxDim);
    overlay.width = Math.max(1, Math.round(r.width * dpr));
    overlay.height = Math.max(1, Math.round(r.height * dpr));
    drawOverlay(dpr);
  }

  function drawOverlay(forcedDpr) {
    const r = overlay.getBoundingClientRect();
    const maxDim = Math.max(r.width, r.height, 1);
    const dpr = forcedDpr || Math.min(window.devicePixelRatio || 1, 4096 / maxDim);
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    octx.clearRect(0, 0, r.width, r.height);

    const vr = getVideoDisplayRect();
    [1, 2].forEach(idx => {
      const q = rois[idx]; if (!q) return;
      const x = vr.x + q.x * vr.w, y = vr.y + q.y * vr.h, w = q.w * vr.w, h = q.h * vr.h;
      const color = AREA_COLORS[idx];
      octx.fillStyle = idx === 1 ? 'rgba(255, 59, 92, 0.14)' : 'rgba(250, 204, 21, 0.14)';
      octx.fillRect(x, y, w, h);
      octx.strokeStyle = color; octx.lineWidth = 2; octx.setLineDash([6, 4]);
      octx.strokeRect(x, y, w, h); octx.setLineDash([]);
      octx.fillStyle = color; octx.font = 'bold 12px system-ui, sans-serif';
      octx.fillText(`Slot ${idx}`, x + 4, y > 16 ? y - 5 : y + 14);
    });
  }

  let dragOrigin = null, panOrigin = null;
  overlay.addEventListener('pointerdown', e => {
    if (!video.videoWidth && toolMode !== 'pan') return;
    overlay.setPointerCapture(e.pointerId);
    // Botão do meio (1) ou modo Mover -> arrastar a área ampliada
    if (toolMode === 'pan' || e.button === 1 || e.altKey) {
      panOrigin = { x: e.clientX, y: e.clientY, sl: viewport.scrollLeft, st: viewport.scrollTop };
      return;
    }
    dragOrigin = pointerToNorm(e);
  });

  overlay.addEventListener('pointermove', e => {
    if (panOrigin) {
      viewport.scrollLeft = panOrigin.sl - (e.clientX - panOrigin.x);
      viewport.scrollTop = panOrigin.st - (e.clientY - panOrigin.y);
      return;
    }
    if (!dragOrigin) return;
    const p = pointerToNorm(e), idx = Number(toolMode);
    rois[idx] = {
      x: Math.min(dragOrigin.x, p.x), y: Math.min(dragOrigin.y, p.y),
      w: Math.abs(p.x - dragOrigin.x), h: Math.abs(p.y - dragOrigin.y)
    };
    drawOverlay();
  });

  function finishPointer() {
    panOrigin = null;
    if (!dragOrigin) return;
    dragOrigin = null;
    const idx = Number(toolMode), q = rois[idx];
    if (q && (q.w < 0.006 || q.h < 0.006)) rois[idx] = null;
    saveROIs(); drawOverlay(); renderPreviewsOnly();
  }
  overlay.addEventListener('pointerup', finishPointer);
  overlay.addEventListener('pointercancel', finishPointer);

  viewport.addEventListener('wheel', e => {
    if (!e.ctrlKey && zoom === 1) return;
    if (e.ctrlKey) {
      e.preventDefault();
      setZoom(zoom + (e.deltaY < 0 ? 0.5 : -0.5), e.clientX, e.clientY);
    }
  }, { passive: false });

  window.addEventListener('resize', resizeOverlay);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(resizeOverlay).observe(viewport);

  function saveROIs() { try { localStorage.setItem(LS_ROIS, JSON.stringify(rois)); } catch (_) {} }
  function loadROIs() {
    try {
      const p = JSON.parse(localStorage.getItem(LS_ROIS));
      [1, 2].forEach(i => { const q = p && p[i]; if (q && [q.x, q.y, q.w, q.h].every(Number.isFinite)) rois[i] = q; });
    } catch (_) {}
  }

  /* ==================== 6. PRÉ-PROCESSAMENTO & ASSINATURA VISUAL ==================== */
  function computeSignature(roi) {
    if (!roi || !video.videoWidth) return null;
    const sx = roi.x * video.videoWidth, sy = roi.y * video.videoHeight;
    const sw = Math.max(2, roi.w * video.videoWidth), sh = Math.max(2, roi.h * video.videoHeight);
    sigCtx.drawImage(video, sx, sy, sw, sh, 0, 0, 16, 16);
    const data = sigCtx.getImageData(0, 0, 16, 16).data, px = new Array(16 * 16 * 3);
    let sum = 0, k = 0;
    for (let i = 0; i < data.length; i += 4) {
      px[k++] = data[i]; px[k++] = data[i + 1]; px[k++] = data[i + 2];
      sum += data[i] + data[i + 1] + data[i + 2];
    }
    const mean = sum / px.length;
    let v = 0; for (let i = 0; i < px.length; i++) v += (px[i] - mean) ** 2;
    return { px, std: Math.sqrt(v / px.length) };
  }

  function ncc(a, b) {
    if (!a || !b || a.length !== b.length) return 0;
    const n = a.length; let ma = 0, mb = 0;
    for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
    ma /= n; mb /= n;
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < n; i++) { const xa = a[i] - ma, xb = b[i] - mb; num += xa * xb; da += xa * xa; db += xb * xb; }
    return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
  }

  function preprocessSlot(idx) {
    const roi = rois[idx], prev = $('prev' + idx), pctx = prev.getContext('2d');
    if (!roi || !video.videoWidth) {
      pctx.fillStyle = '#0e1424'; pctx.fillRect(0, 0, prev.width, prev.height);
      pctx.fillStyle = '#8a96b3'; pctx.font = '12px system-ui, sans-serif';
      pctx.fillText(`Slot ${idx} não selecionado`, 14, 40);
      return null;
    }
    const sx = roi.x * video.videoWidth, sy = roi.y * video.videoHeight;
    const sw = Math.max(2, roi.w * video.videoWidth), sh = Math.max(2, roi.h * video.videoHeight);

    // Upscale 2.5x + borda branca de 14px para leitura precisa em textos pequenos
    const pad = 14;
    const rw = Math.min(1300, Math.max(40, Math.round(sw * 2.5)));
    const rh = Math.min(450, Math.max(28, Math.round(sh * 2.5)));
    const canvas = workCanvases[idx];
    canvas.width = rw + pad * 2;
    canvas.height = rh + pad * 2;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(video, sx, sy, sw, sh, pad, pad, rw, rh);

    const img = ctx.getImageData(pad, pad, rw, rh), d = img.data;
    const thr = Number($('threshold').value) || 135;
    const inv = $('invert').checked, boost = $('colorBoost').checked;
    for (let i = 0; i < d.length; i += 4) {
      const lum = boost ? Math.max(d[i], d[i + 1], d[i + 2]) : (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
      let bin = lum >= thr ? 255 : 0;
      if (inv) bin = 255 - bin;
      d[i] = d[i + 1] = d[i + 2] = bin; d[i + 3] = 255;
    }
    ctx.putImageData(img, pad, pad);

    pctx.fillStyle = '#ffffff'; pctx.fillRect(0, 0, prev.width, prev.height);
    const sc = Math.min(prev.width / canvas.width, prev.height / canvas.height);
    const dw = canvas.width * sc, dh = canvas.height * sc;
    pctx.drawImage(canvas, (prev.width - dw) / 2, (prev.height - dh) / 2, dw, dh);
    return canvas;
  }

  function renderPreviewsOnly() {
    if (!video.videoWidth) return;
    preprocessSlot(1);
    preprocessSlot(2);
  }

  /* ==================== 7. MEMÓRIA VISUAL ==================== */
  function loadVisualMem() {
    try { const m = JSON.parse(localStorage.getItem(LS_MEM)); if (Array.isArray(m)) visualMem = m; } catch (_) {}
    $('memCount').textContent = `${visualMem.length} salvas`;
  }
  function saveVisualMem() {
    try { localStorage.setItem(LS_MEM, JSON.stringify(visualMem)); } catch (_) {}
    $('memCount').textContent = `${visualMem.length} salvas`;
  }
  function rememberVisual(bKey, slotIdx, sig) {
    if (!sig || sig.std < 8) return;
    for (const item of visualMem) {
      if (item.slot === slotIdx && ncc(item.px, sig.px) >= 0.97) { item.key = bKey; return; }
    }
    visualMem.push({ key: bKey, slot: slotIdx, px: sig.px });
    if (visualMem.length > 220) visualMem.shift();
    saveVisualMem();
  }
  function lookupVisualMem(slotIdx, sig) {
    if (!sig || sig.std < 8) return null;
    let best = null;
    for (const item of visualMem) {
      if (item.slot !== slotIdx) continue;
      const corr = ncc(sig.px, item.px);
      if (corr >= 0.96 && (!best || corr > best.score)) {
        const b = BY_KEY[item.key];
        if (b) best = { b, score: corr, fromVisual: true };
      }
    }
    return best;
  }

  /* ==================== 8. MOTOR OCR (UM ÚNICO WORKER, 2 SLOTS INDEPENDENTES) ==================== */
  async function initOCR() {
    if (typeof Tesseract === 'undefined') { $('ocrState').textContent = 'offline'; return; }
    try {
      $('ocrState').textContent = 'carregando OCR...';
      worker = await Tesseract.createWorker('eng');
      await worker.setParameters({
        tessedit_char_whitelist: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789- ',
        tessedit_pageseg_mode: '6'
      });
      workerReady = true;
      $('ocrState').textContent = 'pronto ✓';
    } catch (e) { console.error(e); $('ocrState').textContent = 'erro no OCR'; }
  }

  function startMonitoring() {
    if (!stream) return;
    monitoring = true; ensureAudio();
    $('btnToggle').textContent = '⏸️ Pausar Monitoramento';
    $('btnToggle').classList.add('running');
    syncFloatUI();
    scheduleNext(60);
  }

  function stopMonitoring() {
    monitoring = false; clearTimeout(loopTimer);
    $('btnToggle').textContent = '▶️ Iniciar Monitoramento';
    $('btnToggle').classList.remove('running');
    $('state1').textContent = 'parado'; $('state2').textContent = 'parado';
    syncFloatUI();
  }

  function scheduleNext(ms) { clearTimeout(loopTimer); if (monitoring) loopTimer = setTimeout(runCycle, ms); }

  async function processSingleSlot(idx) {
    const s = slotState[idx];
    if (!rois[idx]) { $('state' + idx).textContent = 'sem caixa'; return false; }

    const sig = computeSignature(rois[idx]);
    const canvas = preprocessSlot(idx);
    const moving = sig && s.prevSig && ncc(sig.px, s.prevSig.px) < 0.87;
    s.prevSig = sig;

    if (moving) {
      s.sawTransition = true;
      $('state' + idx).textContent = '🎰 girando...';
      if (s.current) { s.pinned = true; $('pin' + idx).hidden = false; }
      return true; // indica movimento rápido
    }

    let detected = lookupVisualMem(idx, sig);
    let raw = '';
    if (!detected && workerReady && canvas) {
      $('state' + idx).textContent = 'lendo...';
      const { data } = await worker.recognize(canvas);
      if (!monitoring) return false;
      raw = (data.text || '').replace(/\s+/g, ' ').trim();
      detected = matchBloodlineText(data.text || '', false);
      if (detected && detected.score >= 0.90) rememberVisual(detected.b.key, idx, sig);
    } else if (detected) {
      raw = `[Visual] ${detected.b.name}`;
    }

    $('raw' + idx).textContent = raw || '(aguardando)';
    $('sim' + idx).textContent = detected ? `${Math.round(detected.score * 100)}%` : '—';

    if (detected) {
      const b = detected.b;
      const isNew = b.key !== s.lastKey || s.sawTransition;
      $('state' + idx).textContent = 'detectado ✓';
      applySlotResult(idx, b, { announce: isNew, playAudio: isNew, pinned: false });
      s.lastKey = b.key;
      s.sawTransition = false;
    } else {
      s.sawTransition = true;
      $('state' + idx).textContent = s.current ? '📌 resultado mantido' : 'aguardando giro';
      if (s.current) { s.pinned = true; $('pin' + idx).hidden = false; }
    }
    return false;
  }

  async function runCycle() {
    if (!monitoring) return;
    let anyMoving = false;
    try {
      if (rois[1]) anyMoving = (await processSingleSlot(1)) || anyMoving;
      if (!monitoring) return;
      if (rois[2]) anyMoving = (await processSingleSlot(2)) || anyMoving;
    } catch (e) { console.error('Erro no ciclo:', e); }
    syncFloatUI();
    scheduleNext(anyMoving ? 150 : (Number($('interval').value) || 400));
  }

  /* ==================== 9. PAINEL DOS 2 SLOTS + HISTÓRICO ==================== */
  function applySlotResult(idx, b, opts = {}) {
    const st = slotState[idx];
    st.current = b;
    st.pinned = !!opts.pinned;

    const verdict = getVerdict(b);
    const s = activeScore(b);
    const goalLabel = $('goalMode').selectedOptions[0].text.split('(')[0].trim();

    $('pin' + idx).hidden = !st.pinned;
    $('pill' + idx).hidden = false;
    $('metrics' + idx).hidden = false;

    $('name' + idx).textContent = `${b.name} (${b.category})`;
    $('pill' + idx).textContent = `Nota ${s.toFixed(1)} / 10 · ${goalLabel}`;
    $('role' + idx).textContent = `🎯 ${b.bestFor}`;
    $('farm' + idx).textContent = b.farm.toFixed(1);
    $('boss' + idx).textContent = b.boss.toFixed(1);
    $('pvp' + idx).textContent = b.pvp.toFixed(1);
    $('rar' + idx).textContent = b.rarity;
    $('note' + idx).textContent = b.note;

    const card = $('card' + idx);
    if (verdict === 'lock') {
      card.className = 'card status lock';
      $('title' + idx).textContent = s >= 8.8 ? '🛑 PARE! TRAVAR (S+)' : '✅ TRAVAR!';
    } else if (verdict === 'maybe') {
      card.className = 'card status maybe';
      $('title' + idx).textContent = '⚡ SÓ COM POUCOS SPINS';
    } else {
      card.className = 'card status reroll';
      $('title' + idx).textContent = '🔄 GIRAR DE NOVO';
    }

    if (opts.playAudio) {
      playAlert(idx, verdict, s >= 8.8);
      speakResult(idx, b, verdict);
    }
    if (opts.announce) addHistory(idx, b, verdict, s);
    syncFloatUI();
  }

  function addHistory(slotIdx, b, verdict, score) {
    historyList.unshift({
      slot: slotIdx, key: b.key, name: b.name, verdict, score,
      time: new Date().toLocaleTimeString('pt-BR')
    });
    if (historyList.length > 10) historyList.pop();
    const ul = $('history'); ul.innerHTML = '';
    historyList.forEach(item => {
      const li = document.createElement('li');
      const l = document.createElement('span');
      l.textContent = `${item.time} · Slot ${item.slot} — ${item.name}`;
      const r = document.createElement('span');
      r.className = `tag ${item.verdict}`;
      r.textContent = `${item.score.toFixed(1)} · ${item.verdict === 'lock' ? 'TRAVAR' : item.verdict === 'maybe' ? 'Talvez' : 'Girar'}`;
      li.append(l, r);
      li.onclick = () => {
        const found = BY_KEY[item.key];
        if (found) applySlotResult(item.slot, found, { announce: false, playAudio: false });
      };
      ul.appendChild(li);
    });
  }

  /* ==================== 10. MINI-JANELA FLUTUANTE POR CIMA DO ROBLOX ==================== */
  let docPipWin = null;
  let canvasPipActive = false;
  const pipCanvas = document.createElement('canvas'); pipCanvas.width = 480; pipCanvas.height = 230;
  const pipCtx = pipCanvas.getContext('2d');
  const pipVideo = $('pipVideo');

  async function openFloatingWindow() {
    ensureAudio();
    // 1) Tenta Document Picture-in-Picture (Chrome / Edge: HTML vivo sempre no topo!)
    if ('documentPictureInPicture' in window) {
      try {
        if (docPipWin && !docPipWin.closed) { docPipWin.focus(); return; }
        docPipWin = await window.documentPictureInPicture.requestWindow({ width: 460, height: 240 });
        docPipWin.document.head.innerHTML = `<style>
          body{margin:0;padding:10px;background:#0b0f19;color:#e6ebf5;font-family:system-ui,sans-serif;}
          .top{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-size:12px;color:#94a3b8;}
          .btns{display:flex;gap:6px;}
          button{background:#1e293b;color:#fff;border:1px solid #334155;border-radius:6px;padding:4px 8px;cursor:pointer;font-size:11px;font-weight:700;}
          .grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;}
          .box{border-radius:10px;padding:10px;border:2px solid #24304d;background:#131b2e;text-align:center;}
          .box.lock{background:#05331d;border-color:#00ff88;color:#00ff88;}
          .box.maybe{background:#073342;border-color:#22d3ee;color:#22d3ee;}
          .box.reroll{background:#2d1318;border-color:#f87171;color:#f87171;}
          .lbl{font-size:11px;font-weight:800;color:#cbd5e1;margin-bottom:4px;}
          .ver{font-size:17px;font-weight:900;margin:2px 0;}
          .nm{font-size:15px;font-weight:800;color:#fff;}
          .sc{font-size:12px;margin-top:4px;color:#e2e8f0;}
        </style>`;
        docPipWin.document.body.innerHTML = `
          <div class="top">
            <span id="pMon">Shindo Spin Monitor</span>
            <div class="btns">
              <button id="pPause">⏯️ Pausar/Retomar</button>
              <button id="pMute">🔊 Som</button>
            </div>
          </div>
          <div class="grid">
            <div class="box" id="pb1"><div class="lbl">🟥 SLOT 1</div><div class="ver" id="pv1">Aguardando</div><div class="nm" id="pn1">—</div><div class="sc" id="ps1"></div></div>
            <div class="box" id="pb2"><div class="lbl">🟨 SLOT 2</div><div class="ver" id="pv2">Aguardando</div><div class="nm" id="pn2">—</div><div class="sc" id="ps2"></div></div>
          </div>`;
        docPipWin.document.getElementById('pPause').onclick = () => $('btnToggle').click();
        docPipWin.document.getElementById('pMute').onclick = () => $('btnMute').click();
        docPipWin.addEventListener('pagehide', () => { docPipWin = null; $('floatState').textContent = 'fechada'; });
        $('floatState').textContent = 'aberta (sempre no topo) ✓';
        syncFloatUI();
        return;
      } catch (err) {
        console.warn('Document PiP falhou, tentando Video PiP:', err);
      }
    }

    // 2) Fallback universal: Canvas -> Vídeo Picture-in-Picture (Firefox / file://)
    try {
      drawPipCanvas();
      if (!pipVideo.srcObject) pipVideo.srcObject = pipCanvas.captureStream(5);
      await pipVideo.play();
      await pipVideo.requestPictureInPicture();
      canvasPipActive = true;
      $('floatState').textContent = 'aberta (Modo Vídeo PiP) ✓';
      pipVideo.onleavepictureinpicture = () => {
        canvasPipActive = false;
        $('floatState').textContent = 'fechada';
      };
    } catch (err) {
      alert('Seu navegador bloqueou a janela flutuante ou você abriu como arquivo local sem HTTPS/localhost. Dica: use Chrome ou Edge, ou ative a opção "Falar resultado (Voz)" para ouvir em segundo plano!');
    }
  }

  function syncFloatUI() {
    if (docPipWin && !docPipWin.closed) {
      const d = docPipWin.document;
      d.getElementById('pMon').textContent = monitoring ? '🟢 Monitorando...' : '⏸️ Pausado';
      d.getElementById('pMute').textContent = muted ? '🔇 Mutado' : '🔊 Som';
      [1, 2].forEach(idx => {
        const b = slotState[idx].current;
        const box = d.getElementById('pb' + idx);
        if (!b) {
          box.className = 'box';
          d.getElementById('pv' + idx).textContent = 'Aguardando...';
          d.getElementById('pn' + idx).textContent = '—';
          d.getElementById('ps' + idx).textContent = '';
          return;
        }
        const v = getVerdict(b), s = activeScore(b);
        box.className = 'box ' + (v === 'spin' ? 'reroll' : v);
        d.getElementById('pv' + idx).textContent = v === 'lock' ? '🛑 TRAVAR!' : v === 'maybe' ? '⚡ TALVEZ' : '🔄 GIRAR';
        d.getElementById('pn' + idx).textContent = b.name;
        d.getElementById('ps' + idx).textContent = `Nota ${s.toFixed(1)}/10 · ${b.bestFor}`;
      });
    }
    if (canvasPipActive) drawPipCanvas();
  }

  function drawPipCanvas() {
    pipCtx.fillStyle = '#0b0f19';
    pipCtx.fillRect(0, 0, pipCanvas.width, pipCanvas.height);
    [1, 2].forEach(idx => {
      const x = idx === 1 ? 12 : 246, w = 222, y = 14, h = 202;
      const b = slotState[idx].current;
      const v = b ? getVerdict(b) : 'neutral';
      const bg = v === 'lock' ? '#05331d' : v === 'maybe' ? '#073342' : v === 'spin' ? '#2d1318' : '#131b2e';
      const fg = v === 'lock' ? '#00ff88' : v === 'maybe' ? '#22d3ee' : v === 'spin' ? '#f87171' : '#8a96b3';
      pipCtx.fillStyle = bg; pipCtx.fillRect(x, y, w, h);
      pipCtx.strokeStyle = fg; pipCtx.lineWidth = 3; pipCtx.strokeRect(x, y, w, h);
      pipCtx.fillStyle = '#cbd5e1'; pipCtx.font = 'bold 14px system-ui, sans-serif';
      pipCtx.fillText(`SLOT ${idx}`, x + 14, y + 28);
      pipCtx.fillStyle = fg; pipCtx.font = 'bold 26px system-ui, sans-serif';
      pipCtx.fillText(!b ? 'AGUARDANDO' : v === 'lock' ? 'TRAVAR!' : v === 'maybe' ? 'TALVEZ' : 'GIRAR!', x + 14, y + 74);
      pipCtx.fillStyle = '#ffffff'; pipCtx.font = 'bold 20px system-ui, sans-serif';
      pipCtx.fillText(b ? b.name.slice(0, 17) : '—', x + 14, y + 118);
      if (b) {
        pipCtx.fillStyle = '#dbeafe'; pipCtx.font = '15px system-ui, sans-serif';
        pipCtx.fillText(`Nota: ${activeScore(b).toFixed(1)} / 10`, x + 14, y + 150);
        pipCtx.font = '12px system-ui, sans-serif';
        pipCtx.fillText(b.bestFor.slice(0, 28), x + 14, y + 178);
      }
    });
  }

  /* ==================== 11. GUIA & TESTE MANUAL ==================== */
  function renderTable() {
    const q = norm($('filter').value), vf = $('filterVerdict').value;
    const tbody = $('blTable').querySelector('tbody'); tbody.innerHTML = '';
    const rows = BLOODLINES
      .map(b => ({ b, s: activeScore(b), v: getVerdict(b) }))
      .filter(it => (vf === 'all' || it.v === vf) && (!q || it.b.keys.some(k => k.includes(q)) || norm(it.b.bestFor).includes(q)))
      .sort((a, b) => b.s - a.s);

    const frag = document.createDocumentFragment();
    for (const { b, s, v } of rows) {
      const tr = document.createElement('tr');
      [b.name, s.toFixed(1), b.farm.toFixed(1), b.boss.toFixed(1), b.pvp.toFixed(1), b.bestFor].forEach(val => {
        const td = document.createElement('td'); td.textContent = val; tr.appendChild(td);
      });
      const tdD = document.createElement('td'); tdD.className = 'd-' + v;
      tdD.textContent = v === 'lock' ? 'TRAVAR' : v === 'maybe' ? 'Situacional' : 'Girar';
      tr.appendChild(tdD);
      tr.onclick = () => {
        $('raw1').textContent = `[Guia] ${b.name}`; $('sim1').textContent = '100%';
        applySlotResult(1, b, { announce: false, playAudio: true });
      };
      frag.appendChild(tr);
    }
    tbody.appendChild(frag);
  }

  function runManualTest(slotIdx) {
    const val = $('manual').value.trim();
    if (!val) { $('manual').focus(); return; }
    ensureAudio();
    const res = matchBloodlineText(val, true);
    $('raw' + slotIdx).textContent = `[Manual] ${val}`;
    if (!res) {
      $('sim' + slotIdx).textContent = '0%';
      $('card' + slotIdx).className = 'card status neutral';
      $('pin' + slotIdx).hidden = true;
      $('pill' + slotIdx).hidden = true;
      $('metrics' + slotIdx).hidden = true;
      $('title' + slotIdx).textContent = 'NÃO ENCONTRADA';
      $('name' + slotIdx).textContent = val;
      $('role' + slotIdx).textContent = 'Verifique o nome na tabela abaixo.';
      $('note' + slotIdx).textContent = '';
      return;
    }
    $('sim' + slotIdx).textContent = `${Math.round(res.score * 100)}%`;
    applySlotResult(slotIdx, res.b, { announce: true, playAudio: true });
  }

  /* ==================== 12. EVENTOS & INIT ==================== */
  $('btnSelect').addEventListener('click', selectWindow);
  $('btnToggle').addEventListener('click', () => (monitoring ? stopMonitoring() : startMonitoring()));
  $('btnFloat').addEventListener('click', openFloatingWindow);
  $('btnSound').addEventListener('click', () => {
    const w = muted; muted = false; ensureAudio();
    playAlert(1, 'lock', true);
    setTimeout(() => { playAlert(2, 'spin', false); muted = w; }, 650);
  });
  $('btnMute').addEventListener('click', () => {
    muted = !muted; $('btnMute').textContent = muted ? '🔇 Som mutado' : '🔊 Som ligado'; syncFloatUI();
  });

  $('btnArea1').addEventListener('click', () => setToolMode('1'));
  $('btnArea2').addEventListener('click', () => setToolMode('2'));
  $('btnPanMode').addEventListener('click', () => setToolMode('pan'));
  $('btnZoomIn').addEventListener('click', () => setZoom(zoom + 0.5));
  $('btnZoomOut').addEventListener('click', () => setZoom(zoom - 0.5));
  $('btnZoomReset').addEventListener('click', () => setZoom(1));

  $('btnClear1').addEventListener('click', () => { rois[1] = null; saveROIs(); drawOverlay(); renderPreviewsOnly(); });
  $('btnClear2').addEventListener('click', () => { rois[2] = null; saveROIs(); drawOverlay(); renderPreviewsOnly(); });
  $('btnClear').addEventListener('click', () => { rois = { 1: null, 2: null }; saveROIs(); drawOverlay(); renderPreviewsOnly(); });

  $('threshold').addEventListener('input', e => { $('thrVal').textContent = e.target.value; renderPreviewsOnly(); });
  $('invert').addEventListener('change', renderPreviewsOnly);
  $('colorBoost').addEventListener('change', renderPreviewsOnly);

  const refreshAll = () => {
    renderTable();
    [1, 2].forEach(idx => {
      if (slotState[idx].current) applySlotResult(idx, slotState[idx].current, { announce: false, playAudio: false, pinned: slotState[idx].pinned });
    });
  };
  $('goalMode').addEventListener('change', refreshAll);
  $('lockMin').addEventListener('input', refreshAll);
  $('filter').addEventListener('input', renderTable);
  $('filterVerdict').addEventListener('change', renderTable);

  $('btnManual1').addEventListener('click', () => runManualTest(1));
  $('btnManual2').addEventListener('click', () => runManualTest(2));
  $('manual').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); runManualTest(1); } });
  $('btnClearHist').addEventListener('click', () => { historyList.length = 0; $('history').innerHTML = '<li class="empty">Nenhuma Bloodline detectada ainda.</li>'; });

  const dl = $('blnames');
  BLOODLINES.forEach(b => { const o = document.createElement('option'); o.value = b.name; dl.appendChild(o); });

  loadROIs();
  loadVisualMem();
  renderTable();
  resizeOverlay();
  initOCR();
})();
