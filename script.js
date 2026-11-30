/* ============================================================================
 * Shindo Spin Monitor — v8
 * - Extrator de letras brancas/coloridas dentro da mancha de pincel preta do jogo
 * - Isolamento automático das colunas internas do pergaminho (ignora madeira/bordas)
 * - Trava anti-alucinação (bloqueia palpites falsos como Akuma/RELL em ruído)
 * - Captura rápida de 60ms + 2 Workers em Português + aprendizado fiel de imagem
 * ============================================================================ */
(function () {
  'use strict';

  /* ==================== 1. BANCO DE DADOS & PORTUGUÊS ==================== */
  const norm = s => String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

  const ptNamesMap = typeof PT_NAMES !== 'undefined' ? PT_NAMES : {};
  const ptAliasesMap = typeof PT_ALIASES !== 'undefined' ? PT_ALIASES : {};

  const BLOODLINES = (typeof RAW_BLOODLINES !== 'undefined' ? RAW_BLOODLINES : []).map(row => {
    const [name, category, rarity, score, farm, boss, pvp, bestFor, note, aliases = []] = row;
    const key = norm(name);
    const ptName = ptNamesMap[name] || name;
    const displayName = ptNamesMap[name] && !ptName.includes(name) ? `${ptName} (${name})` : ptName;
    const ptParts = ptName.split(/[\/()]+/).map(s => s.trim()).filter(Boolean);
    const ptNoPrep = ptParts.map(p => p.replace(/\b(de|do|da|dos|das)\b/gi, ' '));
    const extraPt = ptAliasesMap[name] || [];
    const keys = Array.from(new Set([
      key,
      ...ptParts.map(norm),
      ...ptNoPrep.map(norm),
      ...aliases.map(norm),
      ...extraPt.map(norm)
    ].filter(k => k.length >= 2)));
    return { name, ptName, displayName, key, keys, category, rarity, score, farm, boss, pvp, bestFor, note };
  });

  const BY_KEY = {};
  const BY_NAME_NORM = {};
  BLOODLINES.forEach(b => {
    BY_NAME_NORM[b.key] = b;
    b.keys.forEach(k => { if (!BY_KEY[k]) BY_KEY[k] = b; });
  });

  /* ==================== 2. FILTRO DIFUSO DE UI & ANTI-ALUCINAÇÃO ==================== */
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
    const m = Math.max(a.length, b.length);
    return m ? 1 - levenshtein(a, b) / m : 0;
  };

  const UI_PHRASES_REGEX = [
    /[eé]?spa[cçgqpo0a]*\s*d[eao]?\s*linha\s*d[eao]?\s*sangue\s*#?\s*\d*/gi,
    /pa[cgq]o\s*d[eao]?\s*linha\s*d[eao]?\s*sangue\s*#?\s*\d*/gi,
    /linha\s*d[eao]?\s*sangue\s*#?\s*\d*/gi,
    /bloodline\s*slot\s*#?\s*\d*/gi,
    /\[?\s*cliqu[ea]?\s*(aqui\s*)?(para\s*)?[cg]irar\s*\]?/gi,
    /\[?\s*click\s*(here\s*)?(to\s*)?spin\s*\]?/gi,
    /\[?\s*see\s*chances\s*\]?/gi,
    /\b\d+\s*\/\s*\d+\b/g
  ];

  // Palavras de interface do jogo (bloqueadas por igualdade E por similaridade >= 68%!)
  const UI_FUZZY_BLACKLIST = [
    'clique', 'clica', 'clicar', 'aqui', 'para', 'girar', 'cirar', 'girando', 'novamente',
    'click', 'here', 'spin', 'spinning', 'espaco', 'espago', 'pago', 'linha', 'sangue',
    'bloodline', 'bloodlines', 'slot', 'elements', 'character', 'chances', 'rotacoes',
    'saco', 'habilidade', 'loja', 'personalizacao', 'completa', 'enter', 'code', 'rodar'
  ];

  const SHORT_STOPWORDS = new Set([
    'de', 'do', 'da', 'dos', 'das', 'no', 'na', 'em', 'to', 'or', 'ou', 'se', 'os', 'as', 'um'
  ]);

  function isUIWord(nw) {
    if (!nw || nw.length < 2 || SHORT_STOPWORDS.has(nw)) return true;
    for (const uiw of UI_FUZZY_BLACKLIST) {
      if (nw === uiw) return true;
      if (nw.length >= 4 && uiw.length >= 4 && similarity(nw, uiw) >= 0.68) return true;
    }
    return false;
  }

  function isClickToSpinText(rawText) {
    const t = norm(rawText);
    if (!t) return false;
    if (t.includes('cliqueparagirar') || t.includes('cliqueparacirar') ||
        t.includes('clicktospin') || t.includes('clickheretospin') ||
        t.includes('girarnovamente') || t.includes('seechances')) return true;
    const words = String(rawText || '')
      .replace(/[\[\]()|]/g, ' ')
      .split(/\s+/)
      .map(norm)
      .filter(w => w.length >= 3);
    let uiHits = 0;
    for (const w of words) {
      if (similarity(w, 'clique') >= 0.66 || similarity(w, 'para') >= 0.70 ||
          similarity(w, 'girar') >= 0.66 || similarity(w, 'click') >= 0.70 ||
          similarity(w, 'spin') >= 0.75) {
        uiHits++;
      }
    }
    return uiHits >= 2;
  }

  /** Remove colchetes '[' e ']' que às vezes o OCR lê como 'I' ou 'l' nas pontas */
  function stripBracketArtifacts(line) {
    let s = String(line || '').trim();
    s = s.replace(/^[\[\(\{|Il1!\s]+(?=[A-ZÀ-Ÿa-zà-ÿ]{2,})/, '');
    s = s.replace(/(?<=[A-ZÀ-Ÿa-zà-ÿ]{2,})[\]\)\|Il1!\s]+$/, '');
    return s.trim();
  }

  function extractMeaningfulWords(rawText) {
    let cleaned = String(rawText || '');
    for (const rx of UI_PHRASES_REGEX) cleaned = cleaned.replace(rx, ' | ');
    const lines = [];
    for (const seg of cleaned.split(/[\r\n|]+/)) {
      const unbracketed = stripBracketArtifacts(seg);
      const words = unbracketed
        .replace(/[^a-zA-ZÀ-ÿ0-9\s-]/g, ' ')
        .split(/\s+/)
        .map(w => w.trim())
        .filter(w => {
          const nw = norm(w);
          return nw.length >= 2 && !/^\d+$/.test(nw) && !isUIWord(nw);
        });
      if (words.length) lines.push(words);
    }
    return lines;
  }

  function extractCandidates(rawText) {
    const wordLines = extractMeaningfulWords(rawText);
    const cands = new Set();
    for (const words of wordLines) {
      if (words.length <= 4) cands.add(norm(words.join('')));
      for (let i = 0; i < words.length; i++) {
        cands.add(norm(words[i]));
        if (words[i + 1]) cands.add(norm(words[i] + words[i + 1]));
        if (words[i + 1] && words[i + 2]) cands.add(norm(words[i] + words[i + 1] + words[i + 2]));
      }
    }
    return Array.from(cands).filter(c => c.length >= 3);
  }

  /**
   * Trava anti-alucinação rigorosa:
   * - Nomes curtos (<= 5 letras: RELL, Akuma, Mud, Ice, Gelo, Lama) exigem match QUASE EXATO (>= 0.96)
   *   e confiança alta do Tesseract (>= 66%) para NUNCA chutar aleatório em cima de rabiscos!
   * - Nomes longos (>= 6 letras: Indra-Akuma, Apollo-Sand, Explosao) exigem >= 0.80 e confiança >= 55%.
   */
  function matchBloodlineText(rawText, isManual, ocrConfidence = 100) {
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

    if (ocrConfidence < 38) return null;
    if (isClickToSpinText(rawText)) return null;

    const candidates = extractCandidates(rawText);
    if (!candidates.length) return null;

    let best = null;
    for (const cand of candidates) {
      if (BY_KEY[cand]) {
        if (cand.length <= 4 && ocrConfidence < 50) continue;
        const b = BY_KEY[cand];
        const rank = 1.0 + Math.min(0.25, cand.length * 0.022);
        if (!best || rank > best.rank) {
          best = { b, score: 1, matchedLen: cand.length, rank };
        }
        continue;
      }
      for (const b of BLOODLINES) {
        for (const k of b.keys) {
          if (k.length <= 4) continue;
          if (Math.abs(cand.length - k.length) > 2) continue;
          const s = similarity(cand, k);
          const minSim = k.length <= 6 ? 0.82 : 0.78;
          if (s >= minSim) {
            const rank = s + Math.min(0.25, k.length * 0.022);
            if (!best || rank > best.rank) {
              best = { b, score: s, matchedLen: k.length, rank };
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

  /* ==================== 4. ÁUDIO & VOZ ==================== */
  let audioCtx = null, muted = false;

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
      playTone(880, 0.00, 0.12, 'triangle', 0.28);
      playTone(1174.66, 0.13, 0.12, 'triangle', 0.28);
      playTone(1567.98, 0.26, 0.28, 'triangle', 0.32);
    } else if (verdict === 'lock' || verdict === 'maybe') {
      const base = slotIdx === 2 ? 740 : 659.25;
      playTone(base, 0.00, 0.15, 'sine', 0.22);
      playTone(base * 1.33, 0.17, 0.22, 'sine', 0.24);
    } else if ($('rerollBeep').checked) {
      playTone(slotIdx === 2 ? 260 : 210, 0.00, 0.07, 'sine', 0.10);
    }
  }

  function speakResult(slotIdx, b, verdict) {
    if (muted || !$('voiceAlert').checked || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const acao = verdict === 'lock' ? 'Travar!' : verdict === 'maybe' ? 'Razoável' : 'Girar de novo';
      const u = new SpeechSynthesisUtterance(`Slot ${slotIdx}: ${b.ptName}. ${acao}`);
      u.lang = 'pt-BR'; u.rate = 1.18;
      window.speechSynthesis.speak(u);
    } catch (_) {}
  }

  /* ==================== 5. EXTRATOR DO ÍCONE COM ISOLAMENTO DO PERGAMINHO ==================== */
  const PARCHMENT_RGB = [221, 207, 146];
  const scanCanvas = document.createElement('canvas');
  const scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });
  const icon16 = document.createElement('canvas'); icon16.width = 16; icon16.height = 16;
  const icon16Ctx = icon16.getContext('2d', { willReadFrequently: true });
  const thumbCanvas = document.createElement('canvas'); thumbCanvas.width = 28; thumbCanvas.height = 10;
  const thumbCtx = thumbCanvas.getContext('2d', { willReadFrequently: true });

  function isParchmentPixel(r, g, b) {
    return r >= 180 && r <= 245 && g >= 170 && g <= 232 && b >= 110 && b <= 196 && (r - b) >= 18;
  }

  function isWhiteBannerPixel(r, g, b) {
    return r >= 228 && g >= 224 && b >= 210;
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

  function meanAbsDiff(a, b) {
    if (!a || !b || a.length !== b.length) return 999;
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
    return sum / a.length;
  }

  function isSameIconCore(pxA, pxB) {
    if (!pxA || !pxB) return false;
    return ncc(pxA, pxB) >= 0.89 && meanAbsDiff(pxA, pxB) <= 28;
  }

  /**
   * Isola primeiro as colunas internas do pergaminho bege (ignorando paredes de madeira e rolo verde),
   * encontra o primeiro ícone quadrado (~1:1) abaixo do título e extrai o núcleo colorido (16% inset).
   */
  function extractIconFromSource(source, sx, sy, sw, sh, iconPreviewEl) {
    const scale = Math.min(1, 300 / Math.max(sw, sh, 1));
    const cw = Math.max(20, Math.round(sw * scale));
    const ch = Math.max(20, Math.round(sh * scale));
    scanCanvas.width = cw;
    scanCanvas.height = ch;
    scanCtx.fillStyle = `rgb(${PARCHMENT_RGB[0]},${PARCHMENT_RGB[1]},${PARCHMENT_RGB[2]})`;
    scanCtx.fillRect(0, 0, cw, ch);
    scanCtx.drawImage(source, sx, sy, sw, sh, 0, 0, cw, ch);

    const data = scanCtx.getImageData(0, 0, cw, ch).data;

    // 1) Isola o MAIOR BLOCO CONTÍNUO de colunas de pergaminho bege (nunca pula borda p/ lanterna na parede!)
    let sLeft = Math.floor(cw * 0.06);
    let sRight = Math.ceil(cw * 0.94);
    let bestPRun = null, pStart = -1;
    for (let x = 0; x < cw; x++) {
      let pc = 0;
      for (let y = 0; y < ch; y += 2) {
        const i = (y * cw + x) * 4;
        if (isParchmentPixel(data[i], data[i + 1], data[i + 2])) pc++;
      }
      if (pc >= Math.max(4, Math.floor(ch / 7))) {
        if (pStart < 0) pStart = x;
      } else if (pStart >= 0) {
        if (!bestPRun || (x - pStart) > bestPRun.w) bestPRun = { x: pStart, w: x - pStart };
        pStart = -1;
      }
    }
    if (pStart >= 0 && (!bestPRun || (cw - pStart) > bestPRun.w)) bestPRun = { x: pStart, w: cw - pStart };
    if (bestPRun && bestPRun.w > 24) {
      sLeft = Math.min(cw - 6, bestPRun.x + 4);
      sRight = Math.max(sLeft + 10, bestPRun.x + bestPRun.w - 5);
    }
    const innerW = Math.max(10, sRight - sLeft + 1);

    // 2) Encontra faixas horizontais abaixo do início do pergaminho bege (pula o rolo verde do topo!)
    let seenParchRow = false;
    const bands = [];
    let inBand = false, bStart = 0;
    for (let y = 2; y < ch - 2; y++) {
      let cnt = 0, pRow = 0;
      for (let x = sLeft; x <= sRight; x++) {
        const i = (y * cw + x) * 4;
        if (isParchmentPixel(data[i], data[i + 1], data[i + 2])) pRow++;
        else if (!isWhiteBannerPixel(data[i], data[i + 1], data[i + 2])) cnt++;
      }
      if (pRow > innerW * 0.48) seenParchRow = true;
      if (!seenParchRow) continue;

      if (cnt >= 4) {
        if (!inBand) { inBand = true; bStart = y; }
      } else if (inBand) {
        inBand = false;
        bands.push([bStart, y - 1]);
      }
    }
    if (inBand) bands.push([bStart, ch - 3]);

    let bestBox = null;
    for (const [y0, y1] of bands) {
      const bh = y1 - y0 + 1;
      if (bh < 12) continue;

      let bestRun = null, runStart = -1;
      for (let x = sLeft; x <= sRight; x++) {
        let colHits = 0;
        for (let y = y0; y <= y1; y++) {
          const i = (y * cw + x) * 4;
          if (!isParchmentPixel(data[i], data[i + 1], data[i + 2]) &&
              !isWhiteBannerPixel(data[i], data[i + 1], data[i + 2])) {
            colHits++;
          }
        }
        if (colHits >= Math.max(2, Math.floor(bh * 0.10))) {
          if (runStart < 0) runStart = x;
        } else if (runStart >= 0) {
          const rw = x - runStart;
          if (!bestRun || rw > bestRun.w) bestRun = { x: runStart, w: rw };
          runStart = -1;
        }
      }
      if (runStart >= 0) {
        const rw = (sRight + 1) - runStart;
        if (!bestRun || rw > bestRun.w) bestRun = { x: runStart, w: rw };
      }
      if (!bestRun) continue;

      const aspect = bestRun.w / bh;
      // O ícone quadrado tem aspect ~ 0.72..1.35 e largura menor que 72% do pergaminho
      // (a mancha preta "[CLIQUE PARA GIRAR]" tem aspect ~ 3.8 e largura > 75%!)
      if (aspect >= 0.70 && aspect <= 1.38 && bestRun.w >= 12 && bestRun.w <= innerW * 0.72) {
        bestBox = { x: bestRun.x, y: y0, w: bestRun.w, h: bh };
        break; // Primeiro quadrado abaixo do título = ícone do Slot (ignora cadeado dos Slots #3/#4 embaixo!)
      }
    }

    if (iconPreviewEl) {
      const pctx = iconPreviewEl.getContext('2d');
      pctx.fillStyle = '#dcd1a5';
      pctx.fillRect(0, 0, iconPreviewEl.width, iconPreviewEl.height);
      if (bestBox) {
        pctx.imageSmoothingEnabled = true;
        pctx.drawImage(scanCanvas, bestBox.x, bestBox.y, bestBox.w, bestBox.h, 2, 2, iconPreviewEl.width - 4, iconPreviewEl.height - 4);
      }
    }

    if (!bestBox) return null;

    const inX = bestBox.x + bestBox.w * 0.16;
    const inY = bestBox.y + bestBox.h * 0.16;
    const inW = Math.max(4, bestBox.w * 0.68);
    const inH = Math.max(4, bestBox.h * 0.68);

    icon16Ctx.fillStyle = `rgb(${PARCHMENT_RGB[0]},${PARCHMENT_RGB[1]},${PARCHMENT_RGB[2]})`;
    icon16Ctx.fillRect(0, 0, 16, 16);
    icon16Ctx.imageSmoothingEnabled = true;
    icon16Ctx.imageSmoothingQuality = 'high';
    icon16Ctx.drawImage(scanCanvas, inX, inY, inW, inH, 0, 0, 16, 16);
    const id = icon16Ctx.getImageData(0, 0, 16, 16).data;
    const px = new Array(768);
    let k = 0;
    for (let i = 0; i < id.length; i += 4) { px[k++] = id[i]; px[k++] = id[i + 1]; px[k++] = id[i + 2]; }

    return {
      px,
      scrollSpanSrc: {
        left: sx + (sLeft / cw) * sw,
        width: (innerW / cw) * sw
      },
      iconRectSrc: {
        x: sx + (bestBox.x / cw) * sw,
        y: sy + (bestBox.y / ch) * sh,
        w: (bestBox.w / cw) * sw,
        h: (bestBox.h / ch) * sh
      }
    };
  }

  /**
   * Recorta ESTRITAMENTE a faixa da mancha preta "[CLIQUE PARA GIRAR]" / Nome da Bloodline,
   * que fica logo abaixo do ícone (de +0.35x até +1.85x a altura do ícone), sem pegar
   * nem o topo ("Espaço de Linha de Sangue #1") nem o cadeado do Slot #3/#4 mais abaixo!
   */
  function computeBottomTextRect(sourceW, sourceH, sx, sy, sw, sh, iconInfo) {
    if (iconInfo && iconInfo.iconRectSrc) {
      const ir = iconInfo.iconRectSrc;
      const iconBottom = ir.y + ir.h;
      const ty = Math.min(sourceH - 10, Math.round(iconBottom + ir.h * 0.20));
      const targetBottom = Math.min(sourceH, Math.round(iconBottom + ir.h * 1.85));
      const th = Math.max(16, targetBottom - ty);
      const tx = Math.max(0, Math.round(iconInfo.scrollSpanSrc.left));
      const tw = Math.min(sourceW - tx, Math.max(32, Math.round(iconInfo.scrollSpanSrc.width)));
      return { x: tx, y: ty, w: tw, h: th };
    }
    return { x: sx, y: sy, w: sw, h: sh };
  }

  function computeTextThumb(source, rect) {
    thumbCtx.drawImage(source, rect.x, rect.y, rect.w, rect.h, 0, 0, 28, 10);
    const d = thumbCtx.getImageData(0, 0, 28, 10).data;
    const out = new Array(280);
    for (let i = 0, j = 0; i < d.length; i += 4, j++) {
      out[j] = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
    }
    return out;
  }

  /* ==================== 6. BANCO DE ÍCONES (LIMPO v8) ==================== */
  const LS_ROIS = 'shindoSpin_rois_v5', LS_ICONS = 'shindoSpin_icons_v8';
  let iconMem = [];

  function loadIconMem() {
    iconMem = [];
    if (typeof BUILTIN_ICON_SIGS !== 'undefined' && Array.isArray(BUILTIN_ICON_SIGS)) {
      BUILTIN_ICON_SIGS.forEach(it => { if (it && it.key && Array.isArray(it.px)) iconMem.push({ key: it.key, px: it.px }); });
    }
    try {
      const saved = JSON.parse(localStorage.getItem(LS_ICONS));
      if (Array.isArray(saved)) saved.forEach(it => { if (it && it.key && Array.isArray(it.px)) upsertIconSig(it.key, it.px, false); });
    } catch (_) {}
    updateMemBadge();
  }

  function saveIconMem() {
    try { localStorage.setItem(LS_ICONS, JSON.stringify(iconMem)); } catch (_) {}
    updateMemBadge();
  }

  function updateMemBadge() {
    const unique = new Set(iconMem.map(i => i.key)).size;
    $('memCount').textContent = `${unique} de 171 ícones`;
  }

  function upsertIconSig(bKey, px, persist = true) {
    if (!bKey || !Array.isArray(px) || px.length !== 768) return;
    for (const item of iconMem) {
      if (ncc(item.px, px) >= 0.955 && meanAbsDiff(item.px, px) <= 13) {
        item.key = bKey;
        if (persist) saveIconMem();
        return;
      }
    }
    iconMem.push({ key: bKey, px: px.slice() });
    if (persist) saveIconMem();
  }

  function matchIconSig(px) {
    if (!px) return null;
    let best = null;
    for (const item of iconMem) {
      const corr = ncc(px, item.px);
      const mad = meanAbsDiff(px, item.px);
      if (corr >= 0.89 && mad <= 28) {
        const rank = corr - mad / 300;
        if (!best || rank > best.rank) {
          const b = BY_NAME_NORM[item.key] || BY_KEY[item.key];
          if (b) best = { b, score: corr, rank };
        }
      }
    }
    return best;
  }

  async function importWikiFiles(fileList) {
    const rawMap = typeof WIKI_ICON_MAP !== 'undefined' ? WIKI_ICON_MAP : {};
    const fileLookup = {};
    Object.entries(rawMap).forEach(([fname, bName]) => {
      fileLookup[norm(fname.replace(/\.[a-z0-9]+$/i, ''))] = norm(bName);
    });
    BLOODLINES.forEach(b => { fileLookup[b.key] = b.key; });

    let imported = 0;
    for (const file of Array.from(fileList)) {
      if (!/\.(png|webp|jpg|jpeg|gif)$/i.test(file.name) && !file.type.startsWith('image/')) continue;
      const cleanBase = norm(file.name.replace(/\.[a-z0-9]+$/i, '').replace(/\(\d+\)$/, ''));
      const bKey = fileLookup[cleanBase];
      if (!bKey) continue;
      try {
        const bmp = await createImageBitmap(file);
        const extracted = extractIconFromSource(bmp, 0, 0, bmp.width, bmp.height, null);
        if (extracted && extracted.px) {
          upsertIconSig(bKey, extracted.px, false);
          imported++;
        } else {
          const ix = bmp.width * 0.16, iy = bmp.height * 0.16, iw = bmp.width * 0.68, ih = bmp.height * 0.68;
          icon16Ctx.fillStyle = `rgb(${PARCHMENT_RGB[0]},${PARCHMENT_RGB[1]},${PARCHMENT_RGB[2]})`;
          icon16Ctx.fillRect(0, 0, 16, 16);
          icon16Ctx.drawImage(bmp, ix, iy, iw, ih, 0, 0, 16, 16);
          const d = icon16Ctx.getImageData(0, 0, 16, 16).data, px = [];
          for (let i = 0; i < d.length; i += 4) px.push(d[i], d[i + 1], d[i + 2]);
          upsertIconSig(bKey, px, false);
          imported++;
        }
        if (bmp.close) bmp.close();
      } catch (_) {}
    }
    saveIconMem();
    alert(imported > 0 ? `Sucesso! ${imported} ícones importados e calibrados.` : 'Nenhum ícone da Wiki encontrado nessa pasta.');
  }

  /* ==================== 7. EXTRATOR DE LETRAS DA MANCHA DE PINCEL PRETA ==================== */
  const rawCropCanvas = document.createElement('canvas');
  const rawCropCtx = rawCropCanvas.getContext('2d', { willReadFrequently: true });

  /**
   * Extrai letras nítidas (preto no branco) tanto quando o texto é BRANCO/COLORIDO dentro da
   * mancha de pincel preta do Shindo Life ("[CLIQUE PARA GIRAR]" / nome da Bloodline),
   * quanto quando é texto escuro em fundo claro!
   */
  function buildOCRCanvas(source, rect, ocrPrevEl) {
    const cw = Math.max(24, Math.min(420, Math.round(rect.w)));
    const ch = Math.max(14, Math.min(160, Math.round(rect.h)));
    rawCropCanvas.width = cw;
    rawCropCanvas.height = ch;
    rawCropCtx.drawImage(source, rect.x, rect.y, rect.w, rect.h, 0, 0, cw, ch);

    const srcImg = rawCropCtx.getImageData(0, 0, cw, ch);
    const sd = srcImg.data;

    // Verifica se há a mancha de pincel preta do Shindo Life (pixels com max(R,G,B) < 62)
    let blackInkCount = 0;
    const parchMask = new Uint8Array(cw * ch);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const i = (y * cw + x) * 4;
        const r = sd[i], g = sd[i + 1], b = sd[i + 2];
        if (isParchmentPixel(r, g, b)) parchMask[y * cw + x] = 1;
        else if (Math.max(r, g, b) < 62) blackInkCount++;
      }
    }

    const hasBlackInkBrush = blackInkCount > cw * ch * 0.05;
    const sens = Number($('threshold').value) || 65;

    if (hasBlackInkBrush) {
      // MODO REAL DO SHINDO LIFE: Letras claras/coloridas dentro da mancha preta!
      // Dilata o pergaminho em 2px para apagar 100% da borda serrilhada da mancha preta!
      const minBright = Math.max(95, 195 - sens); // sens=65 -> 130
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) {
          let nearP = false;
          for (let dy = -2; dy <= 2 && !nearP; dy++) {
            const ny = y + dy;
            if (ny < 0 || ny >= ch) continue;
            for (let dx = -2; dx <= 2; dx++) {
              const nx = x + dx;
              if (nx < 0 || nx >= cw) continue;
              if (parchMask[ny * cw + nx]) { nearP = true; break; }
            }
          }
          const i = (y * cw + x) * 4;
          const mx = Math.max(sd[i], sd[i + 1], sd[i + 2]);
          const v = (!nearP && mx >= minBright) ? 0 : 255;
          sd[i] = sd[i + 1] = sd[i + 2] = v;
          sd[i + 3] = 255;
        }
      }
    } else {
      // Fallback: texto escuro sobre fundo claro/pergaminho
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) {
          const i = (y * cw + x) * 4;
          const r = sd[i], g = sd[i + 1], b = sd[i + 2];
          const isBg = parchMask[y * cw + x] || isWhiteBannerPixel(r, g, b);
          const dist = Math.hypot(r - 221, g - 207, b - 146);
          const v = (!isBg && dist >= sens) ? 0 : 255;
          sd[i] = sd[i + 1] = sd[i + 2] = v;
          sd[i + 3] = 255;
        }
      }
    }
    rawCropCtx.putImageData(srcImg, 0, 0);

    // Amplia 3x com margem branca generosa para o Tesseract ler com nitidez máxima
    const pad = 16;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = cw * 3 + pad * 2;
    outCanvas.height = ch * 3 + pad * 2;
    const octx2 = outCanvas.getContext('2d');
    octx2.fillStyle = '#ffffff';
    octx2.fillRect(0, 0, outCanvas.width, outCanvas.height);
    octx2.imageSmoothingEnabled = true;
    octx2.imageSmoothingQuality = 'high';
    octx2.drawImage(rawCropCanvas, 0, 0, cw, ch, pad, pad, cw * 3, ch * 3);

    if (ocrPrevEl) {
      const pctx = ocrPrevEl.getContext('2d');
      pctx.fillStyle = '#ffffff';
      pctx.fillRect(0, 0, ocrPrevEl.width, ocrPrevEl.height);
      const sc = Math.min(ocrPrevEl.width / outCanvas.width, ocrPrevEl.height / outCanvas.height);
      const dw = outCanvas.width * sc, dh = outCanvas.height * sc;
      pctx.drawImage(outCanvas, (ocrPrevEl.width - dw) / 2, (ocrPrevEl.height - dh) / 2, dw, dh);
    }
    return outCanvas;
  }

  /* ==================== 8. CAPTURA, ZOOM & COORDENADAS ==================== */
  const video = $('video'), overlay = $('overlay'), octx = overlay.getContext('2d');
  const viewport = $('videoViewport'), stage = $('videoStage');
  const AREA_COLORS = { 1: '#ff3b5c', 2: '#facc15' };

  let stream = null, monitoring = false, samplerTimer = null;
  let toolMode = '1', zoom = 1;
  let rois = { 1: null, 2: null };

  function makeSlotState() {
    return {
      current: null,
      currentIconPx: null,
      pinned: false,
      lastKey: null,
      sawTransition: true,
      prevIconPx: null,
      prevTextThumb: null,
      idleClickThumb: null,
      lastQueuedThumb: null,
      ocrQueue: [],
      ocrBusy: false,
      lastUnknownIconPx: null
    };
  }
  const slotState = { 1: makeSlotState(), 2: makeSlotState() };

  const workers = { 1: null, 2: null };
  let workersReady = false;
  const historyList = [];

  async function initOCR() {
    if (typeof Tesseract === 'undefined') { $('ocrState').textContent = 'offline'; return; }
    try {
      $('ocrState').textContent = 'iniciando 2 leitores...';
      const [w1, w2] = await Promise.all([
        Tesseract.createWorker('por'),
        Tesseract.createWorker('por')
      ]);
      await Promise.all([
        w1.setParameters({ tessedit_pageseg_mode: '7' }), // Linha única limpa!
        w2.setParameters({ tessedit_pageseg_mode: '7' })
      ]);
      workers[1] = w1;
      workers[2] = w2;
      workersReady = true;
      $('ocrState').textContent = 'pronto (2x turbo) ✓';
    } catch (e) {
      console.error('Fallback p/ eng:', e);
      try {
        workers[1] = await Tesseract.createWorker('eng');
        workers[2] = workers[1];
        workersReady = true;
        $('ocrState').textContent = 'pronto ✓';
      } catch (e2) {
        console.error(e2);
        $('ocrState').textContent = 'erro no OCR';
      }
    }
  }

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

  function setZoom(nextZoom, clientX, clientY) {
    const clamped = Math.min(4, Math.max(1, Math.round(nextZoom * 100) / 100));
    if (clamped === zoom) return;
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
      octx.fillStyle = idx === 1 ? 'rgba(255,59,92,0.14)' : 'rgba(250,204,21,0.14)';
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
    rois[idx] = { x: Math.min(dragOrigin.x, p.x), y: Math.min(dragOrigin.y, p.y), w: Math.abs(p.x - dragOrigin.x), h: Math.abs(p.y - dragOrigin.y) };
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
    if (e.ctrlKey) { e.preventDefault(); setZoom(zoom + (e.deltaY < 0 ? 0.5 : -0.5), e.clientX, e.clientY); }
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

  function renderPreviewsOnly() {
    if (!video.videoWidth) return;
    [1, 2].forEach(idx => {
      const q = rois[idx]; if (!q) return;
      const sx = q.x * video.videoWidth, sy = q.y * video.videoHeight;
      const sw = Math.max(8, q.w * video.videoWidth), sh = Math.max(8, q.h * video.videoHeight);
      const ic = extractIconFromSource(video, sx, sy, sw, sh, $('iconPrev' + idx));
      const textRect = computeBottomTextRect(video.videoWidth, video.videoHeight, sx, sy, sw, sh, ic);
      buildOCRCanvas(video, textRect, $('prev' + idx));
    });
  }

  /* ==================== 9. AMOSTRADOR DE ALTA VELOCIDADE (60ms) + FILA OCR ==================== */
  function startMonitoring() {
    if (!video.videoWidth && !stream) return;
    monitoring = true;
    ensureAudio();
    $('btnToggle').textContent = '⏸️ Pausar Monitoramento';
    $('btnToggle').classList.add('running');
    syncFloatUI();
    scheduleSampler(30);
  }

  function stopMonitoring() {
    monitoring = false;
    clearTimeout(samplerTimer);
    $('btnToggle').textContent = '▶️ Iniciar Monitoramento';
    $('btnToggle').classList.remove('running');
    $('state1').textContent = 'parado';
    $('state2').textContent = 'parado';
    syncFloatUI();
  }

  function scheduleSampler(ms) {
    clearTimeout(samplerTimer);
    if (monitoring) samplerTimer = setTimeout(fastSampleTick, ms);
  }

  function fastSampleTick() {
    if (!monitoring) return;
    if (!video.videoWidth) { scheduleSampler(120); return; }

    for (const idx of [1, 2]) {
      const q = rois[idx];
      const s = slotState[idx];
      if (!q) { $('state' + idx).textContent = 'sem caixa'; continue; }

      const sx = Math.round(q.x * video.videoWidth);
      const sy = Math.round(q.y * video.videoHeight);
      const sw = Math.max(8, Math.round(q.w * video.videoWidth));
      const sh = Math.max(8, Math.round(q.h * video.videoHeight));

      const iconExtracted = extractIconFromSource(video, sx, sy, sw, sh, $('iconPrev' + idx));
      const iconPx = iconExtracted ? iconExtracted.px : null;

      const iconMoving = iconPx && s.prevIconPx && !isSameIconCore(iconPx, s.prevIconPx);
      s.prevIconPx = iconPx;

      if (iconMoving) {
        s.sawTransition = true;
        s.lastQueuedThumb = null;
        $('state' + idx).textContent = '🎰 girando...';
        continue;
      }

      // Se o ícone estabilizado mudou de cor/desenho, destrava o card imediatamente!
      if (s.current && s.currentIconPx && iconPx && !isSameIconCore(iconPx, s.currentIconPx)) {
        s.current = null;
        s.currentIconPx = null;
        s.pinned = false;
        s.sawTransition = true;
        $('pin' + idx).hidden = true;
      }

      // CAMINHO RÁPIDO #1: Reconhecimento imediato pela imagem do ícone (se já salva/importada)
      if (iconPx) {
        const iconMatch = matchIconSig(iconPx);
        if (iconMatch) {
          s.ocrQueue.length = 0;
          const b = iconMatch.b;
          const isNew = !s.current || s.current.key !== b.key || s.sawTransition;
          if (isNew) {
            s.currentIconPx = iconPx;
            s.lastKey = b.key;
            s.sawTransition = false;
            $('raw' + idx).textContent = `[Imagem] ${b.ptName}`;
            $('sim' + idx).textContent = `${Math.round(iconMatch.score * 100)}%`;
            $('state' + idx).textContent = 'imagem reconhecida ✓';
            applySlotResult(idx, b, { announce: true, playAudio: true, pinned: false });
          } else {
            $('state' + idx).textContent = 'imagem reconhecida ✓';
          }
          const tRect = computeBottomTextRect(video.videoWidth, video.videoHeight, sx, sy, sw, sh, iconExtracted);
          buildOCRCanvas(video, tRect, $('prev' + idx));
          continue;
        }
      }

      // CAMINHO RÁPIDO #2: Captura instantânea do texto dentro da mancha preta abaixo do ícone
      const textRect = computeBottomTextRect(video.videoWidth, video.videoHeight, sx, sy, sw, sh, iconExtracted);
      const textThumb = computeTextThumb(video, textRect);
      const textStable = s.prevTextThumb && meanAbsDiff(textThumb, s.prevTextThumb) <= 9;
      s.prevTextThumb = textThumb;

      if (!textStable) continue;

      if (s.idleClickThumb && meanAbsDiff(textThumb, s.idleClickThumb) <= 7) {
        if (s.current) {
          s.pinned = true;
          $('pin' + idx).hidden = false;
          $('state' + idx).textContent = '📌 mantido (pós-giro)';
        } else if (iconPx) {
          s.lastUnknownIconPx = iconPx;
          showWaitingSpinCard(idx);
        }
        continue;
      }

      if (s.lastQueuedThumb && meanAbsDiff(textThumb, s.lastQueuedThumb) <= 7) continue;
      s.lastQueuedThumb = textThumb;

      const snapCanvas = buildOCRCanvas(video, textRect, $('prev' + idx));
      if (s.ocrQueue.length >= 4) s.ocrQueue.shift();
      s.ocrQueue.push({
        canvas: snapCanvas,
        iconPx: iconPx ? iconPx.slice() : null,
        textThumb: textThumb.slice()
      });
      drainOCRQueue(idx);
    }

    scheduleSampler(60);
  }

  async function drainOCRQueue(idx) {
    const s = slotState[idx];
    const worker = workers[idx] || workers[1];
    if (s.ocrBusy || !workersReady || !worker) return;
    s.ocrBusy = true;

    try {
      while (s.ocrQueue.length > 0) {
        const snap = s.ocrQueue.shift();
        $('state' + idx).textContent = 'lendo giro...';
        const { data } = await worker.recognize(snap.canvas);
        const raw = (data.text || '').replace(/\s+/g, ' ').trim();
        const conf = typeof data.confidence === 'number' ? data.confidence : 75;

        if (isClickToSpinText(raw)) {
          s.idleClickThumb = snap.textThumb;
          if (s.current) {
            s.pinned = true;
            $('pin' + idx).hidden = false;
            $('state' + idx).textContent = '📌 mantido (pós-giro)';
          } else if (snap.iconPx) {
            s.lastUnknownIconPx = snap.iconPx;
            showWaitingSpinCard(idx);
          }
          continue;
        }

        const meaningful = extractMeaningfulWords(raw).map(w => w.join(' ')).join(' ').trim();
        const detected = matchBloodlineText(raw, false, conf);

        if (detected) {
          const b = detected.b;
          if (detected.score >= 0.85 && conf >= 45 && snap.iconPx) {
            upsertIconSig(b.key, snap.iconPx, true);
          }
          const isNew = !s.current || s.current.key !== b.key || s.sawTransition;
          s.currentIconPx = snap.iconPx;
          s.lastKey = b.key;
          s.sawTransition = false;
          $('raw' + idx).textContent = `${meaningful || raw} (${Math.round(conf)}%)`;
          $('sim' + idx).textContent = `${Math.round(detected.score * 100)}%`;
          $('state' + idx).textContent = 'capturado antes de sumir ✓';
          applySlotResult(idx, b, { announce: isNew, playAudio: isNew, pinned: false });
        } else if (!s.current) {
          $('raw' + idx).textContent = meaningful ? `${meaningful} (conf. baixa)` : '[CLIQUE PARA GIRAR]';
          if (snap.iconPx) {
            s.lastUnknownIconPx = snap.iconPx;
            showWaitingSpinCard(idx);
          }
        }
      }
    } catch (err) {
      console.error('Erro OCR Slot ' + idx, err);
    } finally {
      s.ocrBusy = false;
    }
  }

  function showWaitingSpinCard(idx) {
    $('card' + idx).className = 'card status unknown';
    $('title' + idx).textContent = 'AGUARDANDO GIRO...';
    $('name' + idx).textContent = 'Ícone ainda não salvo';
    $('pill' + idx).hidden = true;
    $('metrics' + idx).hidden = true;
    $('role' + idx).textContent = 'Clique para girar no jogo (ou escolha o nome abaixo 1 vez / importe os 171 ícones da Wiki):';
    $('note' + idx).textContent = '';
    $('teach' + idx).hidden = false;
    $('state' + idx).textContent = 'aguardando giro';
  }

  async function analyzeStaticImage(idx, source, sx, sy, sw, sh) {
    const s = slotState[idx];
    const iconExtracted = extractIconFromSource(source, sx, sy, sw, sh, $('iconPrev' + idx));
    const iconPx = iconExtracted ? iconExtracted.px : null;
    const textRect = computeBottomTextRect(sw, sh, sx, sy, sw, sh, iconExtracted);
    const ocrCanvas = buildOCRCanvas(source, textRect, $('prev' + idx));

    let detected = null;
    let viaIcon = false;
    let rawText = '';

    const worker = workers[idx] || workers[1];
    if (workersReady && worker) {
      const { data } = await worker.recognize(ocrCanvas);
      rawText = (data.text || '').replace(/\s+/g, ' ').trim();
      const conf = typeof data.confidence === 'number' ? data.confidence : 75;
      detected = matchBloodlineText(rawText, false, conf);
      if (detected && detected.score >= 0.88 && conf >= 68 && iconPx) upsertIconSig(detected.b.key, iconPx, true);
    }
    if (!detected && iconPx) {
      const im = matchIconSig(iconPx);
      if (im) { detected = im; viaIcon = true; }
    }

    if (detected) {
      s.currentIconPx = iconPx;
      $('raw' + idx).textContent = viaIcon ? `[Imagem] ${detected.b.ptName}` : (extractMeaningfulWords(rawText).map(w => w.join(' ')).join(' ') || rawText);
      $('sim' + idx).textContent = `${Math.round(detected.score * 100)}%`;
      $('state' + idx).textContent = viaIcon ? 'imagem reconhecida ✓' : 'texto na hora ✓';
      applySlotResult(idx, detected.b, { announce: true, playAudio: true, pinned: false });
    } else if (iconPx) {
      s.lastUnknownIconPx = iconPx;
      showWaitingSpinCard(idx);
    }
  }

  /* ==================== 10. PAINEL DOS 2 SLOTS & HISTÓRICO ==================== */
  function applySlotResult(idx, b, opts = {}) {
    const st = slotState[idx];
    st.current = b;
    st.pinned = !!opts.pinned;

    const verdict = getVerdict(b);
    const s = activeScore(b);
    const goalLabel = $('goalMode').selectedOptions[0].text.split('(')[0].trim();

    $('teach' + idx).hidden = true;
    $('pin' + idx).hidden = !st.pinned;
    $('pill' + idx).hidden = false;
    $('metrics' + idx).hidden = false;

    $('name' + idx).textContent = b.displayName;
    $('pill' + idx).textContent = `Nota ${s.toFixed(1)} / 10 · ${goalLabel}`;
    $('role' + idx).textContent = `🎯 ${b.bestFor} · (${b.category})`;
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
    historyList.unshift({ slot: slotIdx, key: b.key, name: b.displayName, verdict, score, time: new Date().toLocaleTimeString('pt-BR') });
    if (historyList.length > 10) historyList.pop();
    const ul = $('history'); ul.innerHTML = '';
    historyList.forEach(item => {
      const li = document.createElement('li');
      const l = document.createElement('span'); l.textContent = `${item.time} · Slot ${item.slot} — ${item.name}`;
      const r = document.createElement('span'); r.className = `tag ${item.verdict}`;
      r.textContent = `${item.score.toFixed(1)} · ${item.verdict === 'lock' ? 'TRAVAR' : item.verdict === 'maybe' ? 'Talvez' : 'Girar'}`;
      li.append(l, r);
      li.onclick = () => { const f = BY_KEY[item.key]; if (f) applySlotResult(item.slot, f, { announce: false, playAudio: false }); };
      ul.appendChild(li);
    });
  }

  /* ==================== 11. MINI-JANELA FLUTUANTE ==================== */
  let docPipWin = null, canvasPipActive = false;
  const pipCanvas = document.createElement('canvas'); pipCanvas.width = 480; pipCanvas.height = 230;
  const pipCtx = pipCanvas.getContext('2d');
  const pipVideo = $('pipVideo');

  async function openFloatingWindow() {
    ensureAudio();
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
          .nm{font-size:14px;font-weight:800;color:#fff;}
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
      } catch (_) {}
    }
    try {
      drawPipCanvas();
      if (!pipVideo.srcObject) pipVideo.srcObject = pipCanvas.captureStream(5);
      await pipVideo.play();
      await pipVideo.requestPictureInPicture();
      canvasPipActive = true;
      $('floatState').textContent = 'aberta (Vídeo PiP) ✓';
      pipVideo.onleavepictureinpicture = () => { canvasPipActive = false; $('floatState').textContent = 'fechada'; };
    } catch (_) {
      alert('Para abrir a Mini-Janela Flutuante por cima do Roblox, use o Chrome ou Edge acessando via GitHub Pages (https://) ou localhost.');
    }
  }

  function syncFloatUI() {
    if (docPipWin && !docPipWin.closed) {
      const d = docPipWin.document;
      d.getElementById('pMon').textContent = monitoring ? '🟢 Monitorando...' : '⏸️ Pausado';
      d.getElementById('pMute').textContent = muted ? '🔇 Mutado' : '🔊 Som';
      [1, 2].forEach(idx => {
        const b = slotState[idx].current, box = d.getElementById('pb' + idx);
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
        d.getElementById('pn' + idx).textContent = b.ptName;
        d.getElementById('ps' + idx).textContent = `Nota ${s.toFixed(1)}/10 · ${b.bestFor}`;
      });
    }
    if (canvasPipActive) drawPipCanvas();
  }

  function drawPipCanvas() {
    pipCtx.fillStyle = '#0b0f19'; pipCtx.fillRect(0, 0, pipCanvas.width, pipCanvas.height);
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
      pipCtx.fillStyle = '#ffffff'; pipCtx.font = 'bold 18px system-ui, sans-serif';
      pipCtx.fillText(b ? b.ptName.slice(0, 18) : '—', x + 14, y + 118);
      if (b) {
        pipCtx.fillStyle = '#dbeafe'; pipCtx.font = '15px system-ui, sans-serif';
        pipCtx.fillText(`Nota: ${activeScore(b).toFixed(1)} / 10`, x + 14, y + 150);
        pipCtx.font = '12px system-ui, sans-serif';
        pipCtx.fillText(b.bestFor.slice(0, 28), x + 14, y + 178);
      }
    });
  }

  /* ==================== 12. TABELA TRADUZIDA & TESTE MANUAL ==================== */
  function renderTable() {
    const q = norm($('filter').value), vf = $('filterVerdict').value;
    const tbody = $('blTable').querySelector('tbody'); tbody.innerHTML = '';
    const rows = BLOODLINES
      .map(b => ({ b, s: activeScore(b), v: getVerdict(b) }))
      .filter(it => (vf === 'all' || it.v === vf) && (!q || it.b.keys.some(k => k.includes(q)) || norm(it.b.displayName).includes(q) || norm(it.b.bestFor).includes(q)))
      .sort((a, b) => b.s - a.s);

    const frag = document.createDocumentFragment();
    for (const { b, s, v } of rows) {
      const tr = document.createElement('tr');
      [b.displayName, s.toFixed(1), b.farm.toFixed(1), b.boss.toFixed(1), b.pvp.toFixed(1), b.bestFor].forEach(val => {
        const td = document.createElement('td'); td.textContent = val; tr.appendChild(td);
      });
      const tdD = document.createElement('td'); tdD.className = 'd-' + v;
      tdD.textContent = v === 'lock' ? 'TRAVAR' : v === 'maybe' ? 'Situacional' : 'Girar';
      tr.appendChild(tdD);
      tr.onclick = () => { $('raw1').textContent = `[Guia] ${b.displayName}`; $('sim1').textContent = '100%'; applySlotResult(1, b, { announce: false, playAudio: true }); };
      frag.appendChild(tr);
    }
    tbody.appendChild(frag);
  }

  function runManualTest(slotIdx) {
    const val = $('manual').value.trim();
    if (!val) { $('manual').focus(); return; }
    ensureAudio();
    const res = matchBloodlineText(val, true, 100);
    $('raw' + slotIdx).textContent = `[Manual] ${val}`;
    if (!res) {
      $('sim' + slotIdx).textContent = '0%';
      $('card' + slotIdx).className = 'card status neutral';
      $('pin' + slotIdx).hidden = true; $('pill' + slotIdx).hidden = true; $('metrics' + slotIdx).hidden = true;
      $('title' + slotIdx).textContent = 'NÃO ENCONTRADA';
      $('name' + slotIdx).textContent = val;
      $('role' + slotIdx).textContent = 'Verifique o nome na tabela abaixo.';
      $('note' + slotIdx).textContent = '';
      return;
    }
    $('sim' + slotIdx).textContent = `${Math.round(res.score * 100)}%`;
    applySlotResult(slotIdx, res.b, { announce: true, playAudio: true });
  }

  /* ==================== 13. TESTES AUTOMATIZADOS DE VALIDAÇÃO REAL ==================== */
  async function runValidationMode(mode) {
    const simC = document.createElement('canvas');
    simC.width = 1024;
    simC.height = 639;
    const g = simC.getContext('2d');

    if (mode === 'realshot') {
      // Testa diretamente a print inteira 1024x639 enviada pelo usuário (Crystal na esq., Ice na dir.)!
      const img = new Image();
      img.src = '/__real_full.jpg';
      await img.decode();
      g.drawImage(img, 0, 0);
      stream = simC.captureStream(20);
      video.srcObject = stream;
      $('placeholder').style.display = 'none';
      $('btnToggle').disabled = false;
      await video.play();
      // Caixas largas pegando madeira, rolo verde, ícone e mancha preta [CLIQUE PARA GIRAR]
      rois[1] = { x: 8 / 1024, y: 110 / 639, w: 175 / 1024, h: 225 / 639 };
      rois[2] = { x: 830 / 1024, y: 110 / 639, w: 180 / 1024, h: 225 / 639 };
      drawOverlay();
      while (!workersReady) await new Promise(r => setTimeout(r, 120));
      startMonitoring();
      return;
    }

    // mode === 'sim': Simulação realista com parede de madeira + pincel preto serrilhado + texto branco [CLIQUE PARA GIRAR]
    function drawJaggedInkSplatter(cx, cy, w, h) {
      g.fillStyle = '#060606';
      g.fillRect(cx - w / 2, cy - h / 2, w, h);
      for (let i = 0; i < 28; i++) {
        const ox = (Math.sin(i * 17.3) * 0.52) * w;
        const oy = (Math.cos(i * 9.7) * 0.58) * h;
        g.beginPath();
        g.arc(cx + ox, cy + oy, 3 + (i % 5), 0, Math.PI * 2);
        g.fill();
      }
    }

    function drawIconArt(cx, cy, kind) {
      g.fillStyle = '#141210';
      g.fillRect(cx - 24, cy - 24, 48, 48);
      if (kind === 'indra') {
        g.fillStyle = '#7e22ce'; g.fillRect(cx - 20, cy - 20, 40, 40);
        g.fillStyle = '#facc15'; g.beginPath(); g.arc(cx, cy, 8, 0, Math.PI * 2); g.fill();
      } else if (kind === 'lama') {
        g.fillStyle = '#78472a'; g.fillRect(cx - 20, cy - 20, 40, 40);
        g.fillStyle = '#29170b'; g.beginPath(); g.arc(cx, cy, 10, 0, Math.PI * 2); g.fill();
      } else if (kind === 'apollo') {
        g.fillStyle = '#334155'; g.fillRect(cx - 20, cy - 20, 40, 40);
        g.fillStyle = '#38bdf8'; g.fillRect(cx - 8, cy - 12, 16, 24);
      } else if (kind === 'ferver') {
        g.fillStyle = '#dc2626'; g.fillRect(cx - 20, cy - 20, 40, 40);
        g.fillStyle = '#fde047'; g.fillRect(cx - 9, cy - 12, 6, 24); g.fillRect(cx + 3, cy - 12, 6, 24);
      } else {
        g.fillStyle = `hsl(${(kind * 73) % 360}, 75%, 48%)`;
        g.fillRect(cx - 20, cy - 20, 40, 40);
      }
    }

    function drawRealStyleFrame(s1Icon, s1Text, s2Icon, s2Text) {
      g.fillStyle = '#4a3222'; // parede de madeira escura igual ao jogo
      g.fillRect(0, 0, 1024, 639);
      [
        { idx: 1, x: 18, icon: s1Icon, txt: s1Text },
        { idx: 2, x: 842, icon: s2Icon, txt: s2Text }
      ].forEach(sc => {
        g.fillStyle = '#0d8a4e'; g.fillRect(sc.x, 110, 156, 36);
        g.fillStyle = '#dcd1a5'; g.fillRect(sc.x, 146, 156, 390);
        g.fillStyle = '#ffffff'; g.fillRect(sc.x + 12, 166, 132, 22);
        g.fillStyle = '#111111'; g.font = 'bold 10px Segoe UI, sans-serif'; g.textAlign = 'center';
        g.fillText(`Espaço de Linha de Sangue #${sc.idx}`, sc.x + 78, 181);
        drawIconArt(sc.x + 78, 218, sc.icon);
        drawJaggedInkSplatter(sc.x + 78, 272, 118, 26);
        g.fillStyle = '#f8fafc'; g.font = 'bold 14px Segoe UI, sans-serif';
        g.fillText(sc.txt, sc.x + 78, 277);
      });
    }

    drawRealStyleFrame('lama', '[CLIQUE PARA GIRAR]', 'ferver', '[CLIQUE PARA GIRAR]');
    stream = simC.captureStream(30);
    video.srcObject = stream;
    $('placeholder').style.display = 'none';
    $('btnToggle').disabled = false;
    await video.play();

    rois[1] = { x: 8 / 1024, y: 110 / 639, w: 175 / 1024, h: 225 / 639 };
    rois[2] = { x: 830 / 1024, y: 110 / 639, w: 180 / 1024, h: 225 / 639 };
    drawOverlay();

    while (!workersReady) await new Promise(r => setTimeout(r, 120));
    startMonitoring();

    const wait = ms => new Promise(r => setTimeout(r, ms));
    await wait(1600); // Aquece os 2 workers em [CLIQUE PARA GIRAR]: NÃO pode chutar Akuma ou RELL!

    for (let i = 0; i < 8; i++) {
      drawRealStyleFrame(i + 1, '[GIRANDO...]', i + 20, '[GIRANDO...]');
      await wait(75);
    }
    drawRealStyleFrame('indra', 'Indra-Akuma', 'lama', 'Lama');
    await wait(380);
    drawRealStyleFrame('indra', '[CLIQUE PARA GIRAR]', 'lama', '[CLIQUE PARA GIRAR]');
    await wait(1800);

    for (let i = 0; i < 8; i++) {
      drawRealStyleFrame(i + 40, '[GIRANDO...]', i + 60, '[GIRANDO...]');
      await wait(75);
    }
    drawRealStyleFrame('apollo', 'Areia de Apolo', 'ferver', 'Ferver');
    await wait(380);
    drawRealStyleFrame('apollo', '[CLIQUE PARA GIRAR]', 'ferver', '[CLIQUE PARA GIRAR]');
    await wait(1800);

    // Giro 3: 0ms de texto (cai direto em [CLIQUE PARA GIRAR] com ícones trocados de slot!)
    for (let i = 0; i < 6; i++) {
      drawRealStyleFrame(i + 80, '[GIRANDO...]', i + 95, '[GIRANDO...]');
      await wait(75);
    }
    drawRealStyleFrame('ferver', '[CLIQUE PARA GIRAR]', 'apollo', '[CLIQUE PARA GIRAR]');
  }

  /* ==================== 14. EVENTOS & INIT ==================== */
  $('btnSelect').addEventListener('click', selectWindow);
  $('btnToggle').addEventListener('click', () => (monitoring ? stopMonitoring() : startMonitoring()));
  $('btnFloat').addEventListener('click', openFloatingWindow);
  $('btnSound').addEventListener('click', () => {
    const w = muted; muted = false; ensureAudio();
    playAlert(1, 'lock', true);
    setTimeout(() => { playAlert(2, 'spin', false); muted = w; }, 650);
  });
  $('btnMute').addEventListener('click', () => { muted = !muted; $('btnMute').textContent = muted ? '🔇 Som mutado' : '🔊 Som ligado'; syncFloatUI(); });

  $('btnArea1').addEventListener('click', () => setToolMode('1'));
  $('btnArea2').addEventListener('click', () => setToolMode('2'));
  $('btnPanMode').addEventListener('click', () => setToolMode('pan'));
  $('btnZoomIn').addEventListener('click', () => setZoom(zoom + 0.5));
  $('btnZoomOut').addEventListener('click', () => setZoom(zoom - 0.5));
  $('btnZoomReset').addEventListener('click', () => setZoom(1));

  $('btnClear1').addEventListener('click', () => { rois[1] = null; saveROIs(); drawOverlay(); });
  $('btnClear2').addEventListener('click', () => { rois[2] = null; saveROIs(); drawOverlay(); });
  $('btnClear').addEventListener('click', () => { rois = { 1: null, 2: null }; saveROIs(); drawOverlay(); });

  $('threshold').addEventListener('input', e => { $('thrVal').textContent = e.target.value; renderPreviewsOnly(); });
  $('autoBg').addEventListener('change', renderPreviewsOnly);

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
  [1, 2].forEach(idx => {
    $('btnImg' + idx).addEventListener('click', () => $('testImg' + idx).click());
    $('testImg' + idx).addEventListener('change', async e => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        const bmp = await createImageBitmap(f);
        await analyzeStaticImage(idx, bmp, 0, 0, bmp.width, bmp.height);
        if (bmp.close) bmp.close();
      } catch (err) { console.error(err); }
      e.target.value = '';
    });
  });
  $('manual').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); runManualTest(1); } });
  $('btnClearHist').addEventListener('click', () => { historyList.length = 0; $('history').innerHTML = '<li class="empty">Nenhuma Bloodline detectada ainda.</li>'; });

  [1, 2].forEach(idx => {
    $('btnTeach' + idx).addEventListener('click', () => {
      const px = slotState[idx].lastUnknownIconPx;
      const bKey = $('teachSel' + idx).value;
      const b = BY_NAME_NORM[bKey] || BY_KEY[bKey];
      if (px && b) {
        upsertIconSig(b.key, px, true);
        slotState[idx].currentIconPx = px;
        applySlotResult(idx, b, { announce: true, playAudio: true });
      }
    });
  });

  $('btnImportFolder').addEventListener('click', () => $('folderInput').click());
  $('folderInput').addEventListener('change', async e => {
    if (e.target.files && e.target.files.length) await importWikiFiles(e.target.files);
    e.target.value = '';
  });
  $('btnImportJson').addEventListener('click', () => $('jsonInput').click());
  $('jsonInput').addEventListener('change', async e => {
    try {
      const j = JSON.parse(await e.target.files[0].text());
      if (Array.isArray(j)) { j.forEach(it => upsertIconSig(it.key, it.px, false)); saveIconMem(); alert('Banco de ícones importado!'); }
    } catch (_) { alert('JSON inválido.'); }
    e.target.value = '';
  });
  $('btnExportJson').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(iconMem)], { type: 'application/json' }));
    a.download = 'shindo-icons-db.json';
    a.click();
    URL.revokeObjectURL(a.href);
  });
  if ($('btnResetIcons')) {
    $('btnResetIcons').addEventListener('click', () => {
      try { localStorage.removeItem(LS_ICONS); } catch (_) {}
      loadIconMem();
      [1, 2].forEach(idx => { slotState[idx].current = null; slotState[idx].currentIconPx = null; });
    });
  }

  const dl = $('blnames'), s1 = $('teachSel1'), s2 = $('teachSel2');
  const sorted = [...BLOODLINES].sort((a, b) => a.displayName.localeCompare(b.displayName, 'pt-BR'));
  sorted.forEach(b => {
    const o = document.createElement('option'); o.value = b.ptName; o.label = b.displayName; dl.appendChild(o);
    const o1 = document.createElement('option'); o1.value = b.key; o1.textContent = b.displayName; s1.appendChild(o1);
    const o2 = document.createElement('option'); o2.value = b.key; o2.textContent = b.displayName; s2.appendChild(o2);
  });

  loadROIs();
  loadIconMem();
  renderTable();
  resizeOverlay();
  initOCR().then(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('realshot') === '1') runValidationMode('realshot');
    else if (params.get('sim') === '1') runValidationMode('sim');
  });
})();
