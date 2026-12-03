(() => {
  const canvas = document.getElementById('scene');
  const ctx = canvas.getContext('2d');
  const TAU = Math.PI * 2;

  // ---------- Config ----------
  const PITCH = 0.3;                      // camera looks slightly down
  const CP = Math.cos(PITCH), SP = Math.sin(PITCH);
  const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const BASE_SPEED = REDUCED ? 0.12 : 0.35; // radians per second
  const DRAG_SENS = 0.006;                // radians per pixel dragged
  const BOOST_DECAY = 1.8;                // seconds for a flick to settle back
  const VASE_H = 1.35;
  const WATER_Y = VASE_H * 0.5;
  const BAND_Y = 0.98;
  const MID_Y = 1.7;                      // world height that sits at screen center

  // Flat, stepped palettes: [back, middle, front]
  const PAL = {
    bg: '#120c18',
    moon: ['#181020', '#1e1427', '#25192f', '#2d1f39'],
    petal: ['#7a1224', '#c81e36', '#ff3b4f'],
    stamen: ['#6a1020', '#d42a40', '#ff6070'],
    tip: ['#7a3a40', '#f2a08f', '#ffe3b8'],
    lilyStem: ['#1f3d2a', '#2f6b42', '#4fa060'],
    babyStem: ['#2c3d33', '#5d8466', '#8fbf95'],
    baby: ['#6d6578', '#c9c3d4', '#ffffff'],
    leaf: ['#1d4034', '#2f7a5c', '#5ab88c'],
  };
  const lvl = (t) => (t < 0.36 ? 0 : t < 0.68 ? 1 : 2);

  // ---------- Seeded random (same bouquet every load) ----------
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const rand = mulberry32(20261202);
  const rr = (a, b) => a + (b - a) * rand();

  // ---------- Vector helpers ----------
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const scl = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // ---------- Vase profile (height -> radius), smoothed with Catmull-Rom ----------
  const PROF = (() => {
    const ctrl = [[0, 0.32], [0.06, 0.4], [0.3, 0.54], [0.58, 0.53], [0.88, 0.37], [1.1, 0.26], [1.27, 0.26], [1.35, 0.31]];
    const out = [];
    const f = (a, b, c, d, t) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t);
    for (let i = 0; i < ctrl.length - 1; i++) {
      const p0 = ctrl[Math.max(i - 1, 0)], p1 = ctrl[i], p2 = ctrl[i + 1], p3 = ctrl[Math.min(i + 2, ctrl.length - 1)];
      for (let k = 0; k < 12; k++) {
        const t = k / 12;
        out.push([f(p0[0], p1[0], p2[0], p3[0], t), f(p0[1], p1[1], p2[1], p3[1], t)]);
      }
    }
    out.push(ctrl[ctrl.length - 1]);
    return out;
  })();
  const MOUTH_R = PROF[PROF.length - 1][1];
  const BASE_R = PROF[0][1];
  function rAt(y) {
    for (let i = 1; i < PROF.length; i++) {
      if (PROF[i][0] >= y) {
        const [y0, r0] = PROF[i - 1], [y1, r1] = PROF[i];
        return r0 + (r1 - r0) * ((y - y0) / (y1 - y0 || 1));
      }
    }
    return MOUTH_R;
  }

  // ---------- Bouquet geometry (built once, in un-rotated world space) ----------
  // A stem runs from inside the vase mouth up to the flower head. Each point
  // carries a sway weight so the top moves with the head and the base stays put.
  function buildStem(theta, r, top) {
    const br = MOUTH_R * 0.7 * Math.min(1, 0.25 + r);
    const base = [br * Math.cos(theta), VASE_H - 0.03, br * Math.sin(theta)];
    const ctrl = [r * 0.55 * Math.cos(theta), VASE_H + (top[1] - VASE_H) * 0.6, r * 0.55 * Math.sin(theta)];
    const pts = [];
    for (let i = 0; i <= 14; i++) {
      const t = i / 14, a = (1 - t) * (1 - t), b = 2 * (1 - t) * t, c = t * t;
      pts.push({
        p: [a * base[0] + b * ctrl[0] + c * top[0], a * base[1] + b * ctrl[1] + c * top[1], a * base[2] + b * ctrl[2] + c * top[2]],
        w: t * t,
      });
    }
    return pts;
  }

  // Walks a curve outward from `start`, bending from angle psi0 to psi1 in
  // the plane of (d, n). Gives petals their backward curl and stamens their arc.
  function curl(start, d, n, len, psi0, psi1, steps, ripple) {
    const lat = cross(n, d);
    const pts = [start];
    let p = start;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, psi = psi0 + (psi1 - psi0) * t;
      p = add(p, scl(add(scl(d, Math.cos(psi)), scl(n, Math.sin(psi))), len / steps));
      pts.push(add(p, scl(lat, ripple * Math.sin(t * Math.PI * 3))));
    }
    return pts;
  }

  const items = [];

  function addLily(theta, r, h, tilt, size) {
    const c = [r * Math.cos(theta), VASE_H + h, r * Math.sin(theta)];
    const n = norm([Math.cos(theta) * Math.sin(tilt), Math.cos(tilt), Math.sin(theta) * Math.sin(tilt)]);
    const ref = Math.abs(n[1]) < 0.95 ? [0, 1, 0] : [1, 0, 0];
    const u = norm(cross(ref, n)), v = cross(n, u);
    const spin = rr(0, TAU);
    const dirAt = (phi) => add(scl(u, Math.cos(phi)), scl(v, Math.sin(phi)));

    const petals = [], stamens = [];
    for (let k = 0; k < 6; k++) {
      const d = dirAt(spin + (k * Math.PI) / 3 + rr(-0.15, 0.15));
      petals.push(curl(add(c, scl(d, 0.012)), d, n, 0.2 * size * rr(0.9, 1.1), 0.55, -2.1 + rr(-0.3, 0.3), 10, 0.012));
    }
    for (let k = 0; k < 6; k++) {
      const d = dirAt(spin + Math.PI / 6 + (k * Math.PI) / 3 + rr(-0.2, 0.2));
      stamens.push(curl(c, d, n, 0.4 * size * rr(0.88, 1.1), 1.2 + rr(-0.1, 0.1), 0.15 + rr(-0.15, 0.15), 12, 0));
    }
    items.push({ kind: 'lily', c, petals, stamens, stem: buildStem(theta, r, add(c, scl(n, -0.02))), phase: rr(0, 10) });
  }

  // Lilies: one crown, then rings that get wider, lower, and more tilted
  addLily(rr(0, TAU), 0.05, 1.45, 0.1, 1.35);
  const ring = (count, r, h, tilt, size, offset) => {
    for (let k = 0; k < count; k++) {
      addLily((k / count) * TAU + offset + rr(-0.15, 0.15), r * rr(0.92, 1.08), rr(h[0], h[1]), rr(tilt[0], tilt[1]), rr(size[0], size[1]));
    }
  };
  ring(5, 0.33, [1.12, 1.25], [0.4, 0.55], [1.2, 1.35], 0.3);
  ring(8, 0.68, [0.78, 0.95], [0.8, 0.95], [1.1, 1.25], 0.0);
  ring(7, 1.0, [0.38, 0.55], [1.15, 1.35], [1.0, 1.15], 0.25);

  // Baby's breath: clusters of tiny pixel blossoms tucked through the dome
  for (let i = 0; i < 100; i++) {
    const theta = rr(0, TAU), r = rr(0.1, 1.2);
    const hmax = 0.3 + 1.05 * (1 - (r / 1.3) ** 2);
    const hub = [r * Math.cos(theta), VASE_H + Math.max(0.28, hmax * rr(0.7, 1.08)), r * Math.sin(theta)];
    const florets = [];
    const count = Math.floor(rr(8, 15));
    for (let j = 0; j < count; j++) {
      const dir = norm([rr(-1, 1) + Math.cos(theta) * 0.6, rr(0.1, 1.1), rr(-1, 1) + Math.sin(theta) * 0.6]);
      const roll = rand();
      florets.push({
        p: add(hub, scl(dir, rr(0.04, 0.15))),
        size: rr(0.014, 0.026),
        kind: roll < 0.55 ? 'dot' : roll < 0.8 ? 'plus' : 'star',
      });
    }
    items.push({ kind: 'baby', c: hub, florets, stem: buildStem(theta, r, hub), phase: rr(0, 10) });
  }

  // Leafy sprigs: little round leaves alternating up a curved stem
  for (let i = 0; i < 24; i++) {
    const theta = rr(0, TAU), r = rr(0.35, 1.25);
    const h = Math.max(0.25, (0.3 + 0.95 * (1 - (r / 1.4) ** 2)) * rr(0.75, 1.0));
    const tip = [r * Math.cos(theta), VASE_H + h, r * Math.sin(theta)];
    const stem = buildStem(theta, r, tip);
    const side = [-Math.sin(theta), 0, Math.cos(theta)];
    const out = [Math.cos(theta), 0, Math.sin(theta)];
    const leaves = [];
    for (let k = 5; k < stem.length; k++) {
      const s = stem[k], sign = k % 2 ? 1 : -1;
      const len = rr(0.07, 0.11) * (1 - 0.35 * (k / stem.length));
      const dir = norm(add(add(scl(side, sign), scl(out, 0.3)), [0, 0.55, 0]));
      leaves.push({ a: s.p, b: add(s.p, scl(dir, len)), w: s.w });
    }
    const last = stem[stem.length - 1];
    leaves.push({ a: last.p, b: add(last.p, scl(norm(add(out, [0, 1, 0])), 0.09)), w: 1 });
    items.push({ kind: 'sprig', c: tip, stem, leaves, phase: rr(0, 10) });
  }

  const bubbles = Array.from({ length: 10 }, () => ({
    a: rr(0, TAU), rf: rr(0.15, 0.8), speed: rr(0.05, 0.12), phase: rand(), size: rr(0.012, 0.02),
  }));

  // Ambient bits, placed in normalized screen space
  const sparkles = Array.from({ length: 70 }, () => ({ x: rand(), y: rand(), speed: rr(0.8, 2.2), phase: rr(0, TAU), big: rand() < 0.25 }));
  const drifters = Array.from({ length: 16 }, () => ({
    x: rand(), phase: rand(), speed: rr(0.025, 0.05), sway: rr(0.01, 0.03), spin: rr(-2, 2), front: rand() < 0.4,
  }));

  // ---------- Low-res buffer + projection ----------
  // The canvas is drawn at a fraction of the screen size and scaled up with
  // `image-rendering: pixelated`, so smooth shapes come out chunky.
  let W = 0, H = 0, U = 1, cx = 0, cy = 0, PIX = 3;
  function resize() {
    PIX = Math.min(window.innerWidth, window.innerHeight) > 1400 ? 3 : 2;
    W = Math.ceil(window.innerWidth / PIX);
    H = Math.ceil(window.innerHeight / PIX);
    canvas.width = W; canvas.height = H;
    // Exact whole-number scaling keeps every pixel the same size and sharp
    canvas.style.width = W * PIX + 'px';
    canvas.style.height = H * PIX + 'px';
    U = Math.min((H * 0.92) / (3.45 * CP + 1.6 * SP), W / 3.7);
    cx = W / 2;
    cy = H / 2 - U * 0.2;
  }
  window.addEventListener('resize', resize);
  resize();

  // World (already rotated) -> screen, with mild perspective.
  function proj(x, y, z) {
    const s = 1 + z * 0.07;
    return { x: cx + x * U * s, y: cy + ((MID_Y - y) * CP + z * SP) * U * s, s };
  }

  // ---------- Rotation state + drag ----------
  let rot = 0, boost = 0, dragging = false, lastX = 0, lastT = 0, dragVel = 0;

  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX; lastT = performance.now();
    dragVel = BASE_SPEED + boost;
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('grabbing');
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const now = performance.now();
    const dts = Math.max((now - lastT) / 1000, 1 / 240);
    const dRot = -(e.clientX - lastX) * DRAG_SENS;
    rot += dRot;
    dragVel = dragVel * 0.6 + (dRot / dts) * 0.4;
    lastX = e.clientX; lastT = now;
  });
  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    canvas.classList.remove('grabbing');
    if (performance.now() - lastT > 120) dragVel = 0; // held still before letting go
    boost = clamp(dragVel - BASE_SPEED, -14, 14);
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  // ---------- Drawing helpers ----------
  const px = (x, y, s, color) => {             // crisp square "pixel blob"
    const n = Math.max(1, Math.round(s));
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x - n / 2), Math.round(y - n / 2), n, n);
  };
  function ellipsePoint(r, y, a) { return proj(r * Math.cos(a), y, r * Math.sin(a)); }
  function arc(r, y, from, to, wave, steps = 40) {
    ctx.beginPath();
    for (let k = 0; k <= steps; k++) {
      const a = from + (to - from) * (k / steps);
      const p = ellipsePoint(r, y + (wave ? wave(a) : 0), a);
      k === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y);
    }
  }
  function polyline(pts) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  }

  // ---------- Background: moon, sparkles, drifting petals ----------
  function drawBackdrop(time) {
    ctx.fillStyle = PAL.bg;
    ctx.fillRect(0, 0, W, H);

    const m = proj(0, VASE_H + 1.0, 0);
    const radii = [2.15, 1.8, 1.45, 1.1];
    radii.forEach((r, i) => {
      ctx.fillStyle = PAL.moon[i];
      ctx.beginPath(); ctx.arc(m.x, m.y, r * U, 0, TAU); ctx.fill();
    });

    // Dotted orbit ring that drifts with the spin
    const ringR = 1.98 * U;
    for (let i = 0; i < 64; i++) {
      const a = (i / 64) * TAU + time * 0.04 + rot * 0.15;
      px(m.x + Math.cos(a) * ringR, m.y + Math.sin(a) * ringR, i % 4 === 0 ? 3 : 2, '#4a3356');
    }

    for (const s of sparkles) {
      const tw = Math.max(0, Math.sin(time * s.speed + s.phase));
      if (tw < 0.05) continue;
      const x = Math.round(s.x * W), y = Math.round(s.y * H);
      const arm = Math.round(tw * (s.big ? 3 : 2) * (3 / PIX));
      ctx.globalAlpha = 0.35 + 0.65 * tw;
      ctx.fillStyle = s.big ? '#ffe7b0' : '#d9c8f0';
      ctx.fillRect(x - arm, y, arm * 2 + 1, 1);
      ctx.fillRect(x, y - arm, 1, arm * 2 + 1);
    }
    ctx.globalAlpha = 1;
  }

  function drawDrifters(time, front) {
    ctx.lineCap = 'round';
    for (const d of drifters) {
      if (d.front !== front) continue;
      const span = H + 20;
      const y = ((time * d.speed * H + d.phase * span) % span) - 10;
      const x = (d.x + Math.sin(time * 0.9 + d.phase * 10) * d.sway) * W;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(time * d.spin + d.phase * 6);
      ctx.strokeStyle = front ? PAL.petal[2] : PAL.petal[1];
      ctx.lineWidth = Math.round(U * (front ? 0.028 : 0.02));
      ctx.beginPath(); ctx.arc(0, 0, U * (front ? 0.055 : 0.04), 0, 2.2); ctx.stroke();
      ctx.restore();
    }
  }

  // ---------- Doily under the vase ----------
  function drawDoily() {
    const R = 0.95, N = 28;
    ctx.fillStyle = '#3e2645';
    for (let i = 0; i < N; i++) {
      const a = (i / N) * TAU + rot;
      const p = ellipsePoint(R, 0, a);
      ctx.beginPath(); ctx.ellipse(p.x, p.y, 0.1 * U * p.s, 0.1 * U * p.s * SP, 0, 0, TAU); ctx.fill();
    }
    arc(R, 0, 0, TAU, null, 64);
    ctx.fill();
    for (let i = 0; i < 22; i++) {
      const a = (i / 22) * TAU + rot;
      const p = ellipsePoint(0.8, 0, a);
      px(p.x, p.y, 2, '#251629');
    }
    ctx.strokeStyle = '#5a3a64';
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 2]);
    arc(0.65, 0, 0, TAU, null, 64);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(10,5,15,0.6)';
    arc(BASE_R + 0.08, 0, 0, TAU, null, 40);
    ctx.fill();
  }

  // ---------- Vase ----------
  function vasePath() {
    ctx.beginPath();
    for (let i = PROF.length - 1; i >= 0; i--) {
      const p = proj(-PROF[i][1], PROF[i][0], 0);
      i === PROF.length - 1 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y);
    }
    for (let k = 0; k <= 24; k++) { const p = ellipsePoint(BASE_R, 0, Math.PI - (k / 24) * Math.PI); ctx.lineTo(p.x, p.y); }
    for (const [y, r] of PROF) { const p = proj(r, y, 0); ctx.lineTo(p.x, p.y); }
    for (let k = 0; k <= 24; k++) { const p = ellipsePoint(MOUTH_R, VASE_H, (k / 24) * Math.PI); ctx.lineTo(p.x, p.y); }
    ctx.closePath();
  }

  function drawMouthBack() {
    arc(MOUTH_R, VASE_H, 0, TAU, null, 48);
    ctx.fillStyle = '#060a17';
    ctx.fill();
    arc(MOUTH_R, VASE_H, Math.PI, TAU);
    ctx.strokeStyle = '#2c4680';
    ctx.lineWidth = Math.max(1, U * 0.014);
    ctx.stroke();
  }

  // A row of symbols that wraps around the vase: squashed at the edges, hidden at the back
  function wrapRow(y, count, offset, draw) {
    const r = rAt(y);
    for (let i = 0; i < count; i++) {
      const a = ((i + offset) / count) * TAU + rot;
      const facing = Math.sin(a);
      if (facing <= 0.08) continue;
      draw(proj(r * Math.cos(a), y, r * Math.sin(a)), facing, i);
    }
  }

  function drawVase(time) {
    // Flat banded shading (hard color stops instead of a smooth gradient)
    const maxR = 0.55 * U;
    const body = ctx.createLinearGradient(cx - maxR, 0, cx + maxR, 0);
    [[0, '#0b1534'], [0.14, '#0b1534'], [0.14, '#1a2f63'], [0.3, '#1a2f63'], [0.3, '#2a4a8f'],
      [0.44, '#2a4a8f'], [0.44, '#1a2f63'], [0.8, '#1a2f63'], [0.8, '#0b1534'], [1, '#0b1534']]
      .forEach(([o, c]) => body.addColorStop(o, c));
    vasePath();
    ctx.fillStyle = body;
    ctx.fill();

    ctx.save();
    vasePath();
    ctx.clip();

    // Polka dots that turn with the vase
    const dot = (color) => (p, facing) => {
      const r = 0.04 * U * p.s;
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.ellipse(p.x, p.y, Math.max(0.6, r * facing), r, 0, 0, TAU); ctx.fill();
    };
    wrapRow(0.22, 11, 0, dot('#4e74c4'));
    wrapRow(0.45, 11, 0.5, dot('#4e74c4'));
    wrapRow(0.78, 9, 0.25, dot('#4e74c4'));

    // Water: a stylized cutaway with a rippling front edge
    const wave = (a) => 0.014 * Math.sin(a * 5 + time * 1.6 + rot * 2);
    const rw = rAt(WATER_Y);
    arc(rw, WATER_Y, Math.PI, 0, wave);
    const right = proj(rw, -0.2, 0), left = proj(-rw, -0.2, 0);
    ctx.lineTo(right.x + U, right.y + U);
    ctx.lineTo(left.x - U, left.y + U);
    ctx.closePath();
    ctx.fillStyle = 'rgba(110,175,255,0.3)';
    ctx.fill();

    // Rising bubble rings, inside the water only
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = '#bfe0ff';
    ctx.lineWidth = 1;
    for (const b of bubbles) {
      const f = (time * b.speed + b.phase) % 1;
      const y = 0.06 + f * (WATER_Y - 0.1);
      const r = rAt(y) * b.rf;
      const a = b.a + rot;
      const p = proj(r * Math.cos(a), y, r * Math.sin(a));
      ctx.globalAlpha = 0.3 + 0.7 * Math.sin(f * Math.PI);
      ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(1, b.size * U * p.s), 0, TAU); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.restore();

    ctx.setLineDash([2, 3]);
    arc(rw, WATER_Y, Math.PI, TAU, wave);
    ctx.strokeStyle = 'rgba(150,195,255,0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);
    arc(rw, WATER_Y, Math.PI, 0, wave);
    ctx.strokeStyle = '#b4d8ff';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Gold band: two rails, a zigzag that turns with the vase, and dots in the gaps
    ctx.strokeStyle = '#e0b45c';
    ctx.lineWidth = 1;
    for (const dy of [-0.06, 0.06]) { arc(rAt(BAND_Y + dy), BAND_Y + dy, 0, Math.PI); ctx.stroke(); }
    const ZIG = 12;
    ctx.beginPath();
    for (let k = 0; k <= 80; k++) {
      const a = (k / 80) * Math.PI;
      const ph = (((a - rot) / TAU) * ZIG % 1 + 1) % 1;
      const y = BAND_Y + 0.04 * (1 - 4 * Math.abs(ph - 0.5));
      const p = ellipsePoint(rAt(y), y, a);
      k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y);
    }
    ctx.stroke();
    wrapRow(BAND_Y + 0.03, ZIG, 0, (p, f) => px(p.x, p.y, 1.6, '#ffd27a'));

    // Base ring
    arc(rAt(0.1), 0.1, 0, Math.PI);
    ctx.strokeStyle = '#a5803f';
    ctx.stroke();

    // Fixed highlight stripe (the light doesn't turn, the vase does)
    ctx.beginPath();
    for (let i = 0; i <= 20; i++) {
      const y = 0.15 + (i / 20) * 0.75;
      const r = rAt(y);
      const p = proj(-r * 0.62, y, r * 0.78);
      i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y);
    }
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.lineWidth = U * 0.05;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    // Outline + front lip
    vasePath();
    ctx.strokeStyle = '#38559a';
    ctx.lineWidth = 1;
    ctx.stroke();
    arc(MOUTH_R, VASE_H, 0, Math.PI);
    ctx.strokeStyle = '#4769b3';
    ctx.lineWidth = Math.max(1, U * 0.016);
    ctx.stroke();
  }

  // ---------- Flowers ----------
  function drawStem(it) {
    const L = lvl(it.t);
    polyline(it.stemP);
    if (it.kind === 'lily') {
      ctx.strokeStyle = PAL.lilyStem[L];
      ctx.lineWidth = Math.max(1, U * 0.012);
    } else if (it.kind === 'sprig') {
      ctx.strokeStyle = PAL.leaf[L];
      ctx.lineWidth = Math.max(1, U * 0.009);
    } else {
      ctx.strokeStyle = PAL.babyStem[L];
      ctx.lineWidth = 1;
    }
    ctx.stroke();
  }

  function drawLily(it) {
    const L = lvl(it.t), c = it.cP;

    // Petals: chunky tapered ribbons that curl backward
    ctx.strokeStyle = PAL.petal[L];
    for (const pts of it.petalsP) {
      for (let i = 1; i < pts.length; i++) {
        const k = i / (pts.length - 1);
        ctx.lineWidth = Math.max(1, Math.round(U * (0.034 - 0.024 * k) * pts[i].s));
        ctx.beginPath(); ctx.moveTo(pts[i - 1].x, pts[i - 1].y); ctx.lineTo(pts[i].x, pts[i].y); ctx.stroke();
      }
    }

    // Stamens: long whiskers ending in a bead
    ctx.strokeStyle = PAL.stamen[L];
    ctx.lineWidth = 1;
    for (const pts of it.stamensP) { polyline(pts); ctx.stroke(); }
    for (const pts of it.stamensP) {
      const tip = pts[pts.length - 1];
      px(tip.x, tip.y, U * 0.03 * tip.s, PAL.tip[L]);
    }

    px(c.x, c.y, U * 0.035 * c.s, L === 2 ? '#ffcf6b' : PAL.stamen[L]);
  }

  function drawCluster(it) {
    const L = lvl(it.t), c = it.cP;
    ctx.strokeStyle = PAL.babyStem[L];
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const f of it.floretsP) { ctx.moveTo(c.x, c.y); ctx.lineTo(f.x, f.y); }
    ctx.stroke();

    const col = PAL.baby[L];
    for (const f of it.floretsP) {
      const s = f.size * U * f.s;
      if (f.kind === 'dot' || s < 1.6) {
        px(f.x, f.y, s, col);
      } else if (f.kind === 'plus') {
        const n = Math.max(1, Math.round(s / 2));
        px(f.x, f.y, n, col);
        px(f.x - n, f.y, n, col); px(f.x + n, f.y, n, col);
        px(f.x, f.y - n, n, col); px(f.x, f.y + n, n, col);
      } else {
        for (let k = 0; k < 5; k++) {
          const a = (k / 5) * TAU - Math.PI / 2;
          px(f.x + Math.cos(a) * s * 0.8, f.y + Math.sin(a) * s * 0.8, 1, col);
        }
        px(f.x, f.y, 1, L === 2 ? '#fff3c4' : col);
      }
    }
  }

  function drawSprig(it) {
    ctx.fillStyle = PAL.leaf[lvl(it.t)];
    for (const lf of it.leavesP) {
      const dx = lf.b.x - lf.a.x, dy = lf.b.y - lf.a.y;
      const len = Math.hypot(dx, dy);
      if (len < 0.5) continue;
      ctx.beginPath();
      ctx.ellipse((lf.a.x + lf.b.x) / 2, (lf.a.y + lf.b.y) / 2, len / 2, Math.max(1, U * 0.028 * lf.a.s), Math.atan2(dy, dx), 0, TAU);
      ctx.fill();
    }
  }

  const DRAW = { lily: drawLily, baby: drawCluster, sprig: drawSprig };

  // ---------- Frame ----------
  let prev = performance.now();
  function frame(now) {
    const dt = Math.min((now - prev) / 1000, 0.05);
    prev = now;
    const time = now / 1000;

    if (!dragging) {
      boost *= Math.exp(-dt / BOOST_DECAY);
      rot += (BASE_SPEED + boost) * dt;
    }
    const cr = Math.cos(rot), sr = Math.sin(rot);

    // Rotate around the vertical axis (plus a gentle sway), then project
    for (const it of items) {
      const sx = Math.sin(time * 0.8 + it.phase) * 0.015;
      const sz = Math.cos(time * 0.65 + it.phase * 1.3) * 0.015;
      const xf = (p, w = 1) => {
        const x = p[0] + sx * w, z = p[2] + sz * w;
        return proj(x * cr - z * sr, p[1], x * sr + z * cr);
      };
      it.z = it.c[0] * sr + it.c[2] * cr;
      it.t = clamp((it.z + 1.1) / 2.2, 0, 1);
      it.cP = xf(it.c);
      it.stemP = it.stem.map((s) => xf(s.p, s.w));
      if (it.kind === 'lily') {
        it.petalsP = it.petals.map((pts) => pts.map((p) => xf(p)));
        it.stamensP = it.stamens.map((pts) => pts.map((p) => xf(p)));
      } else if (it.kind === 'baby') {
        it.floretsP = it.florets.map((f) => Object.assign(xf(f.p), { size: f.size, kind: f.kind }));
      } else {
        it.leavesP = it.leaves.map((lf) => ({ a: xf(lf.a, lf.w), b: xf(lf.b, lf.w) }));
      }
    }
    items.sort((a, b) => a.z - b.z); // back to front

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    drawBackdrop(time);
    drawDrifters(time, false);
    drawDoily();
    drawMouthBack();
    for (const it of items) drawStem(it);
    drawVase(time);
    ctx.lineCap = 'round';
    for (const it of items) DRAW[it.kind](it);
    drawDrifters(time, true);

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
