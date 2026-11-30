/* ============================================================================
 * Shindo Spin Monitor — Motor Principal (HTML5 + CSS3 + JS Puro)
 * - 171 Bloodlines avaliadas (Geral, Farm/PvE, Bosses e PvP)
 * - 2 áreas independentes na tela do Roblox (Área 1 + Área 2)
 * - Leitura rápida via Tesseract.js (1 único worker reutilizado) + Memória Visual
 * - Congelamento de resultado: ignora "Click to Spin" / ícone de girar de novo
 * ============================================================================ */
(function () {
  'use strict';

  /* ==================== 1. PREPARAÇÃO DA BASE DE DADOS ==================== */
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
  BLOODLINES.forEach(b => {
    b.keys.forEach(k => { if (!BY_KEY[k]) BY_KEY[k] = b; });
  });

  // Palavras de interface do Roblox que aparecem após o giro e DEVEM ser ignoradas
  const IGNORE_WORDS = new Set([
    'click', 'to', 'spin', 'spins', 'spinning', 'girar', 'novamente', 'again',
    'slot', 'slot1', 'slot2', 'slot3', 'slot4', 'bloodline', 'bloodlines',
    'kekkei', 'genkai', 'element', 'elements', 'edit', 'back', 'menu', 'bag',
    'rarity', 'full', 'level', 'lvl', 'max', 'you', 'got', 'unlocked', 'equip'
  ]);

  /* ==================== 2. FUZZY MATCHING (LEVENSHTEIN) ==================== */
  function levenshtein(a, b) {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      }
      prev = cur;
    }
    return prev[b.length];
  }

  function similarity(a, b) {
    const maxLen = Math.max(a.length, b.length);
    return maxLen ? 1 - levenshtein(a, b) / maxLen : 0;
  }

  // Nomes muito curtos (Mud, Ice, RELL, Sand) exigem precisão alta para zero falso positivo
  function minThresholdForKey(k) {
    if (k.length <= 4) return 0.86; // exige match exato em palavras de 3 ou 4 letras
    if (k.length === 5) return 0.80; // aceita 1 letra trocada pelo OCR (ex: Shad0 -> Shado)
    return 0.76;                     // aceita pequenos ruídos em nomes compostos
  }

  /** Extrai candidatos limpos do texto lido (removendo "Click to Spin", "Slot 1", etc.) */
  function extractCandidates(rawText) {
    const cands = new Set();
    const lines = String(rawText || '').split(/[\r\n|]+/);
    for (const line of lines) {
      const rawWords = line
        .replace(/[^a-zA-Z0-9\s-]/g, ' ')
        .split(/\s+/)
        .map(w => w.trim())
        .filter(Boolean);

      const cleanWords = rawWords.filter(w => {
        const nw = norm(w);
        return nw.length >= 2 && !IGNORE_WORDS.has(nw);
      });

      if (!cleanWords.length) continue;
      cands.add(norm(cleanWords.join('')));

      for (let i = 0; i < cleanWords.length; i++) {
        cands.add(norm(cleanWords[i]));
        if (cleanWords[i + 1]) cands.add(norm(cleanWords[i] + cleanWords[i + 1]));
        if (cleanWords[i + 1] && cleanWords[i + 2]) {
          cands.add(norm(cleanWords[i] + cleanWords[i + 1] + cleanWords[i + 2]));
        }
      }
    }
    return Array.from(cands).filter(c => c.length >= 3);
  }

  /** Procura a Bloodline correspondente em um texto do OCR ou Teste Manual */
  function matchBloodlineText(rawText, isManual) {
    if (isManual) {
      const q = norm(rawText);
      if (!q) return null;
      if (BY_KEY[q]) return { b: BY_KEY[q], score: 1 };
      let bestManual = null;
      for (const b of BLOODLINES) {
        for (const k of b.keys) {
          let s = similarity(q, k);
          if (k.includes(q) && q.length >= 3) s = Math.max(s, 0.82);
          if (s >= 0.65 && (!bestManual || s > bestManual.score)) {
            bestManual = { b, score: s };
          }
        }
      }
      return bestManual;
    }

    const candidates = extractCandidates(rawText);
    if (!candidates.length) return null;

    let best = null;
    for (const cand of candidates) {
      if (BY_KEY[cand]) {
        const b = BY_KEY[cand];
        if (!best || 1 > best.score || cand.length > best.matchedLen) {
          best = { b, score: 1, matchedLen: cand.length };
        }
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

  /* ==================== 3. NOTA E DECISÃO CONFORME OBJETIVO ==================== */
  const $ = id => document.getElementById(id);

  function activeScore(b) {
    const mode = $('goalMode') ? $('goalMode').value : 'overall';
    if (mode === 'pve') return Number(((b.farm + b.boss) / 2).toFixed(1));
    if (mode === 'boss') return b.boss;
    if (mode === 'pvp') return b.pvp;
    return b.score;
  }

  function getVerdict(b) {
    const s = activeScore(b);
    const minVal = parseFloat($('lockMin') ? $('lockMin').value : '7.5');
    const lockMin = Number.isFinite(minVal) ? minVal : 7.5;
    // Comuns de 7.29% / 3.65% nunca disparam "TRAVAR!" para não gastar trava à toa
    const isVeryCommon = b.rarity.startsWith('7.29%') || b.rarity.startsWith('3.65%');
    if (!isVeryCommon && s >= lockMin) return 'lock';
    if (s >= lockMin - 1.5) return 'maybe';
    return 'spin';
  }

  /* ==================== 4. WEB AUDIO API (COM PROTEÇÃO ANTI-ERRO) ==================== */
  let audioCtx = null;
  let muted = false;

  function ensureAudio() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      return audioCtx;
    } catch (_) {
      return null;
    }
  }

  function playTone(freq, delay, dur, type, vol) {
    const ctx = ensureAudio();
    if (!ctx) return;
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = ctx.currentTime + delay;
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(vol || 0.22, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    } catch (_) { /* ignora bloqueio de autoplay */ }
  }

  function playAlert(verdict, topTier) {
    if (muted) return;
    if (verdict === 'lock' && topTier) {
      // S+ / Meta: 3 tons agudos crescentes vibrantes
      playTone(880, 0.00, 0.12, 'triangle', 0.28);
      playTone(1174.66, 0.13, 0.12, 'triangle', 0.28);
      playTone(1567.98, 0.26, 0.28, 'triangle', 0.32);
    } else if (verdict === 'lock' || verdict === 'maybe') {
      // Tier A / Boa: 2 tons suaves
      playTone(659.25, 0.00, 0.16, 'sine', 0.22);
      playTone(880.00, 0.18, 0.24, 'sine', 0.24);
    }
  }

  /* ==================== 5. CAPTURA DE TELA & 2 ÁREAS (ROI) ==================== */
  const video = $('video');
  const overlay = $('overlay');
  const octx = overlay.getContext('2d');

  const AREA_COLORS = { 1: '#ff3b5c', 2: '#facc15' };
  const LS_ROIS = 'shindoSpin_rois_v3';
  const LS_MEM = 'shindoSpin_vismem_v3';

  let stream = null;
  let monitoring = false;
  let loopTimer = null;
  let activeArea = 1;
  let rois = { 1: null, 2: null };

  // Canvases auxiliares reutilizados (zero vazamento de memória)
  const work1 = document.createElement('canvas');
  const work2 = document.createElement('canvas');
  const combined = document.createElement('canvas');
  const sigCanvas = document.createElement('canvas');
  sigCanvas.width = 16;
  sigCanvas.height = 16;
  const sigCtx = sigCanvas.getContext('2d', { willReadFrequently: true });

  let worker = null;
  let workerReady = false;
  let prevSigs = { 1: null, 2: null };
  let visualMem = []; // [{ key, area, px }]
  let currentResult = null;
  let lastAnnouncedKey = null;
  let sawSpinOrIdleSinceLast = true;
  const historyList = [];

  async function selectWindow() {
    try {
      stopStream();
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { cursor: 'never' },
        audio: false
      });
      video.srcObject = stream;
      $('placeholder').style.display = 'none';
      $('btnToggle').disabled = false;

      const track = stream.getVideoTracks()[0];
      if (track) {
        track.onended = () => resetCaptureUI();
      }
      video.onloadedmetadata = () => {
        resizeOverlay();
        renderPreviewsOnly();
      };
      if (!currentResult) {
        setNeutralCard('JANELA CONECTADA!', 'Desenhe a Área 1 e/ou Área 2 sobre onde aparece a Bloodline e clique em Iniciar Monitoramento.');
      }
    } catch (err) {
      console.warn('Captura cancelada pelo usuário:', err);
    }
  }

  function stopStream() {
    if (stream) {
      stream.getTracks().forEach(t => {
        t.onended = null;
        t.stop();
      });
      stream = null;
    }
    video.srcObject = null;
  }

  function resetCaptureUI() {
    stopMonitoring();
    stopStream();
    $('placeholder').style.display = '';
    $('btnToggle').disabled = true;
    drawOverlay();
    if (!currentResult) {
      setNeutralCard('AGUARDANDO CAPTURA...', 'Compartilhamento encerrado. Clique em "Selecionar Janela do Roblox" para reconectar.');
    }
  }

  /** Calcula retângulo real do vídeo considerando object-fit: contain (letterboxing) */
  function getVideoDisplayRect() {
    const r = overlay.getBoundingClientRect();
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh || !r.width || !r.height) {
      return { x: 0, y: 0, w: r.width || 1, h: r.height || 1 };
    }
    const scale = Math.min(r.width / vw, r.height / vh);
    const w = vw * scale;
    const h = vh * scale;
    return { x: (r.width - w) / 2, y: (r.height - h) / 2, w, h };
  }

  const clamp01 = v => Math.min(1, Math.max(0, v));

  function pointerToNorm(e) {
    const r = overlay.getBoundingClientRect();
    const vr = getVideoDisplayRect();
    return {
      x: clamp01((e.clientX - r.left - vr.x) / vr.w),
      y: clamp01((e.clientY - r.top - vr.y) / vr.h)
    };
  }

  function resizeOverlay() {
    const r = overlay.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    overlay.width = Math.max(1, Math.round(r.width * dpr));
    overlay.height = Math.max(1, Math.round(r.height * dpr));
    drawOverlay();
  }

  function drawOverlay() {
    const dpr = window.devicePixelRatio || 1;
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const r = overlay.getBoundingClientRect();
    octx.clearRect(0, 0, r.width, r.height);

    const vr = getVideoDisplayRect();
    [1, 2].forEach(idx => {
      const q = rois[idx];
      if (!q) return;
      const x = vr.x + q.x * vr.w;
      const y = vr.y + q.y * vr.h;
      const w = q.w * vr.w;
      const h = q.h * vr.h;
      const color = AREA_COLORS[idx];

      octx.fillStyle = idx === 1 ? 'rgba(255, 59, 92, 0.14)' : 'rgba(250, 204, 21, 0.14)';
      octx.fillRect(x, y, w, h);

      octx.strokeStyle = color;
      octx.lineWidth = 2.2;
      octx.setLineDash([6, 4]);
      octx.strokeRect(x, y, w, h);
      octx.setLineDash([]);

      octx.fillStyle = color;
      octx.font = 'bold 12px system-ui, sans-serif';
      octx.fillText(`Área ${idx}`, x + 4, y > 16 ? y - 5 : y + 14);
    });
  }

  let dragOrigin = null;
  overlay.addEventListener('pointerdown', e => {
    if (!video.videoWidth) return;
    overlay.setPointerCapture(e.pointerId);
    dragOrigin = pointerToNorm(e);
  });

  overlay.addEventListener('pointermove', e => {
    if (!dragOrigin) return;
    const p = pointerToNorm(e);
    rois[activeArea] = {
      x: Math.min(dragOrigin.x, p.x),
      y: Math.min(dragOrigin.y, p.y),
      w: Math.abs(p.x - dragOrigin.x),
      h: Math.abs(p.y - dragOrigin.y)
    };
    drawOverlay();
  });

  function finishDrag() {
    if (!dragOrigin) return;
    dragOrigin = null;
    const q = rois[activeArea];
    if (q && (q.w < 0.008 || q.h < 0.008)) {
      rois[activeArea] = null;
    }
    saveROIs();
    drawOverlay();
    renderPreviewsOnly();
  }
  overlay.addEventListener('pointerup', finishDrag);
  overlay.addEventListener('pointercancel', finishDrag);
  window.addEventListener('resize', resizeOverlay);
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(resizeOverlay).observe(overlay);
  }

  function setActiveArea(idx) {
    activeArea = idx;
    $('btnArea1').classList.toggle('active', idx === 1);
    $('btnArea2').classList.toggle('active', idx === 2);
  }

  function saveROIs() {
    try { localStorage.setItem(LS_ROIS, JSON.stringify(rois)); } catch (_) {}
  }

  function loadROIs() {
    try {
      const parsed = JSON.parse(localStorage.getItem(LS_ROIS));
      [1, 2].forEach(idx => {
        const q = parsed && parsed[idx];
        if (q && [q.x, q.y, q.w, q.h].every(v => typeof v === 'number' && Number.isFinite(v))) {
          rois[idx] = q;
        }
      });
    } catch (_) {}
  }

  /* ==================== 6. PRÉ-PROCESSAMENTO & ASSINATURA VISUAL ==================== */
  function computeSignature(roi) {
    if (!roi || !video.videoWidth) return null;
    const sx = roi.x * video.videoWidth;
    const sy = roi.y * video.videoHeight;
    const sw = Math.max(2, roi.w * video.videoWidth);
    const sh = Math.max(2, roi.h * video.videoHeight);

    sigCtx.drawImage(video, sx, sy, sw, sh, 0, 0, 16, 16);
    const data = sigCtx.getImageData(0, 0, 16, 16).data;
    const px = new Array(16 * 16 * 3);
    let sum = 0;
    let k = 0;
    for (let i = 0; i < data.length; i += 4) {
      px[k++] = data[i];
      px[k++] = data[i + 1];
      px[k++] = data[i + 2];
      sum += data[i] + data[i + 1] + data[i + 2];
    }
    const mean = sum / px.length;
    let variance = 0;
    for (let i = 0; i < px.length; i++) variance += (px[i] - mean) ** 2;
    const std = Math.sqrt(variance / px.length);
    return { px, std };
  }

  function ncc(a, b) {
    if (!a || !b || a.length !== b.length) return 0;
    const n = a.length;
    let ma = 0, mb = 0;
    for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
    ma /= n; mb /= n;
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < n; i++) {
      const xa = a[i] - ma;
      const xb = b[i] - mb;
      num += xa * xb;
      da += xa * xa;
      db += xb * xb;
    }
    return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
  }

  /** Amplia 2x, realça texto colorido/branco, binariza e atualiza prévia */
  function preprocessArea(idx, targetCanvas) {
    const roi = rois[idx];
    const prevCanvas = $('prev' + idx);
    const pctx = prevCanvas.getContext('2d');

    if (!roi || !video.videoWidth) {
      pctx.fillStyle = '#0e1424';
      pctx.fillRect(0, 0, prevCanvas.width, prevCanvas.height);
      pctx.fillStyle = '#8a96b3';
      pctx.font = '12px system-ui, sans-serif';
      pctx.fillText(`Área ${idx} não selecionada`, 14, 38);
      return null;
    }

    const sx = roi.x * video.videoWidth;
    const sy = roi.y * video.videoHeight;
    const sw = Math.max(2, roi.w * video.videoWidth);
    const sh = Math.max(2, roi.h * video.videoHeight);

    targetCanvas.width = Math.min(1400, Math.max(40, Math.round(sw * 2)));
    targetCanvas.height = Math.min(500, Math.max(24, Math.round(sh * 2)));
    const ctx = targetCanvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, targetCanvas.width, targetCanvas.height);

    const img = ctx.getImageData(0, 0, targetCanvas.width, targetCanvas.height);
    const d = img.data;
    const thr = Number($('threshold').value) || 135;
    const inv = $('invert').checked;
    const boost = $('colorBoost').checked;

    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      // max(R,G,B) preserva nomes vermelhos, roxos, azuis, dourados e brancos do Shindo Life!
      const lum = boost ? Math.max(r, g, b) : (0.299 * r + 0.587 * g + 0.114 * b);
      let bin = lum >= thr ? 255 : 0;
      if (inv) bin = 255 - bin;
      d[i] = d[i + 1] = d[i + 2] = bin;
      d[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);

    // Atualiza caixa de prévia mantendo proporção
    pctx.fillStyle = '#ffffff';
    pctx.fillRect(0, 0, prevCanvas.width, prevCanvas.height);
    const scale = Math.min(prevCanvas.width / targetCanvas.width, prevCanvas.height / targetCanvas.height);
    const dw = targetCanvas.width * scale;
    const dh = targetCanvas.height * scale;
    pctx.drawImage(targetCanvas, (prevCanvas.width - dw) / 2, (prevCanvas.height - dh) / 2, dw, dh);

    return targetCanvas;
  }

  function renderPreviewsOnly() {
    if (!video.videoWidth) return;
    preprocessArea(1, work1);
    preprocessArea(2, work2);
  }

  /** Empilha Área 1 e Área 2 em um único canvas para o Tesseract ler ambas de uma só vez */
  function buildCombinedCanvas(c1, c2) {
    if (c1 && !c2) return c1;
    if (!c1 && c2) return c2;
    if (!c1 && !c2) return null;

    const pad = 22;
    combined.width = Math.max(c1.width, c2.width) + pad * 2;
    combined.height = c1.height + c2.height + pad * 3;
    const ctx = combined.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, combined.width, combined.height);
    ctx.drawImage(c1, pad, pad);
    ctx.drawImage(c2, pad, c1.height + pad * 2);
    return combined;
  }

  /* ==================== 7. MEMÓRIA VISUAL AUTOMÁTICA ==================== */
  function loadVisualMem() {
    try {
      const m = JSON.parse(localStorage.getItem(LS_MEM));
      if (Array.isArray(m)) visualMem = m;
    } catch (_) {}
    updateMemBadge();
  }

  function saveVisualMem() {
    try { localStorage.setItem(LS_MEM, JSON.stringify(visualMem)); } catch (_) {}
    updateMemBadge();
  }

  function updateMemBadge() {
    if ($('memCount')) $('memCount').textContent = `${visualMem.length} salvas`;
  }

  function rememberVisual(bKey, areaIdx, sig) {
    if (!sig || sig.std < 8) return;
    // Evita duplicar assinatura quase idêntica
    for (const item of visualMem) {
      if (item.area === areaIdx && ncc(item.px, sig.px) >= 0.97) {
        item.key = bKey;
        return;
      }
    }
    visualMem.push({ key: bKey, area: areaIdx, px: sig.px });
    if (visualMem.length > 180) visualMem.shift();
    saveVisualMem();
  }

  function lookupVisualMem(sigs) {
    let best = null;
    for (const item of visualMem) {
      const s = sigs[item.area];
      if (!s || s.std < 8) continue;
      const corr = ncc(s.px, item.px);
      if (corr >= 0.96 && (!best || corr > best.score)) {
        const b = BY_KEY[item.key];
        if (b) best = { b, score: corr, fromVisual: true };
      }
    }
    return best;
  }

  /* ==================== 8. MOTOR TESSERACT OCR (SINGLE WORKER) ==================== */
  async function initOCR() {
    if (typeof Tesseract === 'undefined') {
      $('ocrState').textContent = 'offline (Teste Manual ativo)';
      return;
    }
    try {
      $('ocrState').textContent = 'carregando motor OCR...';
      worker = await Tesseract.createWorker('eng');
      await worker.setParameters({
        tessedit_char_whitelist: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789- ',
        tessedit_pageseg_mode: '6' // Bloco uniforme: lê Área 1 e Área 2 em uma passada
      });
      workerReady = true;
      $('ocrState').textContent = 'pronto ✓';
    } catch (err) {
      console.error('Erro ao iniciar Tesseract:', err);
      $('ocrState').textContent = 'erro no OCR (veja console)';
    }
  }

  function startMonitoring() {
    if (!stream) return;
    monitoring = true;
    ensureAudio();
    $('btnToggle').textContent = '⏸️ Pausar Monitoramento';
    $('btnToggle').classList.add('running');
    scheduleNext(80);
  }

  function stopMonitoring() {
    monitoring = false;
    clearTimeout(loopTimer);
    $('btnToggle').textContent = '▶️ Iniciar Monitoramento';
    $('btnToggle').classList.remove('running');
    if (workerReady) $('ocrState').textContent = 'pausado';
  }

  function scheduleNext(ms) {
    clearTimeout(loopTimer);
    if (monitoring) loopTimer = setTimeout(runCycle, ms);
  }

  async function runCycle() {
    if (!monitoring) return;

    if (!rois[1] && !rois[2]) {
      $('ocrState').textContent = 'desenhe a Área 1 ou Área 2';
      scheduleNext(500);
      return;
    }

    const sigs = {
      1: computeSignature(rois[1]),
      2: computeSignature(rois[2])
    };
    const c1 = preprocessArea(1, work1);
    const c2 = preprocessArea(2, work2);

    // Verifica se a imagem está girando rapidamente (animação da roleta)
    const sims = [];
    [1, 2].forEach(idx => {
      if (sigs[idx] && prevSigs[idx]) sims.push(ncc(sigs[idx].px, prevSigs[idx].px));
    });
    prevSigs = sigs;

    const isMoving = sims.length > 0 && Math.min(...sims) < 0.87;
    if (isMoving) {
      sawSpinOrIdleSinceLast = true;
      $('ocrState').textContent = '🎰 girando roleta...';
      if (currentResult) $('pinBadge').hidden = false;
      scheduleNext(160); // Checa de novo bem rápido assim que parar!
      return;
    }

    let detected = lookupVisualMem(sigs);
    let rawDisplay = '';

    if (!detected && workerReady) {
      const target = buildCombinedCanvas(c1, c2);
      if (target) {
        try {
          $('ocrState').textContent = 'lendo tela...';
          const { data } = await worker.recognize(target);
          if (!monitoring) return;
          rawDisplay = (data.text || '').replace(/\s+/g, ' ').trim();
          detected = matchBloodlineText(data.text || '', false);
          $('ocrState').textContent = 'monitorando ✓';

          // Se o OCR reconheceu com alta confiança, salva na memória visual automaticamente!
          if (detected && detected.score >= 0.90) {
            if (sigs[1]) rememberVisual(detected.b.key, 1, sigs[1]);
            if (sigs[2]) rememberVisual(detected.b.key, 2, sigs[2]);
          }
        } catch (err) {
          console.error('Erro durante reconhecimento:', err);
        }
      }
    } else if (detected && detected.fromVisual) {
      rawDisplay = `[Memória Visual] ${detected.b.name}`;
      $('ocrState').textContent = 'monitorando (visual) ✓';
    }

    $('rawText').textContent = rawDisplay || '(sem texto / aguardando giro)';
    $('similarity').textContent = detected ? `${Math.round(detected.score * 100)}%` : '—';

    if (detected) {
      const b = detected.b;
      const isNewOrRespinned = (b.key !== lastAnnouncedKey) || sawSpinOrIdleSinceLast;
      const shouldSound = b.key !== lastAnnouncedKey || sawSpinOrIdleSinceLast;

      showBloodline(b, {
        announce: isNewOrRespinned,
        playAudio: shouldSound,
        pinned: false
      });
      lastAnnouncedKey = b.key;
      sawSpinOrIdleSinceLast = false;
    } else {
      // Nenhum nome válido (ex: apareceu "Click to Spin" / ícone de girar de novo):
      // CONGELA o último resultado válido na tela em vez de apagar!
      sawSpinOrIdleSinceLast = true;
      if (currentResult) {
        $('pinBadge').hidden = false;
      }
    }

    scheduleNext(Number($('interval').value) || 400);
  }

  /* ==================== 9. PAINEL DE DECISÃO & HISTÓRICO ==================== */
  function setNeutralCard(title, roleText) {
    currentResult = null;
    $('statusCard').className = 'card status neutral';
    $('pinBadge').hidden = true;
    $('statusTitle').textContent = title;
    $('statusName').textContent = '—';
    $('statusScorePill').hidden = true;
    $('statusRole').textContent = roleText;
    $('metricsGrid').hidden = true;
    $('statusNote').textContent = '';
  }

  function showBloodline(b, opts = {}) {
    currentResult = b;
    const verdict = getVerdict(b);
    const s = activeScore(b);
    const goalLabel = $('goalMode').selectedOptions[0].text.split('(')[0].trim();

    $('pinBadge').hidden = !opts.pinned;
    $('statusScorePill').hidden = false;
    $('metricsGrid').hidden = false;

    $('statusName').textContent = `${b.name} (${b.category})`;
    $('statusScorePill').textContent = `Nota ${s.toFixed(1)} / 10 · ${goalLabel}`;
    $('statusRole').textContent = `🎯 Melhor uso: ${b.bestFor}`;
    $('mFarm').textContent = `${b.farm.toFixed(1)} / 10`;
    $('mBoss').textContent = `${b.boss.toFixed(1)} / 10`;
    $('mPvp').textContent = `${b.pvp.toFixed(1)} / 10`;
    $('mRarity').textContent = b.rarity;
    $('statusNote').textContent = b.note;

    if (verdict === 'lock') {
      $('statusCard').className = 'card status lock';
      $('statusTitle').textContent = s >= 8.8 ? '🛑 PARE AGORA! TRAVAR (META S+)' : '✅ BOA! VALE TRAVAR!';
    } else if (verdict === 'maybe') {
      $('statusCard').className = 'card status maybe';
      $('statusTitle').textContent = '⚡ RAZOÁVEL — SÓ TRAVE COM POUCOS SPINS';
    } else {
      $('statusCard').className = 'card status reroll';
      $('statusTitle').textContent = '🔄 PODE GIRAR DE NOVO';
    }

    if (opts.playAudio) {
      playAlert(verdict, s >= 8.8);
    }
    if (opts.announce) {
      addHistory(b, verdict, s);
    }
  }

  function addHistory(b, verdict, shownScore) {
    // Evita repetir a mesma entrada seguida sem necessidade
    if (historyList[0] && historyList[0].key === b.key) {
      historyList[0].time = new Date().toLocaleTimeString('pt-BR');
    } else {
      historyList.unshift({
        key: b.key,
        name: b.name,
        verdict,
        score: shownScore,
        time: new Date().toLocaleTimeString('pt-BR')
      });
      if (historyList.length > 10) historyList.pop();
    }
    renderHistory();
  }

  function renderHistory() {
    const ul = $('history');
    ul.innerHTML = '';
    if (!historyList.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = 'Nenhuma Bloodline detectada ainda.';
      ul.appendChild(li);
      return;
    }
    historyList.forEach(item => {
      const li = document.createElement('li');
      const left = document.createElement('span');
      left.textContent = `${item.time} — ${item.name}`;

      const right = document.createElement('span');
      right.className = `tag ${item.verdict}`;
      const label = item.verdict === 'lock' ? 'TRAVAR' : item.verdict === 'maybe' ? 'Talvez' : 'Girar';
      right.textContent = `${item.score.toFixed(1)}/10 · ${label}`;

      li.append(left, right);
      li.onclick = () => {
        const b = BY_KEY[item.key];
        if (b) showBloodline(b, { announce: false, playAudio: false, pinned: false });
      };
      ul.appendChild(li);
    });
  }

  /* ==================== 10. GUIA COMPLETO & TESTE MANUAL ==================== */
  function renderTable() {
    const query = norm($('filter').value);
    const vFilter = $('filterVerdict').value;
    const tbody = $('blTable').querySelector('tbody');
    tbody.innerHTML = '';

    const rows = BLOODLINES
      .map(b => ({ b, s: activeScore(b), v: getVerdict(b) }))
      .filter(item => {
        if (vFilter !== 'all' && item.v !== vFilter) return false;
        if (!query) return true;
        return item.b.keys.some(k => k.includes(query)) ||
               norm(item.b.bestFor).includes(query) ||
               norm(item.b.category).includes(query) ||
               norm(item.b.note).includes(query);
      })
      .sort((a, b) => b.s - a.s);

    const frag = document.createDocumentFragment();
    for (const { b, s, v } of rows) {
      const tr = document.createElement('tr');
      const cells = [
        `${b.name}`,
        s.toFixed(1),
        b.farm.toFixed(1),
        b.boss.toFixed(1),
        b.pvp.toFixed(1),
        b.bestFor
      ];
      cells.forEach(val => {
        const td = document.createElement('td');
        td.textContent = val;
        tr.appendChild(td);
      });
      const tdDec = document.createElement('td');
      tdDec.className = `d-${v}`;
      tdDec.textContent = v === 'lock' ? 'TRAVAR' : v === 'maybe' ? 'Situacional' : 'Girar';
      tr.appendChild(tdDec);

      tr.onclick = () => {
        $('rawText').textContent = `[Guia] ${b.name}`;
        $('similarity').textContent = '100%';
        showBloodline(b, { announce: false, playAudio: true, pinned: false });
      };
      frag.appendChild(tr);
    }
    tbody.appendChild(frag);
  }

  function runManualTest() {
    const inputVal = $('manual').value.trim();
    if (!inputVal) {
      $('manual').focus();
      return;
    }
    ensureAudio();
    const res = matchBloodlineText(inputVal, true);
    $('rawText').textContent = `[Teste Manual] ${inputVal}`;
    if (!res) {
      $('similarity').textContent = '0%';
      setNeutralCard('NOME NÃO ENCONTRADO', `Não encontrei "${inputVal}" entre as 171 Bloodlines. Verifique a grafia ou clique na tabela abaixo.`);
      return;
    }
    $('similarity').textContent = `${Math.round(res.score * 100)}%`;
    showBloodline(res.b, { announce: true, playAudio: true, pinned: false });
  }

  function populateAutocomplete() {
    const dl = $('blnames');
    dl.innerHTML = '';
    const frag = document.createDocumentFragment();
    BLOODLINES.forEach(b => {
      const opt = document.createElement('option');
      opt.value = b.name;
      opt.label = `Nota ${b.score.toFixed(1)} — ${b.bestFor}`;
      frag.appendChild(opt);
    });
    dl.appendChild(frag);
  }

  /* ==================== 11. EVENTOS & INICIALIZAÇÃO ==================== */
  $('btnSelect').addEventListener('click', selectWindow);
  $('btnToggle').addEventListener('click', () => (monitoring ? stopMonitoring() : startMonitoring()));
  $('btnSound').addEventListener('click', () => {
    const prevMuted = muted;
    muted = false;
    ensureAudio();
    playAlert('lock', true);
    setTimeout(() => {
      playAlert('maybe', false);
      muted = prevMuted;
    }, 650);
  });
  $('btnMute').addEventListener('click', () => {
    muted = !muted;
    $('btnMute').textContent = muted ? '🔇 Som mutado' : '🔊 Som ligado';
  });

  $('btnArea1').addEventListener('click', () => setActiveArea(1));
  $('btnArea2').addEventListener('click', () => setActiveArea(2));
  $('btnClear1').addEventListener('click', () => { rois[1] = null; saveROIs(); drawOverlay(); renderPreviewsOnly(); });
  $('btnClear2').addEventListener('click', () => { rois[2] = null; saveROIs(); drawOverlay(); renderPreviewsOnly(); });
  $('btnClear').addEventListener('click', () => { rois = { 1: null, 2: null }; saveROIs(); drawOverlay(); renderPreviewsOnly(); });

  $('threshold').addEventListener('input', e => {
    $('thrVal').textContent = e.target.value;
    renderPreviewsOnly();
  });
  $('invert').addEventListener('change', renderPreviewsOnly);
  $('colorBoost').addEventListener('change', renderPreviewsOnly);

  const refreshCalculations = () => {
    renderTable();
    if (currentResult) {
      showBloodline(currentResult, { announce: false, playAudio: false, pinned: !$('pinBadge').hidden });
    }
  };
  $('goalMode').addEventListener('change', refreshCalculations);
  $('lockMin').addEventListener('input', refreshCalculations);
  $('filter').addEventListener('input', renderTable);
  $('filterVerdict').addEventListener('change', renderTable);

  $('btnManual').addEventListener('click', runManualTest);
  $('manual').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      runManualTest();
    }
  });
  $('btnClearHist').addEventListener('click', () => {
    historyList.length = 0;
    renderHistory();
  });

  // Inicialização
  loadROIs();
  loadVisualMem();
  populateAutocomplete();
  renderTable();
  resizeOverlay();
  initOCR();
})();
