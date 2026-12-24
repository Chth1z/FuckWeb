/* ============================================================================
 * PRISM — View 02: Kernel Routing Architecture, Proportional Classify & Ribbons
 * ============================================================================ */

import { S, UI_VERSION, LOCKED_SPECS, EDITABLE_SPECS, SPECTRUM_STOPS, spectralColor, mixWhiteRgb, desatObsidianRgb, fmtRate, fmtRateCompact, fmtBytes, fmtPkts, fmtClock, fmtDuration } from '../state.js?v=6.1.2';
import { $, $$, el, toast, renderSegMeter, renderStrandSpectrumBar, renderSessionLog, eventTagColor, setTxt, setCls, setTitle, setVar } from '../dom.js?v=6.1.2';
import { write, call, callBatch, openLoginModal } from '../api.js?v=6.1.2';

let drawerOpen = false;
let rafId = null;
let lastFrameTs = 0;

let lastHeatPaintTs = 0;
const liveFlow = {
  totPkts: 0,
  totBytes: 0,
  quicPkts: 0,
  quicBytes: 0,
  classifyBps: 0,
  vipBps: 0,
  vipDownBytes: 0,
  vipUpBytes: 0,
  vipBytes: 0,
  tunBps: 0,
  tunDownBps: 0,
  tunUpBps: 0,
  tunDownBytes: 0,
  tunUpBytes: 0,
  tunBytes: 0,
  tunPkts: 0,
  tunConns: 0,
  domBps: 0,
  domDownBps: 0,
  domUpBps: 0,
  domDownBytes: 0,
  domUpBytes: 0,
  domBytes: 0,
  domPkts: 0,
  vipShare: 0,
  tunShare: 0,
  domShare: 0,
  vipPct: 0,
  tunPct: 0,
  domPct: 0
};

// Dynamic optical saturation & glow state per pipeline card (0 = obsidian standby -> 1 = active hotspot)
const moduleHeat = {
  guard:   { id: '#bp-card-guard',   kind: 'mono', rgb: '170, 142, 240', cur: 0.14, target: 0.14 },
  pregate: { id: '#bp-card-pregate', kind: 'spectrum', cur: 0.16, target: 0.16 },
  ingress: { id: '#bp-card-ingress', kind: 'spectrum', cur: 0.18, target: 0.18 },
  vip:     { id: '#bp-card-vip',     kind: 'mono', rgb: '242, 90, 90',  cur: 0.04, target: 0.04 },
  tun:     { id: '#bp-card-tun',     kind: 'mono', rgb: '87, 209, 146',  cur: 0.08, target: 0.08 },
  dom:     { id: '#bp-card-dom',     kind: 'mono', rgb: '100, 174, 245', cur: 0.16, target: 0.16 },
  qos:     { id: '#bp-card-qos',     kind: 'spectrum', cur: 0.14, target: 0.14 },
  uplink:  { id: '#bp-card-uplink',  kind: 'spectrum', cur: 0.18, target: 0.18 }
};

const RULE_LABELS = {
  'device-block': '設備禁網',
  'unverified-drop': 'Mode A 攔截',
  'relay': '中繼直連',
  'quic': 'QUIC 阻斷',
  'device-direct': '設備直連',
  'device-tunnel': '設備入籠',
  'relay-other-port': '中繼他埠入籠',
  'device-game': '極速光道',
  'tunnel-range': '強制IP入籠',
  'tunnel-domain': 'SmartDNS 暗面釘選',
  'domestic': '國內直連',
  'domestic-domain': 'SmartDNS 國內',
  'tunnel-port': '海外 UDP 入籠',
  'rest-tunnel': '餘流歸籠→分流隧道',
  'rest-direct': '餘流→直連'
};

// Normalized 0..1 wave phase & energy: 0=vip, 1=tw-home, 2=harvest, 3=weave_out, 4=ingress/uplink
const waveState = [
  { phase: 0.08, vel: 0.04, targetVel: 0.04, glow: 0.04, targetGlow: 0.04, width: 1.65, targetWidth: 1.65 },
  { phase: 0.36, vel: 0.04, targetVel: 0.04, glow: 0.04, targetGlow: 0.04, width: 1.65, targetWidth: 1.65 },
  { phase: 0.64, vel: 0.04, targetVel: 0.04, glow: 0.04, targetGlow: 0.04, width: 1.65, targetWidth: 1.65 },
  { phase: 0.18, vel: 0.04, targetVel: 0.04, glow: 0.04, targetGlow: 0.04, width: 1.65, targetWidth: 1.65 },
  { phase: 0.52, vel: 0.04, targetVel: 0.04, glow: 0.04, targetGlow: 0.04, width: 1.65, targetWidth: 1.65 }
];

function relBox(elNode, rootRect) {
  if (!elNode) return null;
  const r = elNode.getBoundingClientRect();
  return {
    x: r.left - rootRect.left,
    y: r.top - rootRect.top,
    w: r.width,
    h: r.height,
    cx: r.left - rootRect.left + r.width * 0.5,
    cy: r.top - rootRect.top + r.height * 0.5,
    right: r.right - rootRect.left,
    bottom: r.bottom - rootRect.top
  };
}

// Drive per-module border saturation and bloom luminance from hotspot intensity (0..1)
function paintModuleHeat(m, h) {
  const node = $(m.id);
  if (!node) return;
  const k = Math.max(0.03, Math.min(1, h));
  const paintKey = `${m.kind}:${m.rgb || ''}:${Math.round(k * 200)}`;
  if (m._lastPaintKey === paintKey) return;
  m._lastPaintKey = paintKey;
  const sat = 0.16 + 0.84 * Math.pow(k, 0.78);
  const bdrA = (0.30 + 0.62 * Math.pow(k, 0.70)).toFixed(3);
  const glowA = (0.02 + 0.28 * Math.pow(k, 1.15)).toFixed(3);
  const bloomA = (0.006 + 0.12 * Math.pow(k, 1.25)).toFixed(3);
  const insetA = (0.01 + 0.08 * Math.pow(k, 1.10)).toFixed(3);
  const blur1 = Math.round(6 + 6 * k);
  const blur2 = Math.round(10 + 4 * k);

  if (m.kind === 'spectrum') {
    const stops = SPECTRUM_STOPS.map((rgb, idx) => {
      const lit = desatObsidianRgb(rgb, sat);
      const pct = Math.round((idx / (SPECTRUM_STOPS.length - 1)) * 100);
      return `rgba(${lit}, ${bdrA}) ${pct}%`;
    });
    const rLit = desatObsidianRgb(SPECTRUM_STOPS[0], sat);
    const gLit = desatObsidianRgb(SPECTRUM_STOPS[3], sat);
    const bLit = desatObsidianRgb(SPECTRUM_STOPS[5], sat);
    const vLit = desatObsidianRgb(SPECTRUM_STOPS[6], sat);
    const sA = (0.025 + 0.21 * Math.pow(k, 1.12)).toFixed(3);
    const vA = (0.018 + 0.16 * Math.pow(k, 1.18)).toFixed(3);
    const rA = (0.04 + 0.075 * Math.pow(k, 0.85)).toFixed(3);
    node.style.setProperty('--bp-spec-grad', `linear-gradient(135deg, ${stops.join(', ')})`);
    node.style.setProperty(
      '--bp-spec-wash',
      `linear-gradient(115deg, rgba(${rLit}, ${rA}) 0%, rgba(${gLit}, ${rA}) 40%, rgba(${bLit}, ${rA}) 72%, rgba(${vLit}, ${rA}) 100%)`
    );
    node.style.setProperty(
      '--bp-card-shadow',
      `-3px 0 ${blur1}px rgba(${rLit}, ${sA}), ` +
      `0 0 ${blur1}px rgba(${gLit}, ${sA}), ` +
      `3px 0 ${blur1}px rgba(${bLit}, ${sA}), ` +
      `5px 0 ${blur2}px rgba(${vLit}, ${vA}), ` +
      `inset 0 0 ${Math.round(8 + 6 * k)}px rgba(255, 255, 255, ${insetA}), ` +
      `0 8px 20px rgba(0, 0, 0, 0.78)`
    );
  } else {
    const lit = desatObsidianRgb(m.rgb, sat);
    const core = k > 0.72 ? mixWhiteRgb(lit, (k - 0.72) * 0.42) : lit;
    const fillA = (0.06 + 0.14 * Math.pow(k, 0.85)).toFixed(3);
    node.style.setProperty('--bp-lit-rgb', lit);
    node.style.setProperty('--bp-fill', fillA);
    node.style.setProperty('--bp-card-border', `rgba(${core}, ${bdrA})`);
    node.style.setProperty(
      '--bp-card-shadow',
      `0 0 ${blur1}px rgba(${lit}, ${glowA}), ` +
      `0 0 ${blur2}px rgba(${lit}, ${bloomA}), ` +
      `inset 0 0 ${Math.round(8 + 8 * k)}px rgba(${lit}, ${insetA}), ` +
      `0 8px 20px rgba(0, 0, 0, 0.78)`
    );
  }
}

function paintAllModuleHeats(snap = false, dt = 0.033) {
  let dirty = false;
  const ease = Math.min(1, 1 - Math.exp(-Math.max(0.004, dt) * 5.8));
  for (const key of Object.keys(moduleHeat)) {
    const m = moduleHeat[key];
    if (snap) {
      m.cur = m.target;
      paintModuleHeat(m, m.cur);
      dirty = true;
    } else if (Math.abs(m.target - m.cur) > 0.003) {
      m.cur += (m.target - m.cur) * ease;
      paintModuleHeat(m, m.cur);
      dirty = true;
    }
  }
  return dirty;
}

function setSegMeter(sel, ratio, count, colorName, active = false) {
  const node = $(sel);
  if (!node) return;
  renderSegMeter(node, ratio, count, colorName);
  const want = !!active;
  if (node.classList.contains('active') !== want) node.classList.toggle('active', want);
}

function paintQosBandHeat(sel, baseRgb, bps, qosTotBps) {
  const chip = $(sel);
  if (!chip) return;
  const ratio = bps > 32
    ? Math.min(1, Math.max(0.18, 0.16 + (bps / qosTotBps) * 0.55 + Math.min(0.45, Math.log10(1 + ((bps * 8) / 1e6) * 7) * 0.45)))
    : 0.04;
  const q = `${baseRgb}:${Math.round(ratio * 180)}`;
  if (chip._lastQ === q) return;
  chip._lastQ = q;
  const sat = 0.22 + 0.78 * Math.pow(ratio, 0.8);
  setVar(chip, '--qb-rgb', desatObsidianRgb(baseRgb, sat));
  setVar(chip, '--qb-fill', (0.06 + 0.18 * ratio).toFixed(3));
  setVar(chip, '--qb-inset-a', (0.06 + 0.18 * ratio).toFixed(3));
  setVar(chip, '--qb-bdr-a', (0.20 + 0.58 * ratio).toFixed(2));
  setVar(chip, '--qb-glow-blur', `${Math.round(4 + 14 * ratio)}px`);
  setVar(chip, '--qb-glow-a', (0.03 + 0.24 * ratio).toFixed(2));
}

function clipHalfPlane(ctx, ax, ay, bx, by, sideSign, W, H) {
  const dx = bx - ax;
  const dy = (by - ay) || 1;
  const yTop = -80;
  const yBot = H + 80;
  const xTop = ax + dx * ((yTop - ay) / dy);
  const xBot = ax + dx * ((yBot - ay) / dy);
  ctx.beginPath();
  if (sideSign < 0) {
    const xFar = Math.min(-80, xTop - 160, xBot - 160);
    ctx.moveTo(xFar, yTop);
    ctx.lineTo(xTop, yTop);
    ctx.lineTo(xBot, yBot);
    ctx.lineTo(xFar, yBot);
  } else {
    const xFar = Math.max(W + 80, xTop + 160, xBot + 160);
    ctx.moveTo(xTop, yTop);
    ctx.lineTo(xFar, yTop);
    ctx.lineTo(xFar, yBot);
    ctx.lineTo(xBot, yBot);
  }
  ctx.closePath();
  ctx.clip();
}

function drawLinkTag(ctx, x, y, text, rgb) {
  ctx.save();
  ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  const tw = ctx.measureText(text).width;
  const bx = x - tw * 0.5 - 5;
  const bw = tw + 10;
  ctx.fillStyle = 'rgba(4, 6, 12, 0.78)';
  ctx.fillRect(bx, y - 7, bw, 14);
  if (rgb === 'spectrum') {
    const g = ctx.createLinearGradient(bx, y, bx + bw, y);
    for (let i = 0; i < 6; i++) g.addColorStop(i / 5, `rgba(${spectralColor(i, 6).rgb}, 0.74)`);
    ctx.strokeStyle = g;
  } else {
    ctx.strokeStyle = `rgba(${rgb}, 0.48)`;
  }
  ctx.lineWidth = 1;
  ctx.strokeRect(bx, y - 7, bw, 14);
  ctx.fillStyle = rgb === 'spectrum'
    ? 'rgba(244, 247, 252, 0.96)'
    : `rgba(${mixWhiteRgb(rgb, 0.40)}, 0.94)`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y);
  ctx.restore();
}

// Parallel 21-wavelength spectral ribbon bridge for same-column vertical module links
function drawRefractedVerticalBridge(ctx, topCard, botCard, waveSt, phaseOffset, tagText) {
  const y0 = topCard.bottom - 1;
  const y1 = botCard.y + 1;
  const gap = y1 - y0;
  if (gap <= 10) return;

  const cx = (topCard.cx + botCard.cx) * 0.5;
  const N = 21;
  const halfW = 27;
  const ribbonW = halfW * 2;
  const pitch = ribbonW / N;
  const g = Math.max(0.08, Math.min(1, waveSt?.glow ?? 0.10));
  const sat = 0.25 + 0.75 * g;
  const strands = S.status?.strands;

  ctx.save();

  // Soft Gaussian outer atmospheric halo across the parallel spectrum band
  const auraGrad = ctx.createLinearGradient(cx - halfW - 10, 0, cx + halfW + 10, 0);
  auraGrad.addColorStop(0, `rgba(${spectralColor(0, 7).rgb}, 0)`);
  for (let k = 0; k < 7; k++) {
    const u = 0.14 + (k / 6) * 0.72;
    const tc = desatObsidianRgb(spectralColor(k, 7).rgb, sat);
    auraGrad.addColorStop(u, `rgba(${tc}, ${(0.045 + g * 0.095).toFixed(3)})`);
  }
  auraGrad.addColorStop(1, `rgba(${spectralColor(6, 7).rgb}, 0)`);

  ctx.fillStyle = auraGrad;
  ctx.fillRect(cx - halfW - 10, y0, ribbonW + 20, gap);

  // 21 strictly parallel wavelength filaments (700nm Red left -> 380nm Violet right)
  for (let i = 0; i < N; i++) {
    const sObj = Array.isArray(strands) && strands.length ? strands[i % strands.length] : null;
    const healthy = sObj ? sObj.healthy !== false : true;
    const sRate = sObj ? (Number(sObj.now || sObj.rate || 0) + Number(sObj.up_now || sObj.up || 0)) : 0;
    const sAct = sRate > 0 ? Math.min(1, Math.log10(1 + sRate / 1024) / 3.4) : 0;
    const e = healthy ? Math.min(1, Math.max(0.10, g * 0.40 + sAct * 0.80)) : 0.04;

    const col = spectralColor(i, N);
    const toneRgb = desatObsidianRgb(col.rgb, 0.28 + e * 0.72);
    const xL = cx - halfW + i * pitch;
    const xMid = xL + pitch * 0.5;

    const ribGrad = ctx.createLinearGradient(0, y0, 0, y1);
    ribGrad.addColorStop(0.00, `rgba(${toneRgb}, ${(0.20 + e * 0.56).toFixed(3)})`);
    ribGrad.addColorStop(0.50, `rgba(${toneRgb}, ${(0.14 + e * 0.44).toFixed(3)})`);
    ribGrad.addColorStop(1.00, `rgba(${toneRgb}, ${(0.22 + e * 0.58).toFixed(3)})`);

    ctx.fillStyle = ribGrad;
    ctx.fillRect(xL, y0, pitch + 0.15, gap);

    if (healthy && e > 0.28) {
      ctx.strokeStyle = `rgba(${col.rgb}, ${(e * 0.20).toFixed(3)})`;
      ctx.lineWidth = 2.8 + e * 2.4;
      ctx.beginPath();
      ctx.moveTo(xMid, y0);
      ctx.lineTo(xMid, y1);
      ctx.stroke();
    }

    ctx.strokeStyle = `rgba(${mixWhiteRgb(toneRgb, e * 0.52)}, ${(0.20 + e * 0.68).toFixed(3)})`;
    ctx.lineWidth = healthy ? (0.85 + e * 1.15) : 0.5;
    ctx.beginPath();
    ctx.moveTo(xMid, y0);
    ctx.lineTo(xMid, y1);
    ctx.stroke();

    if (healthy && (e > 0.22 || g > 0.14)) {
      ctx.strokeStyle = makeFlowShimmerGradient(
        ctx, xMid, y0, xMid, y1, waveSt, phaseOffset + i * 0.015,
        mixWhiteRgb(col.rgb, 0.55), 0.22 + e * 0.46
      );
      ctx.lineWidth = 1.0 + e * 1.1;
      ctx.beginPath();
      ctx.moveTo(xMid, y0);
      ctx.lineTo(xMid, y1);
      ctx.stroke();
    }
  }

  ctx.restore();
  if (tagText) drawLinkTag(ctx, cx, (y0 + y1) * 0.5, tagText, 'spectrum');
}

function makeFlowShimmerGradient(ctx, x0, y0, x1, y1, st, phaseOffset, rgb, maxAlpha) {
  const p = (st.phase + phaseOffset) % 1.0;
  const grad = ctx.createLinearGradient(x0, y0, x1, y1);
  for (let i = 0; i <= 6; i++) {
    const u = i / 6;
    const d1 = Math.abs((((u - p) % 1 + 1.5) % 1) - 0.5);
    const wave = Math.exp(-Math.pow(d1 / 0.16, 2));
    grad.addColorStop(u, `rgba(${rgb}, ${Math.min(maxAlpha, wave * st.glow * maxAlpha).toFixed(3)})`);
  }
  return grad;
}

function fillBeamQuad(ctx, x0, y0, x1, y1, nx, ny, halfW, fillStyle) {
  ctx.fillStyle = fillStyle;
  ctx.beginPath();
  ctx.moveTo(x0 - nx * halfW, y0 - ny * halfW);
  ctx.lineTo(x1 - nx * halfW, y1 - ny * halfW);
  ctx.lineTo(x1 + nx * halfW, y1 + ny * halfW);
  ctx.lineTo(x0 + nx * halfW, y0 + ny * halfW);
  ctx.closePath();
  ctx.fill();
}

// Traffic-reactive Fig-5 smooth Gaussian glow + obsidian-weighted saturation (mirrors 03 光譜)
function drawSmoothStraightBeam(ctx, x0, y0, x1, y1, rgb, st, phaseOffset = 0, auraScale = 1) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len < 1.5) return;

  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const mx = (x0 + x1) * 0.5;
  const my = (y0 + y1) * 0.5;
  const g = Math.max(0, Math.min(1, st.glow));
  const sat = 0.20 + 0.80 * Math.min(1, g * 1.25);
  const active = st.vel > 0.05 && g > 0.12;
  const makePerpGrad = (halfW) => ctx.createLinearGradient(
    mx - nx * halfW, my - ny * halfW,
    mx + nx * halfW, my + ny * halfW
  );

  ctx.save();
  if (rgb === 'spectrum') {
    const totalHalf = Math.max(2.6, st.width * 1.40);
    const auraHalf = totalHalf + (9.5 + g * 6.5) * auraScale;
    const redRgb = desatObsidianRgb(spectralColor(0, 7).rgb, sat);
    const midRgb = desatObsidianRgb(spectralColor(3, 7).rgb, sat);
    const vioRgb = desatObsidianRgb(spectralColor(6, 7).rgb, sat);
    const auraA = g > 0.04 ? g * 0.20 * auraScale : 0;

    if (auraA > 0.004) {
      const uTopIn = 0.5 - (totalHalf * 0.72) / auraHalf;
      const uTopOut = 0.5 - (totalHalf * 1.32) / auraHalf;
      const uBotIn = 0.5 + (totalHalf * 0.72) / auraHalf;
      const uBotOut = 0.5 + (totalHalf * 1.32) / auraHalf;
      const haloGrad = makePerpGrad(auraHalf);
      haloGrad.addColorStop(0.00, `rgba(${redRgb}, 0)`);
      haloGrad.addColorStop(uTopOut, `rgba(${redRgb}, ${(auraA * 0.34).toFixed(3)})`);
      haloGrad.addColorStop(uTopIn, `rgba(${redRgb}, ${auraA.toFixed(3)})`);
      haloGrad.addColorStop(0.50, `rgba(${midRgb}, ${(auraA * 0.52).toFixed(3)})`);
      haloGrad.addColorStop(uBotIn, `rgba(${vioRgb}, ${auraA.toFixed(3)})`);
      haloGrad.addColorStop(uBotOut, `rgba(${vioRgb}, ${(auraA * 0.34).toFixed(3)})`);
      haloGrad.addColorStop(1.00, `rgba(${vioRgb}, 0)`);

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      fillBeamQuad(ctx, x0, y0, x1, y1, nx, ny, auraHalf, haloGrad);
      ctx.restore();
    }

    const bodyHalf = totalHalf + 0.8;
    const bandA = (0.26 + g * 0.68).toFixed(3);
    const specGrad = makePerpGrad(bodyHalf);
    specGrad.addColorStop(0.00, `rgba(${redRgb}, 0)`);
    for (let i = 0; i < 7; i++) {
      specGrad.addColorStop(0.10 + (i / 6) * 0.80, `rgba(${desatObsidianRgb(spectralColor(i, 7).rgb, sat)}, ${bandA})`);
    }
    specGrad.addColorStop(1.00, `rgba(${vioRgb}, 0)`);
    fillBeamQuad(ctx, x0, y0, x1, y1, nx, ny, bodyHalf, specGrad);

    if (active) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const shim = makeFlowShimmerGradient(ctx, x0, y0, x1, y1, st, phaseOffset, '255, 255, 255', 0.15);
      fillBeamQuad(ctx, x0, y0, x1, y1, nx, ny, totalHalf * 0.84, shim);
      ctx.restore();
    }
  } else {
    const bodyRgb = desatObsidianRgb(rgb, sat);
    const crestRgb = mixWhiteRgb(bodyRgb, 0.42 * g);
    const coreHalf = 1.35 + g * 1.20;
    const glowHalf = (10.5 + g * 7.5) * auraScale;
    const peakA = g > 0.04 ? (g * 0.22 * (0.72 + 0.28 * auraScale)) : 0;

    if (peakA > 0.004) {
      const haloGrad = makePerpGrad(glowHalf);
      for (let k = 0; k <= 8; k++) {
        const u = k / 8;
        const t = (u - 0.5) * 2;
        const a = (k === 0 || k === 8) ? 0 : peakA * Math.exp(-(t * t) / 0.18);
        haloGrad.addColorStop(u, `rgba(${bodyRgb}, ${a.toFixed(4)})`);
      }
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      fillBeamQuad(ctx, x0, y0, x1, y1, nx, ny, glowHalf, haloGrad);
      ctx.restore();
    }

    const bodyHalf = coreHalf + 0.85;
    const edgeA = (0.22 + g * 0.68).toFixed(3);
    const centerA = (0.28 + g * 0.70).toFixed(3);
    const bodyGrad = makePerpGrad(bodyHalf);
    bodyGrad.addColorStop(0.00, `rgba(${bodyRgb}, 0)`);
    bodyGrad.addColorStop(0.24, `rgba(${bodyRgb}, ${edgeA})`);
    bodyGrad.addColorStop(0.50, `rgba(${crestRgb}, ${centerA})`);
    bodyGrad.addColorStop(0.76, `rgba(${bodyRgb}, ${edgeA})`);
    bodyGrad.addColorStop(1.00, `rgba(${bodyRgb}, 0)`);
    fillBeamQuad(ctx, x0, y0, x1, y1, nx, ny, bodyHalf, bodyGrad);

    if (active) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const shim = makeFlowShimmerGradient(
        ctx, x0, y0, x1, y1, st, phaseOffset, mixWhiteRgb(bodyRgb, 0.45), 0.20
      );
      fillBeamQuad(ctx, x0, y0, x1, y1, nx, ny, coreHalf * 0.88, shim);
      ctx.restore();
    }
  }
  ctx.restore();
}

// 45-45-90 Total Internal Reflection Crystal Prism placed at each 90-degree beam bend
function drawRightAngleTurningPrism(ctx, prism) {
  const { x, y, inDir, outDir, rgb, glow, r } = prism;
  const g = Math.max(0, Math.min(1, glow));
  const sat = 0.22 + 0.78 * Math.min(1, g * 1.25);
  const tintRgb = desatObsidianRgb(rgb, sat);

  const cX = x + r * (-inDir.x + outDir.x);
  const cY = y + r * (-inDir.y + outDir.y);
  const aX = x + r * (inDir.x + outDir.x);
  const aY = y + r * (inDir.y + outDir.y);
  const bX = x + r * (-inDir.x - outDir.x);
  const bY = y + r * (-inDir.y - outDir.y);

  ctx.save();
  ctx.fillStyle = '#04060a';
  ctx.beginPath();
  ctx.moveTo(cX, cY);
  ctx.lineTo(aX, aY);
  ctx.lineTo(bX, bY);
  ctx.closePath();
  ctx.fill();

  ctx.save();
  ctx.clip();
  const sheeR = r * 1.18;
  const sheen = ctx.createRadialGradient(x, y, 0, x, y, sheeR);
  sheen.addColorStop(0.00, `rgba(${mixWhiteRgb(tintRgb, 0.50 * g)}, ${(0.06 + g * 0.42).toFixed(3)})`);
  sheen.addColorStop(0.65, `rgba(${tintRgb}, ${(0.02 + g * 0.14).toFixed(3)})`);
  sheen.addColorStop(1.00, `rgba(${tintRgb}, 0)`);
  ctx.fillStyle = sheen;
  ctx.fillRect(x - r - 2, y - r - 2, r * 2 + 4, r * 2 + 4);
  ctx.restore();

  ctx.strokeStyle = `rgba(180, 198, 224, ${(0.34 + g * 0.30).toFixed(3)})`;
  ctx.lineWidth = 1.0;
  ctx.beginPath();
  ctx.moveTo(cX, cY);
  ctx.lineTo(aX, aY);
  ctx.lineTo(bX, bY);
  ctx.closePath();
  ctx.stroke();

  if (g > 0.08) {
    ctx.shadowColor = `rgba(${tintRgb}, ${(g * 0.48).toFixed(3)})`;
    ctx.shadowBlur = g * 4;
  }
  ctx.strokeStyle = `rgba(${mixWhiteRgb(tintRgb, 0.55 * g)}, ${(0.32 + g * 0.62).toFixed(3)})`;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(aX, aY);
  ctx.lineTo(bX, bY);
  ctx.stroke();
  ctx.restore();
}

function clipHalfRectY(ctx, yEdge, sideSign, W, H) {
  ctx.beginPath();
  if (sideSign < 0) ctx.rect(-40, -40, W + 80, yEdge + 40);
  else ctx.rect(-40, yEdge, W + 80, H - yEdge + 40);
  ctx.clip();
}

function drawOrthoStepWithPrisms(ctx, rawPts, rgb, st, phaseOffset, prismsQueue, opts = {}) {
  const pts = [];
  for (const p of rawPts) {
    const prev = pts[pts.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 0.5) {
      pts.push({ x: p.x, y: p.y });
    }
  }
  if (pts.length < 2) return;

  const segs = [];
  let totalLen = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const dx = pts[i + 1].x - pts[i].x;
    const dy = pts[i + 1].y - pts[i].y;
    const l = Math.hypot(dx, dy);
    segs.push({ ux: dx / (l || 1), uy: dy / (l || 1), len: l, cumStart: totalLen });
    totalLen += l;
  }
  if (totalLen < 2) return;

  const baseR = opts.prismRadius ?? 6.5;
  const cornerRadii = new Array(pts.length).fill(0);
  for (let i = 1; i < pts.length - 1; i++) {
    const inS = segs[i - 1];
    const outS = segs[i];
    if (Math.abs(inS.ux * outS.ux + inS.uy * outS.uy) < 0.05) {
      const rFit = Math.min(baseR, inS.len * 0.42, outS.len * 0.42);
      if (rFit >= 3.8) {
        cornerRadii[i] = rFit;
        prismsQueue.push({
          x: pts[i].x,
          y: pts[i].y,
          inDir: { x: inS.ux, y: inS.uy },
          outDir: { x: outS.ux, y: outS.uy },
          rgb: rgb === 'spectrum' ? '195, 222, 255' : rgb,
          glow: st.glow,
          r: rFit
        });
      }
    }
  }

  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s.len < 1.5) continue;
    const trimA = cornerRadii[i] > 0 ? cornerRadii[i] - 0.8 : 0;
    const trimB = cornerRadii[i + 1] > 0 ? cornerRadii[i + 1] - 0.8 : 0;
    if (s.len - trimA - trimB < 1.0) continue;

    const sx = pts[i].x + s.ux * trimA;
    const sy = pts[i].y + s.uy * trimA;
    const ex = pts[i + 1].x - s.ux * trimB;
    const ey = pts[i + 1].y - s.uy * trimB;
    const segPhase = phaseOffset + (s.cumStart + trimA) / Math.max(80, totalLen);

    const clipFn = (i === 0 && opts.clipFirst) ? opts.clipFirst
      : ((i === segs.length - 1 && opts.clipLast) ? opts.clipLast : null);

    if (clipFn) {
      ctx.save();
      clipFn(ctx);
      drawSmoothStraightBeam(ctx, sx, sy, ex, ey, rgb, st, segPhase, opts.auraScale ?? 1);
      ctx.restore();
    } else {
      drawSmoothStraightBeam(ctx, sx, sy, ex, ey, rgb, st, segPhase, opts.auraScale ?? 1);
    }
  }

  if (opts.tag && totalLen >= 18) {
    const tp = opts.tagAt || { x: (pts[0].x + pts[pts.length - 1].x) * 0.5, y: (pts[0].y + pts[pts.length - 1].y) * 0.5 };
    drawLinkTag(ctx, tp.x, tp.y, opts.tag, rgb);
  }
}

function drawCrystalPrism(ctx, g, mode) {
  const { cx, cy, topX, topY, leftX, leftY, rightX, rightY, entryX, exitX } = g;
  const gSpec = waveState[4].glow;
  const avgG = Math.max(waveState[0].glow, waveState[1].glow, waveState[2].glow, gSpec);
  const raySts = [
    { x: topX,   y: topY,   rgb: '242, 90, 90',   g: waveState[0].glow },
    { x: exitX,  y: cy,     rgb: '87, 209, 146',  g: waveState[1].glow },
    { x: cx,     y: leftY,  rgb: '100, 174, 245', g: waveState[2].glow },
  ];

  ctx.fillStyle = '#04060a';
  ctx.beginPath();
  ctx.moveTo(topX, topY);
  ctx.lineTo(rightX, rightY);
  ctx.lineTo(leftX, leftY);
  ctx.closePath();
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(topX, topY);
  ctx.lineTo(rightX, rightY);
  ctx.lineTo(leftX, leftY);
  ctx.closePath();
  ctx.clip();

  // Internal optical refraction rays & soft focus flare scaled strictly by live traffic
  const focusX = mode === 'split' ? entryX : exitX;
  const rad = Math.max(10, Math.hypot(exitX - entryX, 0) * 1.15);
  const focusGrad = ctx.createRadialGradient(focusX, cy, 0, cx, cy, rad);
  focusGrad.addColorStop(0.00, `rgba(232, 242, 255, ${(0.08 + gSpec * 0.56).toFixed(3)})`);
  focusGrad.addColorStop(0.42, `rgba(186, 214, 248, ${(0.03 + gSpec * 0.22).toFixed(3)})`);
  focusGrad.addColorStop(1.00, 'rgba(140, 175, 220, 0)');
  ctx.fillStyle = focusGrad;
  ctx.fillRect(leftX - 2, topY - 2, (rightX - leftX) + 4, (leftY - topY) + 4);

  const midTargetX = mode === 'split' ? entryX : exitX;
  for (let i = 0; i < raySts.length; i++) {
    const tgt = raySts[i];
    const rx = (mode === 'merge' && i === 1) ? entryX : tgt.x;
    const lg = ctx.createLinearGradient(midTargetX, cy, rx, tgt.y);
    const a = 0.04 + tgt.g * 0.34;
    lg.addColorStop(0.0, `rgba(225, 238, 255, ${(a * 0.7).toFixed(3)})`);
    lg.addColorStop(1.0, `rgba(${desatObsidianRgb(tgt.rgb, 0.22 + 0.78 * tgt.g)}, ${a.toFixed(3)})`);
    ctx.strokeStyle = lg;
    ctx.lineWidth = 1.6 + tgt.g * 1.6;
    ctx.beginPath();
    ctx.moveTo(midTargetX, cy);
    ctx.lineTo(rx, tgt.y);
    ctx.stroke();
  }
  ctx.restore();

  ctx.save();
  if (avgG > 0.08) {
    ctx.shadowColor = `rgba(186, 216, 250, ${(avgG * 0.30).toFixed(3)})`;
    ctx.shadowBlur = avgG * 6;
  }
  ctx.strokeStyle = `rgba(220, 234, 252, ${(0.44 + avgG * 0.44).toFixed(3)})`;
  ctx.lineWidth = 1.45;
  ctx.beginPath();
  ctx.moveTo(topX, topY);
  ctx.lineTo(rightX, rightY);
  ctx.lineTo(leftX, leftY);
  ctx.closePath();
  ctx.stroke();
  ctx.restore();
}

function makePrismGeom(cx, cy, side) {
  const triH = (side * Math.sqrt(3)) / 2;
  const topX = cx;
  const topY = cy - triH * 0.52;
  const leftX = cx - side * 0.5;
  const leftY = topY + triH;
  const rightX = cx + side * 0.5;
  const rightY = topY + triH;
  const tMid = (cy - topY) / triH;
  const entryX = topX + (leftX - topX) * tMid;
  const exitX = topX + (rightX - topX) * tMid;
  return { cx, cy, side, triH, topX, topY, leftX, leftY, rightX, rightY, entryX, exitX };
}

function drawDualPrismPipeline(ctx, W, H, ing, vip, tun, dom, qos, prismsQueue) {
  const s2Left = Math.min(vip.x, tun.x, dom.x);
  const s2Right = Math.max(vip.right, tun.right, dom.right);
  const gap1W = s2Left - ing.right;
  const gap2W = qos.x - s2Right;
  if (gap1W < 30 || gap2W < 30) return;

  // Left Main Prism sits LOWER (aligned toward NFTABLES CLASSIFY), Right Merge Prism sits HIGHER (toward 3-BAND HTB)
  const safeTop1 = Math.max(ing.y + 22, tun.y + 22, vip.cy + 28);
  const safeBot1 = Math.min(ing.bottom - 22, tun.bottom - 22, dom.cy - 40);
  const y1 = safeTop1 <= safeBot1
    ? Math.max(safeTop1, Math.min(safeBot1, safeTop1 + (safeBot1 - safeTop1) * 0.90, ing.cy - 8))
    : Math.max(ing.y + 18, Math.min(tun.bottom - 18, tun.cy + 28));

  const safeTop2 = Math.max(tun.y + 22, qos.y + 22, vip.cy + 40);
  const safeBot2 = Math.min(tun.bottom - 22, qos.bottom - 22, dom.cy - 40);
  const y2 = safeTop2 <= safeBot2
    ? Math.max(safeTop2, Math.min(safeBot2, Math.max(qos.cy + 18, safeTop2 + (safeBot2 - safeTop2) * 0.16)))
    : Math.max(tun.y + 18, Math.min(qos.bottom - 18, qos.cy + 18));

  // === GAP 1: Symmetric 1 -> 3 Main Dispersion Prism on Gap 1 Lower Axis ===
  const g1 = makePrismGeom(ing.right + gap1W * 0.50, y1, Math.max(26, Math.min(38, gap1W * 0.34)));

  drawOrthoStepWithPrisms(
    ctx,
    [{ x: ing.right - 1, y: y1 }, { x: g1.entryX + 12, y: y1 }],
    'spectrum', waveState[4], 0.04, prismsQueue,
    { clipFirst: (c) => clipHalfPlane(c, g1.topX, g1.topY, g1.leftX, g1.leftY, -1, W, H) }
  );

  // Branch 0 (Red @vip_lane): exits apex UP -> SINGLE 45-deg prism -> RIGHT (1 bend)
  drawOrthoStepWithPrisms(
    ctx,
    [{ x: g1.cx, y: g1.topY + 2 }, { x: g1.cx, y: vip.cy }, { x: vip.x + 1, y: vip.cy }],
    '242, 90, 90', waveState[0], 0.00, prismsQueue,
    { clipFirst: (c) => clipHalfRectY(c, g1.topY + 1, -1, W, H), prismRadius: 6.5 }
  );

  // Branch 1 (Green TW-HOME): exits right bevel STRAIGHT RIGHT (0 bends)
  drawOrthoStepWithPrisms(
    ctx,
    [{ x: g1.exitX - 12, y: y1 }, { x: tun.x + 1, y: y1 }],
    '87, 209, 146', waveState[1], 0.16, prismsQueue,
    { clipFirst: (c) => clipHalfPlane(c, g1.topX, g1.topY, g1.rightX, g1.rightY, 1, W, H) }
  );

  // Branch 2 (Blue Burst-Harvest): exits flat base DOWN -> SINGLE 45-deg prism -> RIGHT (1 bend)
  drawOrthoStepWithPrisms(
    ctx,
    [{ x: g1.cx, y: g1.leftY - 2 }, { x: g1.cx, y: dom.cy }, { x: dom.x + 1, y: dom.cy }],
    '100, 174, 245', waveState[2], 0.32, prismsQueue,
    { clipFirst: (c) => clipHalfRectY(c, g1.leftY - 1, 1, W, H), prismRadius: 6.5 }
  );

  drawCrystalPrism(ctx, g1, 'split');

  // === GAP 2: Symmetric 3 -> 1 Recombination Merge Prism on Gap 2 Upper Axis ===
  const g2 = makePrismGeom(s2Right + gap2W * 0.50, y2, Math.max(26, Math.min(38, gap2W * 0.36)));

  // Branch 0 (Red @vip_lane): RIGHT -> SINGLE 45-deg prism -> straight DOWN into apex (1 bend)
  drawOrthoStepWithPrisms(
    ctx,
    [{ x: vip.right - 1, y: vip.cy }, { x: g2.cx, y: vip.cy }, { x: g2.cx, y: g2.topY + 2 }],
    '242, 90, 90', waveState[0], 0.24, prismsQueue,
    { clipLast: (c) => clipHalfRectY(c, g2.topY + 1, -1, W, H), prismRadius: 6.5 }
  );

  // Branch 1 (Green TW-HOME): STRAIGHT RIGHT into left bevel (0 bends)
  drawOrthoStepWithPrisms(
    ctx,
    [{ x: tun.right - 1, y: y2 }, { x: g2.entryX + 12, y: y2 }],
    '87, 209, 146', waveState[1], 0.38, prismsQueue,
    { clipFirst: (c) => clipHalfPlane(c, g2.topX, g2.topY, g2.leftX, g2.leftY, -1, W, H) }
  );

  // Branch 2 (Blue Burst-Harvest): RIGHT -> SINGLE 45-deg prism -> straight UP into flat base (1 bend)
  drawOrthoStepWithPrisms(
    ctx,
    [{ x: dom.right - 1, y: dom.cy }, { x: g2.cx, y: dom.cy }, { x: g2.cx, y: g2.leftY - 2 }],
    '100, 174, 245', waveState[2], 0.52, prismsQueue,
    { clipLast: (c) => clipHalfRectY(c, g2.leftY - 1, 1, W, H), prismRadius: 6.5 }
  );

  // Unified Merged Spectrum Egress -> 3-BAND HTB + FQ_CODEL (0 bends)
  drawOrthoStepWithPrisms(
    ctx,
    [{ x: g2.exitX - 12, y: y2 }, { x: qos.x + 1, y: y2 }],
    'spectrum', waveState[4], 0.44, prismsQueue,
    { clipFirst: (c) => clipHalfPlane(c, g2.topX, g2.topY, g2.rightX, g2.rightY, 1, W, H) }
  );

  drawCrystalPrism(ctx, g2, 'merge');
}

let cachedBpLayout = null;
let bpLayoutDirty = true;
let lastCanvasPaintTs = 0;

function markBpLayoutDirty() {
  bpLayoutDirty = true;
}

function measureBpLayout(pipe) {
  const rect = pipe.getBoundingClientRect();
  if (rect.width < 40 || rect.height < 40) return null;
  const pre = relBox($('#bp-card-pregate'), rect);
  const ing = relBox($('#bp-card-ingress'), rect);
  const vip = relBox($('#bp-card-vip'), rect);
  const tun = relBox($('#bp-card-tun'), rect);
  const dom = relBox($('#bp-card-dom'), rect);
  const qos = relBox($('#bp-card-qos'), rect);
  const up  = relBox($('#bp-card-uplink'), rect);
  if (!pre || !ing || !vip || !tun || !dom || !qos || !up) return null;
  cachedBpLayout = { width: rect.width, height: rect.height, pre, ing, vip, tun, dom, qos, up };
  bpLayoutDirty = false;
  return cachedBpLayout;
}

function renderWaveguidesCanvas() {
  const pipe = $('#bp-pipeline');
  const canvas = $('#bp-flow-canvas');
  if (!pipe || !canvas) return;

  const lay = (!bpLayoutDirty && cachedBpLayout) ? cachedBpLayout : measureBpLayout(pipe);
  if (!lay) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cw = Math.round(lay.width * dpr);
  const ch = Math.round(lay.height * dpr);
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }

  const { pre, ing, vip, tun, dom, qos, up } = lay;

  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, lay.width, lay.height);

  const prismsQueue = [];

  // Stage 1 Vertical Conduit: Guard & SmartDNS -> Nftables Classify Engine (uninterrupted parallel spectrum)
  if (ing.y - pre.bottom > 6) {
    drawRefractedVerticalBridge(ctx, pre, ing, waveState[4], 0.00);
  }

  // Inter-Engine Vertical Cross-Feed: TW-HOME (TProxy weave_out) -> Burst-Harvest Pool
  if (dom.y - tun.bottom > 6) {
    drawRefractedVerticalBridge(ctx, tun, dom, waveState[3], 0.12);
  }

  // Stage 3 Vertical Convergence: 3-Band HTB QoS -> 21-Uplink NAT & Egress
  if (up.y - qos.bottom > 6) {
    drawRefractedVerticalBridge(ctx, qos, up, waveState[4], 0.30);
  }

  // Symmetric Center-Axis Dual Prisms + Single-Bend 45-deg TIR Mirrors
  drawDualPrismPipeline(ctx, lay.width, lay.height, ing, vip, tun, dom, qos, prismsQueue);

  // Render all 45-degree crystal turning prisms crisply above straight beam spans
  for (const p of prismsQueue) drawRightAngleTurningPrism(ctx, p);

  ctx.restore();
}

function stepAnimation(now) {
  if (S.tab !== 'blueprint' || document.visibilityState === 'hidden') {
    rafId = null;
    lastFrameTs = 0;
    return;
  }

  const dt = lastFrameTs ? Math.min(0.08, Math.max(0.004, (now - lastFrameTs) / 1000)) : 0.016;
  lastFrameTs = now;
  const kWave = Math.min(1, 1 - Math.exp(-dt * 5.2));

  for (let k = 0; k < waveState.length; k++) {
    const b = waveState[k];
    b.vel += (b.targetVel - b.vel) * kWave;
    b.glow += (b.targetGlow - b.glow) * kWave;
    b.width += (b.targetWidth - b.width) * kWave;
    b.phase = (b.phase + b.vel * dt) % 1.0;
  }

  let heatDirty = false;
  const heatElapsed = now - lastHeatPaintTs;
  if (heatElapsed >= 33) {
    lastHeatPaintTs = now;
    heatDirty = paintAllModuleHeats(false, Math.min(0.1, heatElapsed / 1000));
  }

  if (bpLayoutDirty || !lastCanvasPaintTs || (now - lastCanvasPaintTs) >= 28 || heatDirty) {
    lastCanvasPaintTs = now;
    renderWaveguidesCanvas();
  }
  rafId = requestAnimationFrame(stepAnimation);
}

export function startBlueprintAnim() {
  if (S.tab !== 'blueprint' || document.visibilityState === 'hidden') return;
  if (!rafId) {
    lastFrameTs = 0;
    rafId = requestAnimationFrame(stepAnimation);
  }
}

export function stopBlueprintAnim() {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = null;
    lastFrameTs = 0;
    lastCanvasPaintTs = 0;
  }
}

export function closeSysModal() {
  drawerOpen = false;
  $('#sys-modal-scrim')?.classList.remove('open');
}

function apportionPct3(a, b, c) {
  const sum = a + b + c;
  if (sum <= 0) return [0, 0, 0];
  const raw = [(a / sum) * 100, (b / sum) * 100, (c / sum) * 100];
  const flr = raw.map(v => Math.floor(v));
  const rem = 100 - (flr[0] + flr[1] + flr[2]);
  const order = [0, 1, 2].sort((i, j) => (raw[j] - flr[j]) - (raw[i] - flr[i]));
  for (let k = 0; k < rem; k++) flr[order[k]]++;
  return flr;
}

function updateFlowPhysics(st) {
  const totalRate = (st.rate || 0) + (st.rate_up || 0);
  const vipS = (st.strands || []).find(s => s.vip);

  const rules = S.rules?.rules || [];
  let totPkts = 0, totBytes = 0, quicPkts = 0, quicBytes = 0;
  for (const r of rules) {
    const p = r.packets || 0;
    const b = r.bytes || 0;
    totPkts += p;
    totBytes += b;
    if (r.tag === 'quic') {
      quicPkts += p;
      quicBytes += b;
    }
  }

  const tel = st.telemetry || {};
  const br = tel.branches || {};
  const bv = br.vip || {};
  const bt = br.tunnel || {};
  const bd = br.direct || {};
  const tunRunning = !!st.tunnel?.running;

  const vipBps = bv.bps ?? 0;
  const tunBps = tunRunning ? (bt.bps ?? 0) : 0;
  const domBps = bd.bps ?? 0;
  const classifyBps = tel.classify?.bps ?? 0;

  const vipBytes = bv.bytes ?? 0;
  const tunKernelBytes = bt.k_bytes ?? 0;
  const domBytes = bd.bytes ?? 0;

  const activeSum = vipBps + tunBps + domBps;
  const [s0, s1, s2] = activeSum > 0
    ? [vipBps, tunBps, domBps]
    : [vipBytes, tunRunning ? tunKernelBytes : 0, domBytes];
  const shareSum = s0 + s1 + s2;
  const [vipPct, tunPct, domPct] = apportionPct3(s0, s1, s2);

  liveFlow.totPkts = totPkts;
  liveFlow.totBytes = totBytes;
  liveFlow.quicPkts = quicPkts;
  liveFlow.quicBytes = quicBytes;
  liveFlow.classifyBps = classifyBps;

  liveFlow.vipBps = vipBps;
  liveFlow.vipDownBytes = bv.down_bytes ?? 0;
  liveFlow.vipUpBytes = bv.up_bytes ?? 0;
  liveFlow.vipBytes = vipBytes;

  liveFlow.tunBps = tunBps;
  liveFlow.tunDownBps = tunRunning ? (bt.down_bps ?? 0) : 0;
  liveFlow.tunUpBps = tunRunning ? (bt.up_bps ?? 0) : 0;
  liveFlow.tunDownBytes = bt.down_bytes ?? 0;
  liveFlow.tunUpBytes = bt.up_bytes ?? 0;
  liveFlow.tunBytes = bt.bytes ?? 0;
  liveFlow.tunPkts = bt.k_packets ?? 0;
  liveFlow.tunConns = bt.conns ?? 0;

  liveFlow.domBps = domBps;
  liveFlow.domDownBps = bd.down_bps ?? 0;
  liveFlow.domUpBps = bd.up_bps ?? 0;
  liveFlow.domDownBytes = bd.down_bytes ?? 0;
  liveFlow.domUpBytes = bd.up_bytes ?? 0;
  liveFlow.domBytes = domBytes;
  liveFlow.domPkts = bd.packets ?? 0;

  liveFlow.vipShare = shareSum > 0 ? s0 / shareSum : 0;
  liveFlow.tunShare = shareSum > 0 ? s1 / shareSum : 0;
  liveFlow.domShare = shareSum > 0 ? s2 / shareSum : 0;
  liveFlow.vipPct = vipPct;
  liveFlow.tunPct = tunPct;
  liveFlow.domPct = domPct;

  const qBands = tel.qos?.bands || {};
  const qosSumBps = (qBands['1:10']?.bps || 0) + (qBands['1:20']?.bps || 0) + (qBands['1:30']?.bps || 0);

  const rates = [
    vipS && vipS.healthy ? vipBps : -1,
    st.tunnel?.on && tunRunning ? tunBps : -1,
    st.healthy_count > 0 ? domBps : -1,
    st.tunnel?.on && tunRunning ? tunBps : -1,
    totalRate
  ];

  const maxBps = Math.max(2048, vipBps, tunBps, domBps, totalRate);
  for (let k = 0; k < waveState.length; k++) {
    const bps = rates[k];
    const b = waveState[k];
    if (bps < 0 || bps <= 32) {
      b.targetVel = bps < 0 ? 0 : 0.04;
      b.targetGlow = 0;
      b.targetWidth = 1.65;
    } else {
      const mbps = (bps * 8) / 1e6;
      const absPulse = Math.min(1, Math.log10(1 + mbps * 7) / 1.55);
      const relPulse = bps / maxBps;
      const level = Math.min(1, Math.max(absPulse, relPulse * 0.42));
      b.targetVel = 0.14 + level * 1.10;
      b.targetGlow = level;
      b.targetWidth = 1.75 + level * 1.65;
    }
  }

  // Per-module hotspot calculation driving optical saturation & glow bloom
  const heatOf = (bps, floor = 0.03) => {
    if (bps < 0) return 0.02;
    if (bps <= 32) return floor;
    const mbps = (bps * 8) / 1e6;
    const absH = Math.min(1, Math.log10(1 + mbps * 7.5) / 1.45);
    const relH = bps / maxBps;
    return Math.min(1, Math.max(floor, 0.10 + absH * 0.55 + relH * 0.40));
  };

  moduleHeat.guard.rgb      = !st.ok ? '230, 108, 120' : (st.tunnel?.fail_open ? '235, 154, 94' : '170, 142, 240');
  moduleHeat.guard.target   = !st.ok ? 0.92 : (st.tunnel?.fail_open ? 0.72 : heatOf(tunBps + totalRate * 0.35, 0.10));
  moduleHeat.pregate.target = st.dns?.smartdns ? heatOf(totalRate * 0.65, 0.10) : 0.04;
  moduleHeat.ingress.target = heatOf(classifyBps, 0.10);
  moduleHeat.vip.target     = vipS && vipS.healthy ? heatOf(vipBps, 0.03) : 0.02;
  moduleHeat.tun.target     = tunRunning ? heatOf(tunBps, 0.06) : 0.03;
  moduleHeat.dom.target     = st.healthy_count > 0 ? heatOf(domBps, 0.08) : 0.03;
  moduleHeat.qos.target     = heatOf(qosSumBps || totalRate, 0.10);
  moduleHeat.uplink.target  = Math.min(1, heatOf(totalRate, 0.10) * 0.92 + Math.min(0.12, (st.sys?.load1 || 0) * 0.06));
}

function renderClassifyStrip() {
  const grid = $('#bp-classify-grid');
  if (!grid) return;
  const rules = S.rules?.rules || [];
  // Keep rules in exact nftables `chain classify` evaluation order; render every rule unconditionally so card height never jumps.
  const coreTags = [
    'device-block',
    'unverified-drop',
    'relay',
    'quic',
    'device-direct',
    'device-tunnel',
    'relay-other-port',
    'tunnel-range',
    'tunnel-domain',
    'domestic',
    'domestic-domain',
    'tunnel-port',
    'rest-tunnel'
  ];
  if (!rules.length) {
    if (grid._orderSig === '__empty__') return;
    grid._orderSig = '__empty__';
    grid._rowsByTag = new Map();
    const frag = document.createDocumentFragment();
    for (const tag of coreTags) {
      const label = RULE_LABELS[tag] || tag;
      const segEl = el('span', { class: 'seg-meter' });
      renderSegMeter(segEl, 0, 16, 'blue');
      frag.appendChild(el('div', {
        class: 'classify-bar-card',
        style: { '--cb-rgb': '52, 58, 72', '--cb-fill': '0', '--cb-bdr-a': '0.16', '--cb-glow-blur': '0px', '--cb-glow-a': '0' }
      },
        el('div', { class: 'classify-bar-head' },
          el('span', { class: 'c-muted text-clip' }, label),
          el('span', { class: 'c-muted classify-stat' }, '—')
        ),
        segEl
      ));
    }
    grid.innerHTML = '';
    grid.appendChild(frag);
    return;
  }

  const sig = `${S.rules?.tunnel_on ? 1 : 0}|` + rules.map(r => `${r.tag}:${r.packets || 0}:${r.bytes || 0}`).join(';');
  if (grid._lastSig === sig) return;
  grid._lastSig = sig;

  const tot = Math.max(1, rules.reduce((acc, r) => acc + (r.packets || 0), 0));
  const visible = rules;

  const orderSig = visible.map(r => r.tag).join(',');
  const needsRebuild = (grid._orderSig !== orderSig) || !grid._rowsByTag;
  const rowsByTag = needsRebuild ? new Map() : grid._rowsByTag;
  const frag = needsRebuild ? document.createDocumentFragment() : null;

  for (const r of visible) {
    const label = RULE_LABELS[r.tag] || r.tag;
    const pkts = r.packets || 0;
    const bytes = r.bytes || 0;
    const share = (pkts / tot) * 100;
    const fillPct = pkts > 0 ? Math.min(100, Math.max(6, Math.pow(share / 100, 0.58) * 100)) : 0;

    let colorName = 'blue';
    let colorRgb = '100, 174, 245';
    let textCls = 'c-blue';
    if (r.tag.includes('tunnel') || r.tag === 'rest-tunnel' || r.tag === 'relay-other-port') {
      colorName = 'mint';
      colorRgb = '87, 209, 146';
      textCls = 'c-mint';
    } else if (r.tag === 'device-game') {
      colorName = 'red';
      colorRgb = '242, 90, 90';
      textCls = 'c-red';
    } else if (r.tag === 'quic') {
      colorName = 'amber';
      colorRgb = '235, 154, 94';
      textCls = 'c-amber';
    } else if (r.tag === 'device-block' || r.tag === 'unverified-drop') {
      colorName = 'crimson';
      colorRgb = '230, 108, 120';
      textCls = 'c-crimson';
    }

    const rHeat = pkts > 0 ? Math.min(1, Math.max(0.08, Math.pow(share / 100, 0.52))) : 0;
    const heatRgb = pkts > 0 ? desatObsidianRgb(colorRgb, 0.24 + 0.76 * rHeat) : '52, 58, 72';
    const fillA = pkts > 0 ? (0.04 + 0.08 * rHeat).toFixed(3) : '0';
    const bdrA = pkts > 0 ? (0.28 + 0.58 * rHeat).toFixed(2) : '0.16';
    const glowBlur = pkts > 0 ? `${Math.round(4 + 14 * rHeat)}px` : '0px';
    const glowA = pkts > 0 ? (0.04 + 0.22 * rHeat).toFixed(2) : '0';

    const byteTxt = fmtBytes(bytes).replace(/\s+/g, '');
    const pktTxt = fmtPkts(pkts, true);
    const pctTxt = pkts > 0 ? (share >= 1 ? `${Math.round(share)}%` : `${share.toFixed(1)}%`) : '0%';
    const statTxt = `${byteTxt}·${pktTxt}·${pctTxt}`;

    let rec = rowsByTag.get(r.tag);
    if (!rec) {
      const labelEl = el('span', { class: `${pkts > 0 ? 'c-bright t-strong' : 'c-muted'} text-clip` }, label);
      const statEl = el('span', { class: `${pkts > 0 ? textCls : 'c-muted'} classify-stat` }, statTxt);
      const segEl = el('span', { class: `seg-meter${pkts > 0 ? ' active' : ''}` });
      const card = el('div', {
        class: `classify-bar-card ${pkts > 0 ? 'active' : ''}`,
        title: `${label} · 進站請求 ${fmtBytes(bytes)} · ${pkts.toLocaleString()} pkts (${pctTxt} 封包命中)`,
        style: {
          '--cb-rgb': heatRgb,
          '--cb-fill': fillA,
          '--cb-bdr-a': bdrA,
          '--cb-glow-blur': glowBlur,
          '--cb-glow-a': glowA
        }
      }, el('div', { class: 'classify-bar-head' }, labelEl, statEl), segEl);
      rec = { card, labelEl, statEl, segEl };
      rowsByTag.set(r.tag, rec);
    } else {
      setCls(rec.card, `classify-bar-card ${pkts > 0 ? 'active' : ''}`);
      setTitle(rec.card, `${label} · 進站請求 ${fmtBytes(bytes)} · ${pkts.toLocaleString()} pkts (${pctTxt} 封包命中)`);
      setVar(rec.card, '--cb-rgb', heatRgb);
      setVar(rec.card, '--cb-fill', fillA);
      setVar(rec.card, '--cb-bdr-a', bdrA);
      setVar(rec.card, '--cb-glow-blur', glowBlur);
      setVar(rec.card, '--cb-glow-a', glowA);
      setCls(rec.labelEl, `${pkts > 0 ? 'c-bright t-strong' : 'c-muted'} text-clip`);
      setCls(rec.statEl, `${pkts > 0 ? textCls : 'c-muted'} classify-stat`);
      setTxt(rec.statEl, statTxt);
      setCls(rec.segEl, `seg-meter${pkts > 0 ? ' active' : ''}`);
    }
    renderSegMeter(rec.segEl, fillPct / 100, 16, colorName);
    if (frag) frag.appendChild(rec.card);
  }

  if (needsRebuild) {
    grid._orderSig = orderSig;
    grid._rowsByTag = rowsByTag;
    grid.innerHTML = '';
    grid.appendChild(frag);
  }
}

let bpResizeObserver = null;
function ensureBlueprintResizeObserver() {
  if (bpResizeObserver || typeof ResizeObserver === 'undefined') return;
  const pipe = $('#bp-pipeline');
  if (!pipe) return;
  bpResizeObserver = new ResizeObserver(() => {
    markBpLayoutDirty();
    if (S.tab === 'blueprint') renderWaveguidesCanvas();
  });
  bpResizeObserver.observe(pipe);
  for (const id of ['#bp-card-pregate', '#bp-card-ingress', '#bp-card-vip', '#bp-card-tun', '#bp-card-dom', '#bp-card-qos', '#bp-card-uplink']) {
    const node = $(id);
    if (node) bpResizeObserver.observe(node);
  }
}

export function bindBlueprintEvents() {
  ensureBlueprintResizeObserver();
  $$('#site-mode-seg .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      write('configure', { set: { 'strands.aggregate': btn.dataset.mode } }, `聚匯模式已設為 ${btn.dataset.mode}`);
    });
  });

  $('#site-mem-btn')?.addEventListener('click', () => {
    const st = S.status;
    if (!st) return;
    if (st.site?.known) {
      write('forget', {}, '已清除此站點記憶');
    } else {
      const name = prompt('請輸入站點名稱 (如: IHG 酒店)', st.site?.name || 'site');
      if (name != null) {
        write('remember', { name: name.trim() || 'site', aggregate: true, portal: st.site?.portal || '' }, `已記住站點「${name.trim() || 'site'}」並開啟聚匯`);
      }
    }
  });

  const openSysModal = async () => {
    drawerOpen = true;
    $('#sys-modal-scrim')?.classList.add('open');
    renderBlueprintDrawer();
    try {
      const [diag, ev, doc, cfg] = await callBatch([
        { method: 'diagnostics' },
        { method: 'events', args: { limit: 80 } },
        { method: 'doctor' },
        S.session && !S.config ? { method: 'config' } : null
      ]);
      if (diag) S.diagnostics = diag;
      if (ev) S.events = ev;
      if (doc) S.doctor = doc;
      if (cfg) S.config = cfg;
    } catch (_) {}
    renderBlueprintDrawer();
  };

  $('#btn-copy-diag')?.addEventListener('click', () => {
    const text = buildDiagReportText();
    copyReportText(text);
  });

  $('#btn-toggle-sys')?.addEventListener('click', openSysModal);
  $('#btn-close-sys')?.addEventListener('click', closeSysModal);
  $('#sys-modal-scrim')?.addEventListener('click', (e) => {
    if (e.target.id === 'sys-modal-scrim') closeSysModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && drawerOpen) closeSysModal();
  });
}

export function renderBlueprint() {
  const st = S.status;
  if (!st) return;

  markBpLayoutDirty();
  updateFlowPhysics(st);
  if (!lastHeatPaintTs) {
    lastHeatPaintTs = performance.now();
    paintAllModuleHeats(true);
  }
  startBlueprintAnim();

  const w = st.weave || {};
  const tun = S.tunnel;
  const nH = Math.max(1, st.healthy_count || st.strand_count || 21);
  const totalRate = (st.rate || 0) + (st.rate_up || 0);
  const strands = st.strands || [];

  const mptcpBadge = $('#bp-mptcp-badge');
  if (mptcpBadge) {
    const mp = st.mptcp;
    if (mp?.enabled) {
      setCls(mptcpBadge, 'st-badge charged');
      setTxt(mptcpBadge, `MPTCP · ${mp.subflows} subflows · ${mp.endpoints?.length || 0} ep`);
    } else {
      setCls(mptcpBadge, 'st-badge draining');
      setTxt(mptcpBadge, 'MPTCP · standby');
    }
  }

  // Left Guard Rail (Unified Adaptive Security & Invariant Panel)
  const canaryMs = st.tunnel?.canary_ms || 0;
  const canaryFails = st.tunnel?.canary_fails ?? 0;
  const verdictEl = $('#adv-verdict');
  if (verdictEl) {
    setTxt(verdictEl, st.ok ? 'zero-leak' : (st.fail?.[0] || 'check failed'));
    setCls(verdictEl, `bp-meter-val ${st.ok ? 'c-violet' : 'c-crimson'}`);
  }

  const failClosedEl = $('#adv-failclosed');
  if (failClosedEl) {
    const fc = !st.tunnel?.fail_open;
    setTxt(failClosedEl, fc ? 'v6✕ · DoT:853✕' : 'fail-open (!)');
    setCls(failClosedEl, `v ${fc ? 'c-violet' : 'c-amber'}`);
  }

  const dnsEl = $('#adv-dns');
  if (dnsEl) {
    setTxt(dnsEl, st.dns?.smartdns
      ? `53→${st.dns.port || 6053} · ${st.settings?.['dns.ads'] ? 'ads' : 'raw'}`
      : 'offline');
    setCls(dnsEl, `v ${st.dns?.smartdns ? 'c-violet' : 'c-crimson'}`);
  }

  setTxt('#adv-canary', canaryMs > 0 ? `${canaryMs} ms (${canaryFails}f)` : (st.tunnel?.on ? 'active' : 'off'));
  const checks = S.doctor?.checks || [];
  const offCheck = checks.find(c => c.id === 'privacy_no_offload');
  const offEl = $('#adv-offload');
  if (offEl) {
    const offOk = offCheck ? !!offCheck.ok : true;
    setTxt(offEl, offOk ? 'per-pkt ok' : 'offload leak!');
    setCls(offEl, `v ${offOk ? 'c-violet' : 'c-crimson'}`);
  }

  const siteEl = $('#adv-site');
  if (siteEl) {
    const sName = st.site?.name || (st.site?.gateway ? 'unnamed gw' : 'direct');
    setTxt(siteEl, `${sName} · ${st.settings?.['strands.aggregate'] || st.site?.mode || 'auto'}`);
  }

  const ctCount = st.sys?.conntrack?.count ?? 0;
  const ctMax = Math.max(1, st.sys?.conntrack?.max ?? 32768);
  setTxt('#adv-ct', `${ctCount.toLocaleString()}/${(ctMax / 1024).toFixed(0)}k`);
  setTxt('#adv-strands', `${st.healthy_count ?? 0}/${st.strand_count ?? 21} (${st.role === 'primary' ? '主' : (st.role || '主')})`);

  // Subsystem Invariants Grid inside PRISM_GUARD (exact disjoint partition of doctor checks)
  const totChecks = checks.length;
  const okChecks = totChecks ? checks.filter(c => c.ok).length : 0;
  if ($('#adv-inv-score')) {
    setTxt('#adv-inv-score', totChecks > 0 ? `${okChecks}/${totChecks} ok` : '—/— ok');
    setCls('#adv-inv-score', `bp-live-rate ${(!totChecks || okChecks === totChecks) ? 'c-violet' : 'c-crimson'}`);
  }
  renderSegMeter($('#adv-invariants-meter'), totChecks > 0 ? okChecks / totChecks : 0, 14, (!totChecks || okChecks === totChecks) ? 'violet' : 'crimson');

  const invGrid = $('#adv-invariants-grid');
  if (invGrid) {
    const groups = [
      { label: 'fw4/guard',  test: c => c.id.startsWith('privacy_') || c.id === 'nft_table' || c.id === 'ip_forward' || c.id === 'ssh_public' || c.id === 'http_public' || c.id === 'secret_perms' || c.id === 'overlay_space' },
      { label: 'dns/6053',   test: c => c.id.includes('dns') || c.id.includes('dhcp') },
      { label: 'tproxy/cage',test: c => c.id.startsWith('tunnel_') },
      { label: 'weave/21ch', test: c => c.id === 'weave' || c.id === 'pattern' || c.id.startsWith('strands_') || c.id === 'domestic4_loaded' },
      { label: 'mptcp/htb',  test: c => c.id.startsWith('mptcp_') || c.id === 'uplink_carrier' || c.id === 'shaper' || c.id === 'host_steering_clean' },
      { label: 'wifi/ap',    test: c => c.id === 'hostapd' || c.id.startsWith('wifi_') || c.id.startsWith('ap:') || c.id.startsWith('ap_ssid:') || c.id === 'sta_with_copper' },
    ];
    const invSig = checks.length ? checks.map(c => `${c.id}:${c.ok ? 1 : 0}`).join(';') : '__empty__';
    if (invGrid._lastSig !== invSig) {
      invGrid._lastSig = invSig;
      const gFrag = document.createDocumentFragment();
      for (const grp of groups) {
        const matched = checks.length ? checks.filter(grp.test) : [];
        const passed = matched.filter(c => c.ok).length;
        const allOk = !checks.length || matched.length === 0 || passed === matched.length;
        const valTxt = checks.length ? (matched.length ? `${passed}/${matched.length}` : 'n/a') : '—';
        gFrag.appendChild(el('div', { class: `guard-inv-cell ${checks.length ? (allOk ? 'ok' : 'bad') : ''}` },
          el('span', { class: 'row-inline' },
            el('span', { class: `run-dot ${checks.length ? (allOk ? 'violet' : 'crimson') : 'off'}` }),
            el('span', { class: 'c-sec text-clip' }, grp.label)
          ),
          el('span', { class: `${checks.length ? (allOk ? 'c-bright' : 'c-crimson') : 'c-muted'} t-strong t-num shrink-0` }, valTxt)
        ));
      }
      invGrid.innerHTML = '';
      invGrid.appendChild(gFrag);
    }
  }

  const tpPort = st.tunnel?.tproxy_port || 61235;
  setTxt('#adv-relays', `:${tpPort}·${st.tunnel?.relays ?? 0}r·${st.mptcp?.endpoints?.length ?? 0}ep`);
  setTitle('#adv-relays', `TProxy :${tpPort} (每設備 :61236+) · Mixed :${st.tunnel?.mixed_port || 7890} · ${st.tunnel?.relays ?? 0} relays · ${st.mptcp?.endpoints?.length ?? 0} MPTCP ep`);
  const rem = st.settings?.['classify.remainder'] || 'tunnel';
  const q = st.settings?.['classify.quic'] === 'reject' ? 'quic✕' : 'quic✓';
  setTxt('#adv-classify-mode', `${rem} · ${q}`);
  setCls('#adv-guard-dot', `run-dot ${st.ok ? 'violet' : 'crimson'}`);
  const recTs = st.reconciled || st.ts;
  setTxt('#adv-reconcile', recTs ? `sync ${fmtClock(recTs)}` : 'live');
  const docEl = $('#adv-doctor');
  if (docEl) {
    setTxt(docEl, st.ok
      ? (totChecks > 0 ? `all ${totChecks} invariants ok` : 'all invariants ok')
      : `${st.fail?.length || 1} fail · ${st.warn?.length || 0} warn`);
    setCls(docEl, st.ok ? 'c-violet' : 'c-crimson');
  }

  const evList = S.events?.events || [];
  const evSummary = S.events?.summary || S.diagnostics?.events || null;
  renderEventSummaryBar(evList, evSummary);
  const activeTag = S.logTagFilter || 'all';
  const shownCount = activeTag === 'all'
    ? evList.length
    : evList.filter(ev => {
      const raw = ev.msg || '';
      const sp = raw.indexOf(' ');
      return (sp > 0 ? raw.slice(0, sp) : raw).toLowerCase() === activeTag;
    }).length;
  setTxt('#log-count', activeTag === 'all' ? `${evList.length} 條` : `${shownCount}/${evList.length}`);
  if (evSummary) {
    setTitle('#log-count', `近期 ${evList.length} 條 · 近1h ${evSummary.count_1h ?? 0} 條 · 近24h ${evSummary.count_24h ?? 0} 條 · 累計 ${evSummary.total ?? 0} 條`);
  }
  setTxt('#log-latest-ts', evList[0]?.ts ? fmtClock(evList[0].ts) : 'live');
  renderSessionLog($('#ov-session-log'), evList, 80, activeTag);

  // Tier 1A: Pre-Gate & SmartDNS
  setTxt('#bp-quic-pkts', `${fmtPkts(liveFlow.quicPkts)} pkts`);
  const quicMode = st.settings?.['classify.quic'] || 'reject';
  const dnsTagEl = $('#bp-dns-mode-tag');
  if (dnsTagEl) {
    setTxt(dnsTagEl, quicMode === 'reject' ? 'QUIC reject' : 'QUIC pass');
    setCls(dnsTagEl, `bp-head-sub ${quicMode === 'reject' ? 'c-sec' : 'c-amber'}`);
  }

  const sz = S.rules?.sizes || {};
  setTxt('#bp-dns-port', st.dns?.smartdns ? `53→:${st.dns.port || 6053} · ${st.settings?.['dns.ads'] ? 'ads' : 'raw'}` : 'offline');
  setTxt('#bp-dns-st', `${sz.domestic4 ?? 0}+${sz.domestic4_dns ?? 0}`);
  setTxt('#bp-dns-tun', `${sz.tunnel4 ?? 0}IP · ${sz.tunnel_domains ?? 0}域`);
  setTxt('#bp-dns-dyn', `${sz.relay4 ?? 0}r · ${sz.tunnel4_dns ?? 0}條`);
  setTxt('#bp-quic-bytes', fmtBytes(liveFlow.quicBytes));
  const curMode = st.settings?.['strands.aggregate'] || st.site?.mode || 'auto';
  const siteNameEl = $('#bp-site-name');
  if (siteNameEl) {
    const siteName = st.site?.name || 'direct';
    setTxt(siteNameEl, siteName);
    setTitle(siteNameEl, `${siteName} (${curMode})`);
  }
  const preEl = $('#bp-pregate-rules');
  if (preEl) {
    if (!preEl._init) {
      preEl._init = true;
      preEl.innerHTML = '';
      preEl._leftSpan = el('span', {}, 'IPv6 drop · DoT:853 reject');
      preEl._rightSpan = el('span', { class: 'c-spectrum' }, 'fail-closed');
      preEl.appendChild(preEl._leftSpan);
      preEl.appendChild(preEl._rightSpan);
    }
    const isOpen = !!st.tunnel?.fail_open;
    setCls(preEl._rightSpan, isOpen ? 'c-amber' : 'c-spectrum');
    setTxt(preEl._rightSpan, isOpen ? 'fail-open' : 'fail-closed');
  }

  const chargedRatio = (w.charged_count || 0) / nH;
  renderSegMeter($('#bp-harvest-meter'), chargedRatio, 10, 'spectrum');
  setTxt('#bp-harvest-mode', w.policy || 'harvest');
  setTxt('#bp-harvest-pct', `${Math.round(chargedRatio * 100)}%`);

  $$('#site-mode-seg .seg-btn').forEach(b => {
    const want = b.dataset.mode === curMode;
    if (b.classList.contains('on') !== want) b.classList.toggle('on', want);
  });

  const memBtn = $('#site-mem-btn');
  if (memBtn) {
    const wantDisabled = !st.site?.gateway;
    const wantTxt = wantDisabled ? '無網關' : (st.site?.known ? `忘記: ${st.site.name}` : '記住座標');
    if (memBtn.disabled !== wantDisabled) memBtn.disabled = wantDisabled;
    setTxt(memBtn, wantTxt);
  }

  // Tier 1B: Nftables Classify Engine
  const remMode = st.settings?.['classify.remainder'] === 'direct' ? '直連' : '歸籠';
  setTxt('#bp-classify-sub', `mangle · @dev_policy · 餘量${remMode} (上行)`);
  setTxt('#bp-ingress-rate', fmtRate(liveFlow.classifyBps).full);
  setTitle('#bp-ingress-rate', `LAN 出站請求分類速率 · 21線雙向總速 ${fmtRate(totalRate).full}`);
  setTxt('#bp-ingress-pkts', `${fmtPkts(liveFlow.totPkts)} pkts`);
  renderClassifyStrip();
  setTxt('#bp-classify-foot', `prerouting · ${(S.rules?.rules || []).length} rules`);
  setTxt('#bp-classify-bytes', fmtBytes(liveFlow.totBytes));

  // Tier 2 · Branch 0: @vip_lane
  const vipS = strands.find(s => s.vip);
  const vipRateTxt = vipS ? fmtRate(liveFlow.vipBps).full : '0 bps';
  const vShareReal = liveFlow.vipShare;
  const vShareRatio = (vipS && liveFlow.vipBps > 32) ? Math.max(0.08, vShareReal) : vShareReal;
  const vSharePct = liveFlow.vipPct;
  const vipTokPct = vipS ? Math.round(vipS.tokens_pct ?? 100) : 0;
  setTxt('#bp-vip-rate', vipRateTxt);
  setTxt('#bp-vip-share', vipS ? `${vipTokPct}%` : '—');
  renderSegMeter($('#bp-vip-meter'), vShareRatio, 10, 'red');
  setTxt('#bp-vip-pct-num', `${vSharePct}%`);
  if ($('#bp-vip-iface')) setTxt('#bp-vip-iface', vipS ? `${vipS.dev} (#${vipS.id})` : 'auto');
  if ($('#bp-vip-rtt')) setTxt('#bp-vip-rtt', vipS ? `${vipS.ttfb_ms ?? '—'} ms · ${vipS.loss_pct ?? 0}%` : '— ms · 0%');
  if ($('#bp-vip-down')) {
    setTxt('#bp-vip-down', fmtBytes(liveFlow.vipDownBytes));
    setTitle('#bp-vip-down', vipS ? `VIP實流 ↓${fmtBytes(liveFlow.vipDownBytes)} · ${vipS.dev}總下行 ↓${fmtBytes(vipS.down_bytes || 0)}` : '');
  }
  if ($('#bp-vip-up')) {
    setTxt('#bp-vip-up', fmtBytes(liveFlow.vipUpBytes));
    setTitle('#bp-vip-up', vipS ? `VIP實流 ↑${fmtBytes(liveFlow.vipUpBytes)} · ${vipS.dev}總上行 ↑${fmtBytes(vipS.up_bytes || 0)}` : '');
  }
  if ($('#bp-vip-ports')) {
    const gameCnt = (S.devices?.devices || []).filter(d => d.policy === 'game').length;
    const ruleTxt = gameCnt > 0 ? `${gameCnt}台光道·≤400B` : '≤400B · DSCP/:22';
    setTxt('#bp-vip-ports', ruleTxt);
    setTitle('#bp-vip-ports', '@dev_game 設備 · UDP ≤400B (12/m 限速防洪) · DSCP EF/CS4-7 · TCP :22');
  }
  if ($('#bp-vip-quota')) {
    setTxt('#bp-vip-quota', vipS ? `${fmtRateCompact(vipS.peak || 0)}峰·${vipS.slots ?? 0}槽` : '大包≥8MB 降階');
  }
  if ($('#bp-vip-dot')) {
    setCls('#bp-vip-dot', `run-dot ${vipS && vipS.healthy ? (liveFlow.vipBps > 32 ? 'red' : 'off') : 'off'}`);
  }
  setTxt('#bp-vip-st', vipS && vipS.healthy
    ? (liveFlow.vipBps > 32 ? 'vip active' : 'vip pinned (idle)')
    : 'standby');
  setTxt('#bp-vip-desc', vipS
    ? `token ${vipTokPct}% · ${vipS.slots ?? 0} slots`
    : 'auto selecting lowest RTT strand...');

  // Tier 2 · Branch 1: TW-HOME Mihomo + MPTCP + Zashboard
  const mihomoOk = !!st.tunnel?.running;
  const tunShareReal = mihomoOk ? liveFlow.tunShare : 0;
  const tunShareBar = (mihomoOk && (liveFlow.tunBps > 32 || liveFlow.tunBytes > 0)) ? Math.max(0.08, tunShareReal) : 0;
  const tunSharePct = mihomoOk ? liveFlow.tunPct : 0;
  setTxt('#bp-tun-rate', mihomoOk ? fmtRate(liveFlow.tunBps).full : '0 bps');
  setTitle('#bp-tun-rate', `Mihomo 雙向 ↓ ${fmtRate(liveFlow.tunDownBps).full} · ↑ ${fmtRate(liveFlow.tunUpBps).full}`);
  renderSegMeter($('#bp-tun-meter'), tunShareBar, 10, mihomoOk ? 'mint' : 'amber');
  setTxt('#bp-tun-pct-num', `${tunSharePct}%`);
  const relaysAll = Array.isArray(tun?.relays) ? tun.relays.filter(r => r && r.name) : [];
  const twChoicesRaw = Array.isArray(tun?.tw_home_choices) && tun.tw_home_choices.length ? tun.tw_home_choices : null;
  const twChoiceSet = twChoicesRaw ? new Set(twChoicesRaw) : null;
  const relayByName = new Map(relaysAll.map(r => [r.name, r]));
  const twRelays = twChoicesRaw
    ? twChoicesRaw.filter(Boolean).map(name => relayByName.get(name) || { name, delay: 0, type: '' })
    : relaysAll;
  const twSelect = $('#bp-tun-select');
  const twDesc = $('#bp-tun-desc');
  const switchTwHome = (relayName) => {
    if (!relayName || (twChoiceSet && !twChoiceSet.has(relayName))) return;
    const curTw = S.tunnel?.tw_home || '';
    if (relayName === curTw) return;
    const apply = () => {
      if (S.tunnel) S.tunnel.tw_home = relayName;
      renderBlueprint();
      write('select', { name: relayName, group: 'TW-HOME' }, `TW-HOME 主中繼已切換至 ${relayName}`);
    };
    if (!S.session) {
      if (twSelect && curTw) twSelect.value = curTw;
      openLoginModal(apply);
      return;
    }
    apply();
  };
  if (twSelect && twRelays.length > 0) {
    if (!twSelect._bound) {
      twSelect._bound = true;
      twSelect.addEventListener('change', () => switchTwHome(twSelect.value));
    }
    if (twDesc) twDesc.style.display = 'none';
    twSelect.style.display = '';
    const curTw = (tun?.tw_home && (!twChoiceSet || twChoiceSet.has(tun.tw_home)))
      ? tun.tw_home
      : (twRelays[0]?.name || '');
    const optSig = twRelays.map(r => `${r.name}:${r.delay || 0}`).join('|');
    if (twSelect.dataset.sig !== optSig && document.activeElement !== twSelect) {
      twSelect.dataset.sig = optSig;
      twSelect.innerHTML = '';
      for (const r of twRelays) {
        const lbl = (r.delay || 0) > 0 ? `${r.name} (${r.delay}ms)` : r.name;
        twSelect.appendChild(el('option', { value: r.name, selected: r.name === curTw }, lbl));
      }
    }
    if (document.activeElement !== twSelect && curTw && twSelect.value !== curTw) {
      twSelect.value = curTw;
    }
  } else {
    if (twSelect) twSelect.style.display = 'none';
    if (twDesc) {
      twDesc.style.display = '';
      setTxt(twDesc, tun?.tw_home || tun?.selected || 'TW-HOME');
    }
  }
  setTxt('#bp-tun-bytes', fmtBytes(liveFlow.tunBytes));
  setTitle('#bp-tun-bytes', `Mihomo 累計 ↓ ${fmtBytes(liveFlow.tunDownBytes)} · ↑ ${fmtBytes(liveFlow.tunUpBytes)} · 活躍 ${liveFlow.tunConns} 條`);
  setTxt('#bp-tun-pkts', `${fmtPkts(liveFlow.tunPkts)} pkts`);
  const eps = st.mptcp?.endpoints || [];
  setTxt('#bp-tun-mptcp', st.mptcp?.enabled ? `${st.mptcp.subflows} sub · ${eps.length} ep` : 'single-path');
  const epEl = $('#bp-tun-eps');
  if (epEl) {
    const epFull = eps.length ? eps.map(e => e.dev).join(',') : '0 ep';
    setTxt(epEl, eps.length > 4
      ? `${eps.slice(0, 4).map(e => e.dev).join(',')}+${eps.length - 4}`
      : epFull);
    setTitle(epEl, epFull);
  }
  setTxt('#bp-tun-relays', `${st.tunnel?.relays ?? 0} nodes`);
  const devGroups = Array.isArray(tun?.groups) ? tun.groups : [];
  let routeSummary = '—';
  if (devGroups.length) {
    const counts = new Map();
    for (const g of devGroups) {
      const sel = g.now || 'TW-HOME';
      counts.set(sel, (counts.get(sel) || 0) + 1);
    }
    routeSummary = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([k, n]) => `${n}台→${k}`)
      .join(' · ');
    if (counts.size > 2) routeSummary += ` (+${counts.size - 2})`;
  } else if (tun?.tw_home) {
    routeSummary = `TW-HOME→${tun.tw_home}`;
  }
  setTxt('#bp-tun-auto', routeSummary);
  setTitle('#bp-tun-auto', devGroups.map(g => `${g.group_name}: ${g.now}`).join('\n') || routeSummary);
  setTxt('#bp-tun-canary', canaryMs > 0 ? `${canaryMs} ms · ${canaryFails}f` : '— ms');
  setTxt('#bp-tun-meta', st.tunnel?.fail_open ? 'fail-open' : 'fail-closed');
  const relayListEl = $('#bp-tun-relay-list');
  if (relayListEl) {
    const relays = Array.isArray(tun?.relays) ? tun.relays : [];
    const activeSet = new Set();
    if (tun?.tw_home) activeSet.add(tun.tw_home);
    if (tun?.selected) activeSet.add(tun.selected);
    for (const g of devGroups) {
      const resolved = (g.now === 'TW-HOME' && tun?.tw_home) ? tun.tw_home : g.now;
      if (resolved) activeSet.add(resolved);
    }
    const activeName = tun?.selected || tun?.tw_home || '';
    const valid = relays.filter(r => r && r.name && (r.delay || 0) > 0).sort((a, b) => a.delay - b.delay);
    const picked = [];
    const primaryItem = relays.find(r => r && r.name === activeName);
    if (primaryItem) picked.push(primaryItem);
    for (const r of relays) {
      if (picked.length >= 3) break;
      if (r && r.name && activeSet.has(r.name) && !picked.some(x => x.name === r.name)) picked.push(r);
    }
    for (const r of valid) {
      if (picked.length >= 3) break;
      if (!picked.some(x => x.name === r.name)) picked.push(r);
    }
    if (!picked.length) {
      for (const r of relays.slice(0, 3)) if (r && r.name) picked.push(r);
    }
    const activeSig = Array.from(activeSet).sort().join(',');
    const twSig = twChoicesRaw ? twChoicesRaw.join(',') : '*';
    const relaySig = picked.length
      ? `${activeSig}|${tun?.tw_home || ''}|${twSig}|` + picked.map(r => `${r.name}:${r.delay || 0}:${r.type || ''}`).join(';')
      : `empty:${mihomoOk ? 1 : 0}`;
    if (relayListEl.dataset.sig !== relaySig) {
      relayListEl.dataset.sig = relaySig;
      const rFrag = document.createDocumentFragment();
      if (picked.length) {
        const curTw = tun?.tw_home || '';
        for (const r of picked) {
          const isTw = r.name === curTw;
          const canPickTw = !twChoiceSet || twChoiceSet.has(r.name);
          const isAct = activeSet.has(r.name);
          const d = r.delay || 0;
          const latCls = d > 0 ? (d <= 220 ? 'c-mint' : (d <= 500 ? 'c-amber' : 'c-crimson')) : 'c-muted';
          const rowProps = canPickTw ? {
            class: `relay-mini-row clickable${isTw ? ' active' : ''}`,
            role: 'button',
            tabindex: '0',
            title: isTw ? `TW-HOME 當前主出口：${r.name}` : `點擊將 TW-HOME 主出口切換為 ${r.name}`,
            onClick: () => switchTwHome(r.name),
            onKeydown: (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                switchTwHome(r.name);
              }
            }
          } : {
            class: 'relay-mini-row',
            title: `${r.name}（終端分流節點）`
          };
          rFrag.appendChild(el('div', rowProps,
            el('span', { class: `${isAct ? 'c-mint' : 'c-sec'} text-clip` },
              isTw ? `★ ${r.name}` : (isAct ? `▸ ${r.name}` : r.name)
            ),
            el('span', { class: `${latCls} shrink-0 t-strong t-num` },
              d > 0 ? `${d}ms` : (r.type || '—')
            )
          ));
        }
      } else {
        rFrag.appendChild(el('div', { class: 'relay-mini-row' },
          el('span', { class: 'c-muted' }, mihomoOk ? '等待節點延遲探測...' : 'Mihomo 隧道未啟動'),
          el('span', { class: 'c-dim' }, '—')
        ));
        for (let pad = 0; pad < 2; pad++) {
          rFrag.appendChild(el('div', { class: 'relay-mini-row' },
            el('span', { class: 'c-dim' }, '—'),
            el('span', { class: 'c-dim' }, '—')
          ));
        }
      }
      relayListEl.innerHTML = '';
      relayListEl.appendChild(rFrag);
    }
  }
  setCls('#bp-tun-dot', `run-dot ${mihomoOk ? 'mint' : 'amber'}`);
  const tunSt = $('#bp-tun-st');
  if (tunSt) {
    setTxt(tunSt, mihomoOk ? (canaryMs > 0 ? `canary ${canaryMs} ms ok` : 'cage encrypted') : 'offline / direct');
    setCls(tunSt, mihomoOk ? 'c-mint' : 'c-amber');
  }
  const zBtn = $('#zashboard-link');
  if (zBtn) {
    const nextHref = tun?.dashboard || `http://${st.lan_ip || location.hostname || '192.168.16.1'}:9090/ui/`;
    if (zBtn.getAttribute('href') !== nextHref) zBtn.href = nextHref;
  }

  // Tier 2 · Branch 2: Domestic Direct + Burst-Harvest
  const nTotal = Math.max(1, st.strand_count || 21);
  const faultCnt = strands.length ? strands.filter(s => !s.healthy).length : Math.max(0, nTotal - (st.healthy_count ?? 0));
  const directShare = liveFlow.domShare;
  const domShareBar = liveFlow.domBps > 32 ? Math.max(0.08, directShare) : directShare;
  const directPct = liveFlow.domPct;
  const weaveRate = liveFlow.domBps;
  setTxt('#bp-dom-rate', fmtRate(weaveRate).full);
  setTitle('#bp-dom-rate', `直連雙向 ↓ ${fmtRate(liveFlow.domDownBps).full} · ↑ ${fmtRate(liveFlow.domUpBps).full}`);
  renderSegMeter($('#bp-dom-meter'), domShareBar, 10, 'blue');
  setTxt('#bp-dom-pct', `${w.charged_count ?? 0}/${nH} 滿桶`);
  setTxt('#bp-dom-share-num', `${directPct}%`);
  renderStrandSpectrumBar($('#bp-mini-spectrum'), strands, { tooltip: true, fmtRate: fmtRateCompact });
  setTxt('#bp-dom-slots', `${w.slots ?? 126} (${w.affinity || 'flow'})`);
  const domByteCompact = fmtBytes(liveFlow.domBytes).replace(/\s+/g, '');
  setTxt('#bp-dom-direct', `${domByteCompact}·${fmtPkts(liveFlow.domPkts, true)}`);
  setTitle('#bp-dom-direct', `直連雙向累計 ↓ ${fmtBytes(liveFlow.domDownBytes)} · ↑ ${fmtBytes(liveFlow.domUpBytes)}`);
  setTxt('#bp-dom-probe', `${w.interval ?? 1}s / ${st.settings?.['strands.probe_interval'] ?? 45}s`);
  setTxt('#bp-dom-buckets', `${w.charged_count ?? 0}滿/${w.depleted_count ?? 0}耗/${w.cooling_count ?? 0}冷`);
  setTxt('#bp-dom-vip', w.vip_dev ? `${w.vip_dev} (#${w.vip_id ?? '—'})` : 'auto');
  const healthyStrands = strands.filter(s => s.healthy && (s.ttfb_ms || 0) > 0);
  const meanRtt = healthyStrands.length
    ? Math.round(healthyStrands.reduce((a, s) => a + s.ttfb_ms, 0) / healthyStrands.length)
    : null;
  const peakStrandBps = strands.length ? Math.max(...strands.map(s => s.peak || (s.now ?? s.rate ?? 0))) : 0;
  setTxt('#bp-dom-rtt', `${meanRtt != null ? `${meanRtt}ms` : '—ms'}·${fmtRateCompact(peakStrandBps)}`);
  const bestS = healthyStrands.length
    ? healthyStrands.reduce((best, s) => (s.ttfb_ms < best.ttfb_ms ? s : best), healthyStrands[0])
    : null;
  setTxt('#bp-dom-best', bestS
    ? `${bestS.dev} ${bestS.ttfb_ms}ms · ${faultCnt}故障`
    : `${faultCnt}/${nTotal}故障`);
  const avgTok = strands.length
    ? Math.round(strands.reduce((a, s) => a + (s.tokens_pct ?? 100), 0) / strands.length)
    : 100;
  setTxt('#bp-dom-toks', `${avgTok}%`);
  const coolCnt = (w.cooling_count || 0) + (w.depleted_count || 0);
  setTxt('#bp-dom-st', coolCnt > 0 ? `${w.charged_count ?? 0}/${nH} 滿·${coolCnt}冷` : `${w.charged_count ?? 0}/${nH} 滿桶`);
  setTxt('#bp-dom-desc', `直連 ${domByteCompact} · 均${meanRtt != null ? `${meanRtt}ms` : '—'}`);

  // Tier 3: Stage 3 Full-Height HTB QoS + 21-Uplink Egress Unified Segmented Meters
  setTxt('#bp-qos-meta', `MSS ${st.settings?.['main.mss'] ?? 1440}`);
  const qos = st.telemetry?.qos || {};
  const qBands = qos.bands || {};
  const q10 = qBands['1:10'] || {}, q20 = qBands['1:20'] || {}, q30 = qBands['1:30'] || {};
  const qosSumBps = (q10.bps || 0) + (q20.bps || 0) + (q30.bps || 0);
  const qosTotBps = Math.max(1, qosSumBps);
  const shareRatio = (bps) => (bps > 0 ? Math.max(1 / 14, bps / qosTotBps) : 0);

  setTxt('#bp-qos-rate', fmtRate(qosSumBps).full);

  let totalQosDrops = 0;
  for (const [chipSel, rateSel, barSel, key, rgb, color] of [
    ['#bp-qos-10', '#bp-qos-10-rate', '#bp-qos-10-bar', '1:10', '242, 90, 90',   'red'],
    ['#bp-qos-20', '#bp-qos-20-rate', '#bp-qos-20-bar', '1:20', '87, 209, 146',  'mint'],
    ['#bp-qos-30', '#bp-qos-30-rate', '#bp-qos-30-bar', '1:30', '100, 174, 245', 'blue']
  ]) {
    const b = qBands[key] || {};
    const bps = b.bps || 0;
    totalQosDrops += b.drops || 0;
    setTxt(rateSel, fmtRate(bps).full);
    setTitle(chipSel, qos.mode === 'htb'
      ? `${key} · ↓${fmtRate(b.down_bps || 0).full} · ↑${fmtRate(b.up_bps || 0).full} · 累計 ${fmtBytes(b.bytes || 0)} · overlimit ${b.overlimits || 0} · drop ${b.drops || 0}`
      : `${key} · fq_codel 旁路計數 · 累計 ${fmtBytes(b.bytes || 0)}`);
    setSegMeter(barSel, shareRatio(bps), 14, color, bps > 400);
    paintQosBandHeat(chipSel, rgb, bps, qosTotBps);
  }

  const ewmaDown = st.rate_ewma ?? st.rate ?? 0;
  const ewmaUp = st.rate_up_ewma ?? st.rate_up ?? 0;
  const ewmaMbps = ((ewmaDown + ewmaUp) * 8) / 1e6;
  setTxt('#bp-qos-tx-up', fmtRateCompact(ewmaUp));
  setTxt('#bp-qos-tx-down', fmtRateCompact(ewmaDown));
  const ewmaRatio = ewmaMbps > 0 ? Math.min(1, Math.max(1 / 18, Math.log10(1 + ewmaMbps * 3.5) * 0.44)) : 0;
  setSegMeter('#bp-qos-tx-bar', ewmaRatio, 18, 'spectrum', ewmaMbps > 0.02);
  setTxt('#bp-qos-mss-kv', `SYN MSS ${st.settings?.['main.mss'] ?? 1440}`);
  const qosStTxt = qos.mode === 'htb'
    ? `HTB ${qos.down_cap_mbps || 0}↓/${qos.up_cap_mbps || 0}M↑${totalQosDrops > 0 ? ` · ${totalQosDrops}丟` : ''}`
    : 'fq_codel (>100M 旁路)';
  setTxt('#bp-qos-st', qosStTxt);
  setTxt('#bp-qos-foot', `MSS ${st.settings?.['main.mss'] ?? 1440} · 64MB 相變界`);

  setTxt('#bp-up-rate', fmtRate(totalRate).full);
  const upSec = st.sys?.uptime || 0;
  const upDays = Math.floor(upSec / 86400);
  const upHours = Math.floor((upSec % 86400) / 3600);
  setTxt('#bp-up-uptime', upSec > 0 ? `up ${upDays}d ${upHours}h` : 'up —');

  setTxt('#bp-up-pool-charged', `${w.charged_count ?? 0}/${nTotal}`);
  setTxt('#bp-up-pool-up', `${st.healthy_count ?? 0}`);
  setSegMeter('#bp-up-pool-bar', (w.charged_count ?? 0) / nTotal, 16, 'spectrum', (w.charged_count ?? 0) > 0 && totalRate > 2000);

  setTxt('#bp-up-ct-txt', `${ctCount.toLocaleString()} / ${ctMax.toLocaleString()}`);
  const ctRatio = ctCount > 0 ? Math.max(1 / 16, ctCount / ctMax) : 0;
  setSegMeter('#bp-up-ct-bar', ctRatio, 16, ctRatio > 0.8 ? 'amber' : 'spectrum', ctCount > 0);

  const memMb = Math.round((st.sys?.mem_available_kb || 0) / 1024);
  const memTotalMb = Math.round((st.sys?.mem_total_kb || 262144) / 1024);
  const load1 = st.sys?.load1 ?? 0;
  const cpuPct = st.sys?.cpu_pct;
  const softirqPct = st.sys?.softirq_pct;
  const tempC = st.sys?.temp_c;
  setTxt('#bp-up-mem-mb', `${memMb}M`);
  setTxt('#bp-up-mem-load', tempC != null
    ? `${cpuPct != null ? `${Math.round(cpuPct)}% · ` : ''}${Math.round(tempC)}°C`
    : (cpuPct != null ? `${Math.round(cpuPct)}% · ${load1}` : `load ${load1}`));
  setTitle('#bp-up-mem-txt',
    `可用內存 ${memMb}/${memTotalMb} MB · CPU ${cpuPct ?? '—'}% (softirq ${softirqPct ?? '—'}%) · 溫度 ${tempC != null ? tempC + '°C' : '—'} · 負載 ${load1}/${st.sys?.load5 ?? '—'}/${st.sys?.load15 ?? '—'}` +
    (st.sys?.wan ? ` · ${st.sys.wan.dev} ${st.sys.wan.speed}M (${st.sys.wan.rx_errors + st.sys.wan.tx_errors} err, ${st.sys.wan.carrier_changes} flap)` : ''));
  const memHot = (tempC != null && tempC >= 75) || load1 > 2.0 || memMb < 48;
  setSegMeter('#bp-up-mem-bar', Math.max(1 / 16, Math.min(1, memMb / Math.max(128, memTotalMb))), 16, memHot ? 'amber' : 'spectrum', load1 > 0.5 || (cpuPct ?? 0) > 25);

  setTxt('#bp-up-down', fmtBytes(st.down_bytes || 0));
  setTxt('#bp-up-up', fmtBytes(st.up_bytes || 0));
  const upHealthEl = $('#bp-up-health');
  if (upHealthEl) {
    setTxt(upHealthEl, `${st.healthy_count ?? 0}/${nTotal} · ${faultCnt}故障`);
    setCls(upHealthEl, faultCnt > 0 ? 'v c-crimson' : 'v');
  }
  setTxt('#bp-up-mptcp', st.mptcp?.enabled
    ? `${st.mptcp.subflows}sub · ${eps.length}ep`
    : 'single-path');
  const vEl = $('#bp-verify-summary');
  if (vEl) {
    const vText = st.ok
      ? (totChecks > 0 ? `${okChecks}/${totChecks} ok` : 'kernel ok')
      : `異常:${(st.fail || []).join(',')}`;
    setTxt(vEl, vText);
    setTitle(vEl, st.ok ? `${totChecks || nTotal} kernel invariants ok · ${nTotal}/${nTotal} strands` : vText);
    setCls(vEl, st.ok ? 'v c-bright' : 'v c-crimson');
  }
  setTxt('#bp-up-ver', `PRISM ${st.version || UI_VERSION}`);
  setTxt('#bp-up-sync', recTs ? fmtClock(recTs) : 'live');

  ensureBlueprintResizeObserver();
  renderWaveguidesCanvas();
  if (drawerOpen) renderBlueprintDrawer();
}

function renderEventSummaryBar(evList, summary) {
  const bar = $('#log-summary-bar');
  if (!bar) return;
  const active = S.logTagFilter || 'all';
  const tags = Array.isArray(summary?.by_tag) ? summary.by_tag : [];
  const activeTags = tags.filter(t => (t.c24h || 0) > 0).slice(0, 7);
  const picked = activeTags.length ? activeTags : tags.slice(0, 6);
  const sig = `${active}|${summary?.count_24h ?? evList.length}|` + picked.map(t => `${t.tag}:${t.c24h}:${t.c1h}:${t.total}`).join(',');
  if (bar.dataset.sig === sig) return;
  bar.dataset.sig = sig;

  const setFilter = (tag) => {
    S.logTagFilter = (tag !== 'all' && S.logTagFilter === tag) ? 'all' : tag;
    renderEventSummaryBar(S.events?.events || [], S.events?.summary || S.diagnostics?.events || null);
    renderSessionLog($('#ov-session-log'), S.events?.events || [], 80, S.logTagFilter);
    const list = S.events?.events || [];
    const shown = S.logTagFilter === 'all'
      ? list.length
      : list.filter(ev => {
        const raw = ev.msg || '';
        const sp = raw.indexOf(' ');
        return (sp > 0 ? raw.slice(0, sp) : raw).toLowerCase() === S.logTagFilter;
      }).length;
    setTxt('#log-count', S.logTagFilter === 'all' ? `${list.length} 條` : `${shown}/${list.length}`);
  };

  const frag = document.createDocumentFragment();
  const total24 = summary?.count_24h ?? evList.length;
  frag.appendChild(el('button', {
    type: 'button',
    class: `log-chip${active === 'all' ? ' on' : ''}`,
    title: summary
      ? `全部事件 · 1h: ${summary.count_1h ?? 0} · 24h: ${summary.count_24h ?? 0} · 累計: ${summary.total ?? 0}`
      : `全部事件 (${evList.length})`,
    onClick: () => setFilter('all')
  },
    el('span', {}, '全部'),
    el('span', { class: 'log-chip-n' }, String(total24))
  ));

  for (const r of picked) {
    const colCls = eventTagColor(r.tag, r.last_msg);
    const nShow = r.c24h > 0 ? r.c24h : r.total;
    frag.appendChild(el('button', {
      type: 'button',
      class: `log-chip${active === r.tag ? ' on' : ''}`,
      title: `${r.tag} · 1h: ${r.c1h ?? 0} · 24h: ${r.c24h ?? 0} · 累計: ${r.total ?? 0} · 最近 ${fmtClock(r.last_ts)}\n${r.last_msg || ''}`,
      onClick: () => setFilter(r.tag)
    },
      el('span', { class: colCls }, r.tag),
      el('span', { class: 'log-chip-n' }, String(nShow))
    ));
  }
  bar.innerHTML = '';
  bar.appendChild(frag);
}

function buildDiagReportText() {
  const st = S.status || {};
  const diag = S.diagnostics || {};
  const h = diag.host || st.sys || {};
  const dm = diag.daemon || st.daemon || {};
  const doc = S.doctor || {};
  const ev = diag.events || S.events?.summary || {};
  const w1 = diag.window_1h || {};
  const w24 = diag.window_24h || {};
  const qd = diag.qos_drops || {};
  const ct = h.conntrack || {};
  const memA = Math.round((h.mem_available_kb || 0) / 1024);
  const memT = Math.round((h.mem_total_kb || 0) / 1024);
  const lines = [
    `PRISM v${st.version || UI_VERSION} · Router & Network Diagnostic Report`,
    `Time: ${new Date().toLocaleString()} | Link: ${S.heartbeat.state} (fails=${S.heartbeat.failCount})`,
    `Site: ${st.site?.name || 'unknown'} (aggregate=${st.site?.aggregate ? 'on' : 'off'}) | Strands: ${st.healthy_count ?? 0}/${st.strand_count ?? 0} | VIP: ${st.weave?.vip_dev || '—'}`,
    `Host: up ${fmtDuration(h.uptime)} | CPU ${h.cpu_pct ?? '—'}% (softirq ${h.softirq_pct ?? '—'}%) | Temp ${h.temp_c != null ? h.temp_c + '°C' : '—'} | Load ${h.load1 ?? 0}/${h.load5 ?? 0}/${h.load15 ?? 0}`,
    `Mem/CT: RAM ${memA}/${memT} MB free | Conntrack ${ct.count ?? 0}/${ct.max ?? 0}` +
      (h.wan ? ` | WAN ${h.wan.dev} ${h.wan.carrier ? 'up' : 'down'} ${h.wan.speed}M err=${h.wan.rx_errors}/${h.wan.tx_errors} drop=${h.wan.rx_dropped}/${h.wan.tx_dropped} flaps=${h.wan.carrier_changes}` : ''),
    `Daemon: up ${fmtDuration(dm.uptime)} | reconcile ${dm.reconcile_ms ?? 0}ms (max ${dm.reconcile_max_ms ?? 0}ms, fails ${dm.reconcile_fails ?? 0}/${dm.reconcile_total_fails ?? 0}) | mihomo=${dm.mihomo_reachable ? 'ok' : 'down'} | 1m_buf=${dm.samples_1m ?? 0}`,
    `QoS Drops: 1:10=${qd['1:10'] ?? 0} 1:20=${qd['1:20'] ?? 0} 1:30=${qd['1:30'] ?? 0} total=${qd.total ?? 0}`,
  ];
  for (const [label, w] of [['1H ', w1], ['24H', w24]]) {
    if (!w || !w.samples) continue;
    lines.push(`Window ${label} (${w.samples}m): peak ↓${fmtRate(w.down_peak || 0).full}/↑${fmtRate(w.up_peak || 0).full} | RTT ${w.rtt_avg_ms ?? 0}/${w.rtt_max_ms ?? 0}ms | Canary ${w.canary_avg_ms ?? 0}/${w.canary_max_ms ?? 0}ms | CPU ${w.cpu_avg ?? 0}/${w.cpu_max ?? 0}% | Temp max ${w.temp_max ?? '—'}°C | Mem min ${w.mem_min_mb ?? 0}MB | Healthy min ${w.healthy_min ?? 0} | Drops ${w.qos_drops ?? 0}`);
  }
  lines.push(`Doctor: ${doc.ok ? 'OK' : 'FAIL'} (${(doc.checks || []).length} checks, fail=${(doc.fail || []).length}, warn=${(doc.warn || []).length})${doc.fail?.length ? ' -> ' + doc.fail.join(', ') : ''}`);
  lines.push(`Events: total=${ev.total ?? 0} 1h=${ev.count_1h ?? 0} 24h=${ev.count_24h ?? 0}`);
  for (const r of (ev.by_tag || []).slice(0, 12)) {
    lines.push(`  - ${r.tag}: 1h=${r.c1h} 24h=${r.c24h} total=${r.total} last=${fmtClock(r.last_ts)} | ${r.last_msg}`);
  }
  return lines.join('\n');
}

function copyReportText(text) {
  const done = (ok) => toast(ok ? '已複製診斷報告至剪貼簿' : '複製失敗，請手動選取', !ok);
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(() => done(true)).catch(() => fallbackCopy(text, done));
  } else {
    fallbackCopy(text, done);
  }
}

function fallbackCopy(text, done) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    done(ok);
  } catch (_) {
    done(false);
  }
}

function renderDiagnosticsPanel() {
  const panel = $('#diag-panel');
  if (!panel) return;
  const st = S.status || {};
  const diag = S.diagnostics || {};
  const h = diag.host || st.sys || {};
  const dm = diag.daemon || st.daemon || {};
  const qd = diag.qos_drops || {};
  const w1 = diag.window_1h || {};
  const w24 = diag.window_24h || {};
  const ev = diag.events || S.events?.summary || {};
  const byTag = Array.isArray(ev.by_tag) ? ev.by_tag : [];

  const sig = JSON.stringify([
    h.cpu_pct, h.softirq_pct, h.temp_c, h.load1, h.mem_available_kb,
    h.conntrack?.count, h.wan?.speed, h.wan?.rx_errors, h.wan?.carrier_changes,
    dm.uptime ? Math.floor(dm.uptime / 10) : 0, dm.reconcile_ms, dm.reconcile_fails, dm.samples_1m,
    qd.total, w1.samples, w24.samples, w24.down_peak, w24.temp_max,
    ev.total, ev.count_1h, ev.count_24h, byTag.slice(0, 8).map(r => `${r.tag}:${r.c1h}:${r.c24h}:${r.last_ts}`)
  ]);
  if (panel.dataset.sig === sig) return;
  panel.dataset.sig = sig;

  const ct = h.conntrack || {};
  const ctPct = ct.max > 0 ? ((ct.count || 0) * 100 / ct.max).toFixed(1) : '0.0';
  const memA = Math.round((h.mem_available_kb || 0) / 1024);
  const memT = Math.round((h.mem_total_kb || 0) / 1024);
  const wan = h.wan;

  const kpi = (k, v, cls = 'c-bright', tip = '') => el('div', { class: 'diag-kpi', title: tip || undefined },
    el('span', { class: 'diag-k' }, k),
    el('span', { class: `diag-v t-num ${cls}` }, v)
  );

  const kpiGrid = el('div', { class: 'diag-kpi-grid' },
    kpi('CPU / SoftIRQ', `${h.cpu_pct != null ? h.cpu_pct + '%' : '—'} · ${h.softirq_pct != null ? h.softirq_pct + '%' : '—'}`,
      (h.cpu_pct ?? 0) >= 80 ? 'c-amber' : 'c-bright', `總 CPU ${h.cpu_pct ?? '—'}% · 軟中斷 ${h.softirq_pct ?? '—'}%`),
    kpi('SoC 溫度', h.temp_c != null ? `${h.temp_c}°C` : '—',
      h.temp_c != null && h.temp_c >= 75 ? 'c-crimson' : (h.temp_c != null && h.temp_c >= 65 ? 'c-amber' : 'c-mint')),
    kpi('系統負載 1/5/15m', `${h.load1 ?? 0} / ${h.load5 ?? 0} / ${h.load15 ?? 0}`, (h.load1 ?? 0) > 2 ? 'c-amber' : 'c-bright'),
    kpi('可用內存', memT > 0 ? `${memA} / ${memT} MB` : `${memA} MB`, memA > 0 && memA < 48 ? 'c-crimson' : 'c-bright'),
    kpi('Conntrack', `${(ct.count ?? 0).toLocaleString()} (${ctPct}%)`, Number(ctPct) >= 80 ? 'c-crimson' : 'c-bright', `${ct.count ?? 0} / ${ct.max ?? 32768}`),
    kpi('WAN 物理層', wan ? `${wan.dev} ${wan.carrier ? wan.speed + 'M' : 'DOWN'} · ${wan.carrier_changes}f` : '—',
      wan && (!wan.carrier || wan.rx_errors + wan.tx_errors > 0) ? 'c-amber' : 'c-mint',
      wan ? `err rx/tx=${wan.rx_errors}/${wan.tx_errors} · drop rx/tx=${wan.rx_dropped}/${wan.tx_dropped} · carrier_changes=${wan.carrier_changes}` : ''),
    kpi('Reconcile / 守護', dm.reconcile_ms != null ? `${dm.reconcile_ms}ms · ${dm.reconcile_fails || 0}f` : '—',
      (dm.reconcile_fails || 0) > 0 ? 'c-crimson' : 'c-violet',
      `最大 ${dm.reconcile_max_ms ?? 0}ms · 總失敗 ${dm.reconcile_total_fails ?? 0} · prismd 運行 ${fmtDuration(dm.uptime)}`),
    kpi('HTB 累計丟包', `${qd.total ?? 0} (10:${qd['1:10'] ?? 0})`,
      (qd['1:10'] ?? 0) > 0 ? 'c-amber' : 'c-mint', `1:10=${qd['1:10'] ?? 0} · 1:20=${qd['1:20'] ?? 0} · 1:30=${qd['1:30'] ?? 0}`)
  );

  const winLine = (label, w) => {
    if (!w || !w.samples) {
      return el('div', { class: 'diag-win-row' },
        el('span', { class: 'diag-win-tag c-muted' }, label),
        el('span', { class: 'c-muted' }, '累積樣本中...')
      );
    }
    return el('div', { class: 'diag-win-row' },
      el('span', { class: 'diag-win-tag c-spectrum' }, `${label} (${w.samples}m)`),
      el('span', { class: 't-num' }, `峰值 ↓${fmtRateCompact(w.down_peak || 0)} / ↑${fmtRateCompact(w.up_peak || 0)}`),
      el('span', { class: 't-num' }, `RTT ${w.rtt_avg_ms ?? 0}/${w.rtt_max_ms ?? 0}ms`),
      el('span', { class: 't-num' }, `金絲雀 ${w.canary_avg_ms ?? 0}/${w.canary_max_ms ?? 0}ms`),
      el('span', { class: 't-num' }, `CPU ${w.cpu_avg ?? 0}/${w.cpu_max ?? 0}%`),
      el('span', { class: 't-num' }, `最高溫 ${w.temp_max != null ? w.temp_max + '°C' : '—'}`),
      el('span', { class: 't-num' }, `最低內存 ${w.mem_min_mb ?? 0}M`),
      el('span', { class: 't-num' }, `光脈≥${w.healthy_min ?? 0} · 丟包 ${w.qos_drops ?? 0}`)
    );
  };

  const evGrid = el('div', { class: 'diag-ev-grid' });
  if (!byTag.length) {
    evGrid.appendChild(el('div', { class: 'c-muted fs-sm' }, '暫無事件記錄'));
  } else {
    for (const r of byTag.slice(0, 10)) {
      const cls = eventTagColor(r.tag, r.last_msg);
      evGrid.appendChild(el('div', {
        class: 'diag-ev-item clickable',
        title: `${r.tag} · 最近 ${fmtClock(r.last_ts)}\n${r.last_msg || ''}\n點擊在 SESSION LOG 中篩選此類事件`,
        onClick: () => {
          S.logTagFilter = r.tag;
          closeSysModal();
          renderBlueprint();
          toast(`已篩選 SESSION LOG：${r.tag}`);
        }
      },
        el('div', { class: 'diag-ev-top' },
          el('span', { class: `t-bold ${cls}` }, r.tag),
          el('span', { class: 'c-sec t-num fs-xs' }, `1h:${r.c1h} · 24h:${r.c24h} · 總:${r.total}`)
        ),
        el('div', { class: 'diag-ev-msg text-clip' }, `${fmtClock(r.last_ts)}  ${r.last_msg || ''}`)
      ));
    }
  }

  panel.innerHTML = '';
  panel.appendChild(el('div', { class: 'diag-head' },
    el('span', { class: 'sys-card-head c-spectrum' }, '路由器與網路狀態監測 (LIVE / 1H / 24H)'),
    el('span', { class: 'c-sec fs-xs t-num' },
      `prismd up ${fmtDuration(dm.uptime)} · 事件 1h:${ev.count_1h ?? 0} / 24h:${ev.count_24h ?? 0} / 總:${ev.total ?? 0}`)
  ));
  panel.appendChild(kpiGrid);
  panel.appendChild(el('div', { class: 'diag-win-box' }, winLine('近 1H', w1), winLine('近 24H', w24)));
  panel.appendChild(evGrid);
}

export function renderBlueprintDrawer() {
  renderDiagnosticsPanel();
  const doc = S.doctor;
  const dl = $('#doctor-list');
  if (doc && dl) {
    $('#doctor-cap').textContent = doc.ok ? `OK (${doc.checks.length} checks)` : `${doc.fail.length} FAIL / ${doc.warn.length} WARN`;
    const sig = doc.checks.map(c => `${c.id}:${c.ok}:${c.detail}`).join('|');
    if (dl.dataset.sig !== sig) {
      dl.dataset.sig = sig;
      dl.innerHTML = '';
      for (const c of doc.checks) {
        const cls = c.ok ? '' : (c.level === 'fail' ? 'bad' : 'warn');
        const valCls = c.ok ? 'c-mint' : (c.level === 'fail' ? 'c-crimson' : 'c-amber');
        dl.appendChild(el('div', { class: `doc-item ${cls}` },
          el('span', { class: c.ok ? 'c-primary' : (c.level === 'fail' ? 'c-crimson' : 'c-amber') }, c.id),
          el('span', { class: valCls }, c.ok ? (c.detail || 'OK') : (c.detail || c.level.toUpperCase()))
        ));
      }
    }
  }

  const lp = $('#locked-panel');
  if (lp && !lp.dataset.built) {
    lp.dataset.built = '1';
    lp.innerHTML = '';
    for (const [k, val, desc] of LOCKED_SPECS) {
      lp.appendChild(el('div', { class: 'cfg-row' },
        el('div', {},
          el('div', { class: 'c-bright' }, k),
          el('div', { class: 'cfg-desc' }, desc)
        ),
        el('span', { class: 'st-badge draining' }, `LOCKED · ${val}`)
      ));
    }
  }

  const cp = $('#config-panel');
  if (!cp) return;
  if (!S.session) {
    delete cp.dataset.sig;
    cp.innerHTML = '';
    cp.appendChild(el('div', { class: 'c-muted cfg-unauth' }, '需點擊右上角「管理登入」以調整 UCI 核心參數'));
    return;
  }
  const vals = S.config?.values || S.status?.settings || {};
  const ls = S.status?.led_state || {};
  const sig = EDITABLE_SPECS.map(s => `${s.key}=${vals[s.key]}`).join('|');
  if (cp.dataset.sig !== sig) {
    cp.dataset.sig = sig;
    cp.innerHTML = '';
    for (const spec of EDITABLE_SPECS) {
      const v = vals[spec.key];
      let control;
      if (spec.type === 'bool') {
        control = el('button', {
          type: 'button',
          class: `btn-cmd ${v ? 'primary' : ''}`,
          onClick: () => write('configure', { set: { [spec.key]: v ? 0 : 1 } }, `${spec.label}已切換`)
        }, v ? '已開啟 (1)' : '已關閉 (0)');
      } else if (spec.type === 'select') {
        const sel = el('select', {
          class: 'bp-input cfg-select',
          onChange: () => write('configure', { set: { [spec.key]: sel.value } }, `${spec.label} -> ${sel.value}`)
        }, ...(spec.options || []).map(opt => el('option', {
          value: opt.value,
          selected: String(v ?? '') === String(opt.value)
        }, opt.label)));
        control = sel;
      } else {
        const inp = el('input', {
          class: 'bp-input cfg-num',
          type: 'number',
          min: spec.min,
          max: spec.max,
          value: v ?? ''
        });
        const save = el('button', {
          type: 'button',
          class: 'btn-cmd',
          onClick: () => write('configure', { set: { [spec.key]: Number(inp.value) } }, `${spec.key} = ${inp.value}`)
        }, '套用');
        control = el('div', { class: 'cfg-num-wrap' }, inp, save);
      }
      cp.appendChild(el('div', { class: 'cfg-row' },
        el('div', {},
          el('div', { class: 'c-bright' }, spec.key),
          el('div', { class: 'cfg-desc' }, spec.label)
        ),
        control
      ));
    }
    const dot = (id) => el('span', { id, class: 'led-preview-dot' });
    cp.appendChild(el('div', { class: 'cfg-row' },
      el('div', {},
        el('div', { class: 'c-bright led-row-head' },
          dot('led-preview-dot-s'),
          dot('led-preview-dot-n'),
          el('span', { id: 'led-preview-lbl' }, 'WS2812B 實時燈效')
        ),
        el('div', { class: 'cfg-desc' }, '執行 6 秒 7 波長暗面稜鏡掃描測試秀')
      ),
      el('button', {
        type: 'button',
        class: 'btn-cmd primary',
        onClick: () => write('led_demo', {}, '已啟動 6 秒光譜試燈秀')
      }, '光譜試燈 Demo')
    ));
  }
  const paintDot = (id, hex, title) => {
    const d = $(id);
    if (!d) return;
    setTitle(d, title);
    d.style.background = hex || '#111827';
    d.style.boxShadow = hex && hex !== '#000000' ? `0 0 8px ${hex}` : 'none';
  };
  paintDot('#led-preview-dot-s', ls.status_hex, `Status ${ls.status_hex || ''}`);
  paintDot('#led-preview-dot-n', ls.network_hex, `Network ${ls.network_hex || ''}`);
  setTxt('#led-preview-lbl', `WS2812B 實時燈效 (${ls.alert || 'ok'})`);
}
