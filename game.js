"use strict";

// 逻辑尺寸以像素计，时间以秒计。高度向上为正，鼠鼠坐标始终取两脚之间。
const CFG = Object.freeze({
  width: 400, minHeight: 660, step: 1 / 120, maxDelta: 0.1,
  gravity: 1780, jump: 680, run: 360, accel: 4000, brake: 4300,
  foot: 14, sideMargin: 24, mouseWidth: 70, contactTime: 0.042,
  initialFeet: 0.79, cameraLine: 0.51, pixelsPerMeter: 10,
  firstWidth: 164, wide: 137, narrow: 78, lowGap: 72, highGap: 105, cloudFade: 0.32,
  difficultyHeight: 2800, margin: 10, preload: 200, maxShift: 121,
  maxPace: 1.45, paceCapMeters: 900,
  movingStartMeters: 150, movingEvery: 3, driftMin: 20, driftMax: 31, driftPeriod: 3,
  eagleStartMeters: 300, eagleEveryMeters: 50, eaglePeriod: 2.7, eagleWarning: 18,
  eagleHitX: 38, eagleHitY: 35, bodyOffset: 26,
  bestKey: "mouse-to-the-stars.best.v1", soundKey: "mouse-to-the-stars.sound",
  mouseKey: "mouse-to-the-stars.mouse"
});

// 各图只记录原画裁切后的脚底锚点。角色共用同一套移动、起跳和判定参数。
const MICE = [
  { id: 1, name: "蒙眼小鼠", tint: "#fff1b9", fx: 438, fy: 634 },
  { id: 2, name: "粉耳小鼠", tint: "#ffd8e1", fx: 480, fy: 654 },
  { id: 3, name: "红绳小鼠", tint: "#d9efff", fx: 453, fy: 626 },
  { id: 4, name: "簪花小鼠", tint: "#ffe6c9", fx: 474, fy: 664 },
  { id: 5, name: "薄荷小鼠", tint: "#c4f6e9", fx: 488, fy: 693 }
];

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const meters = y => Math.max(0, Math.floor(y / CFG.pixelsPerMeter));
const TAU = Math.PI * 2;
const MOVING_Y = CFG.movingStartMeters * CFG.pixelsPerMeter;
const EAGLE_Y = CFG.eagleStartMeters * CFG.pixelsPerMeter;
// 移动云和鹰都按世界时间作往复运动。暂停时世界时间停止。
function moveAcross(obj, time) {
  obj.prevX = obj.x;
  const theta = obj.phase + obj.omega * time;
  obj.x = obj.homeX + obj.amplitude * Math.sin(theta);
  obj.facing = Math.cos(theta) < 0 ? -1 : 1;
}

class JumpWorld {
  constructor(height, random = Math.random) {
    this.random = random;
    this.height = height;
    this.bottom = -(1 - CFG.initialFeet) * height;
    this.peak = 0;
    this.time = 0;
    this.player = { x: CFG.width / 2, y: 0, vx: 0, vy: CFG.jump, rest: 0, facing: -1 };
    this.clouds = [{ x: CFG.width / 2, homeX: CFG.width / 2, y: 0, w: CFG.firstWidth, id: 0 }];
    this.eagles = [];
    this.caught = false;
    this.firstMovingId = null;
    this.nextEagleY = EAGLE_Y;
    // 地图会提前生成。两种挑战分别从达到门槛的那一刻开始计时。
    this.driftTime = 0;
    this.eagleTime = 0;
    // 0 号云在开局起跳时就已使用。云按高度从低到高编号。
    this.clearedThrough = 0;
    this.lastLandingTime = 0;
    this.firstSide = random() > 0.5 ? 1 : -1;
    this.fill();
  }

  // 只按本局最高点提速，下降时不减速。横移、重力和巡飞同步加速，跳高保持不变。
  get pace() {
    return 1 + (CFG.maxPace - 1) * Math.min(1, this.peak / (CFG.paceCapMeters * CFG.pixelsPerMeter));
  }

  // 在前方固定高度选定巡飞侧，给另一侧预留一条连贯路线。
  patrol(y, lastX, difficulty) {
    if (y >= this.nextEagleY - 210) {
      const left = lastX >= CFG.width / 2;
      const near = 41, far = 157 + 25 * difficulty;
      const center = (near + far) / 2;
      const eagle = {
        left, y: this.nextEagleY, homeX: left ? center : CFG.width - center,
        amplitude: (far - near) / 2, phase: this.random() * TAU, omega: TAU / CFG.eaglePeriod
      };
      if (eagle.y === EAGLE_Y) {
        // 第一只鹰从边缘飞入，避免解锁时直接出现在鼠鼠身上。
        eagle.phase = left ? -Math.PI / 2 : Math.PI / 2;
        eagle.entryOffset = (left ? -1 : 1) * (near + 36);
        eagle.x = left ? -36 : CFG.width + 36;
      } else {
        moveAcross(eagle, this.eagleTime);
      }
      this.eagles.push(eagle);
      this.nextEagleY += CFG.eagleEveryMeters * CFG.pixelsPerMeter;
    }
    const eagle = this.eagles[this.eagles.length - 1];
    return eagle && y <= eagle.y + 135 ? eagle : null;
  }

  // 预算包含反向加速、起点和目标的最大摆幅，不能只比较两朵云当前的距离。
  newCloud(last) {
    const id = last.id + 1;
    const d = clamp(last.y / CFG.difficultyHeight, 0, 1);
    const w = CFG.wide + (CFG.narrow - CFG.wide) * d + (this.random() - 0.5) * 8;
    const apex = CFG.jump ** 2 / (2 * CFG.gravity);
    const typicalGap = CFG.lowGap + (CFG.highGap - CFG.lowGap) * d;
    let gap = Math.min(apex * 0.85, typicalGap + (this.random() - 0.5) * 8);
    // 提前分摊最后几层的间距，让第一朵移动云准确落在 150 米处。
    const remaining = MOVING_Y - last.y;
    if (remaining > 0 && remaining <= 4 * CFG.highGap) {
      gap = remaining / Math.max(1, Math.round(remaining / typicalGap));
    }
    const flight = (CFG.jump + Math.sqrt(CFG.jump ** 2 - 2 * CFG.gravity * gap)) / CFG.gravity;
    const budget = CFG.run * (flight - 2 * CFG.run / CFG.accel) - 5;
    const y = last.y + gap;
    const origin = last.homeX ?? last.x;
    const eagle = this.patrol(y, origin, d);
    if (y >= MOVING_Y && this.firstMovingId === null) this.firstMovingId = id;
    const moving = this.firstMovingId !== null && (id - this.firstMovingId) % CFG.movingEvery === 0;
    const amplitude = moving ? CFG.driftMin + (CFG.driftMax - CFG.driftMin) * d : 0;
    const far = Math.min(CFG.maxShift, budget) - (last.amplitude || 0) - amplitude;
    const edge = CFG.margin + w / 2 + amplitude;
    let lo = Math.max(edge, origin - far), hi = Math.min(CFG.width - edge, origin + far);
    if (eagle) {
      // 同高的云保留整朵云的宽度，附近的云允许冒险踩边，但中心始终可以绕开鹰。
      const room = (Math.abs(y - eagle.y) < 46 ? w / 2 + 42 : 62) + amplitude;
      if (eagle.left) lo = Math.max(lo, eagle.homeX + eagle.amplitude + room);
      else hi = Math.min(hi, eagle.homeX - eagle.amplitude - room);
    }
    let homeX;
    if (id <= 3) {
      homeX = CFG.width / 2 + this.firstSide * [0, 47, -38, -103][id];
    } else {
      const left = origin - lo, right = hi - origin;
      const near = 54 + 18 * d;
      const sign = Math.min(left, right) < near ? (right > left ? 1 : -1) : (this.random() < .5 ? -1 : 1);
      const room = sign > 0 ? right : left;
      const minMove = Math.min(near, room * .85);
      homeX = clamp(origin + sign * (minMove + this.random() * (room - minMove)), lo, hi);
    }
    const cloud = { id, x: homeX, homeX, y, w, amplitude };
    if (moving) {
      cloud.phase = this.random() * TAU;
      cloud.omega = TAU / CFG.driftPeriod;
      moveAcross(cloud, this.driftTime);
      cloud.prevX = cloud.x;
    }
    return cloud;
  }

  fill() {
    const list = this.clouds;
    while (list[list.length - 1].y < this.bottom + this.height + CFG.preload) {
      list.push(this.newCloud(list[list.length - 1]));
    }
    while (list[0].y < this.bottom - 45) list.shift();
    while (this.eagles.length && this.eagles[0].y < this.bottom - 60) this.eagles.shift();
  }

  resize(height) {
    // 改变窗口高度时保持脚底在画面内的相对位置，世界坐标和分数不变。
    const p = this.player;
    const ratio = (p.y - this.bottom) / this.height;
    this.bottom = p.y - ratio * height;
    this.height = height;
    this.fill();
  }

  // 在鹰的相对坐标中检查整段轨迹。只判定鼠鼠躯干，尾巴、胡须和翼尖不算。
  touchesEagle(oldX, oldY) {
    if (this.eagleTime === 0) return false;
    const p = this.player;
    for (const e of this.eagles) {
      const x = (oldX - e.prevX) / CFG.eagleHitX;
      const y = (oldY + CFG.bodyOffset - e.y) / CFG.eagleHitY;
      const dx = (p.x - e.x) / CFG.eagleHitX - x;
      const dy = (p.y - oldY) / CFG.eagleHitY;
      const t = clamp(-(x * dx + y * dy) / (dx * dx + dy * dy || 1), 0, 1);
      if ((x + dx * t) ** 2 + (y + dy * t) ** 2 <= 1) return true;
    }
    return false;
  }

  step(dir, realDt) {
    if (this.caught) return null;
    const dt = realDt * this.pace;
    this.time += dt;
    if (this.peak >= MOVING_Y) {
      this.driftTime += dt;
      for (const c of this.clouds) {
        if (c.amplitude && c.id > this.clearedThrough) moveAcross(c, this.driftTime);
      }
    }
    if (this.peak >= EAGLE_Y) {
      this.eagleTime += dt;
      for (const e of this.eagles) {
        moveAcross(e, this.eagleTime);
        if (e.entryOffset && this.eagleTime < .4) {
          e.x += e.entryOffset * (1 - this.eagleTime / .4) ** 2;
        }
      }
    }
    const p = this.player;
    if (dir) p.facing = dir;
    const oldX = p.x, oldY = p.y;
    const delta = (dir ? CFG.accel : CFG.brake) * dt;
    p.vx += clamp(dir * CFG.run - p.vx, -delta, delta);
    p.x = clamp(p.x + p.vx * dt, CFG.sideMargin, CFG.width - CFG.sideMargin);
    if ((p.x === CFG.sideMargin && p.vx < 0) || (p.x === CFG.width - CFG.sideMargin && p.vx > 0)) {
      p.vx = 0;
    }

    if (p.rest > 0) {
      // 踩在边缘时仍在按方向键，离开接触面就立即起跳，避免悬空停顿。
      const surface = p.support;
      if (Math.abs(p.x - surface.x) > surface.w / 2 + CFG.foot) {
        p.x = clamp(p.x, surface.x - surface.w / 2 - CFG.foot, surface.x + surface.w / 2 + CFG.foot);
        p.rest = 0;
      }
      p.rest = Math.max(0, p.rest - dt);
      if (p.rest === 0) {
        p.vy = CFG.jump;
        p.support = null;
      }
      this.caught = this.touchesEagle(oldX, oldY);
      return null;
    }
    p.y += p.vy * dt - 0.5 * CFG.gravity * dt * dt;
    p.vy -= CFG.gravity * dt;

    // 扫过整帧的脚底轨迹，只取下降段最先触及的云面，避免高速穿透和从下方误触。
    let landed = null;
    if (p.y < oldY) {
      for (let i = this.clouds.length - 1; i >= 0; i--) {
        const c = this.clouds[i];
        // 成功落脚后，这一层及更低的云永久失效。上升穿云不会提前消耗目标。
        if (c.id <= this.clearedThrough) break;
        if (c.y > oldY || c.y < p.y) continue;
        const t = (oldY - c.y) / (oldY - p.y);
        const x = oldX + (p.x - oldX) * t;
        // 脚和云都在移动，必须比较同一接触时刻的位置。
        const cx = c.amplitude ? c.prevX + (c.x - c.prevX) * t : c.x;
        if (Math.abs(x - cx) > c.w * 0.5 + CFG.foot) continue;
        c.x = cx;
        p.x = x;
        p.y = c.y;
        p.vy = 0;
        p.rest = CFG.contactTime;
        p.support = c;
        this.clearedThrough = c.id;
        this.lastLandingTime = this.time;
        landed = c;
        break;
      }
    }
    this.caught = this.touchesEagle(oldX, oldY);
    this.peak = Math.max(this.peak, p.y);
    this.bottom = Math.max(this.bottom, this.peak - (1 - CFG.cameraLine) * this.height);
    this.fill();
    return this.caught ? null : landed;
  }

  get fallen() { return this.player.y + CFG.mouseWidth * 0.81 < this.bottom; }
  get finished() { return this.caught || this.fallen; }
}

(() => {
  const $ = id => document.getElementById(id);
  const game = $("game"), stage = $("stage"), canvas = $("scene"), ctx = canvas.getContext("2d");
  const panel = $("panel"), roster = $("roster"), cloudArt = document.querySelector(".puff");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  let mode = "home", world, selected, best, oldBest, sound, audio;
  let frame = 0, lastTime = 0, remainder = 0, fieldHeight = 720;
  let backgroundStars = [], dust = [], nextMark = 100;
  const keys = new Set(), presses = new Map();
  const keyDirs = { ArrowLeft: -1, KeyA: -1, ArrowRight: 1, KeyD: 1 };

  // 部分隐私模式和本地文件环境会禁用存储，仍然允许本次打开期间游玩。
  function read(key, fallback) {
    try { return localStorage.getItem(key) ?? fallback; }
    catch { return fallback; }
  }
  function save(key, value) {
    try { localStorage.setItem(key, String(value)); } catch { /* 继续使用内存中的值 */ }
  }
  best = Number(read(CFG.bestKey, 0));
  if (!Number.isSafeInteger(best) || best < 0) best = 0;
  $("best").textContent = best;
  sound = read(CFG.soundKey, "on") !== "off";

  // 使用本地合成的短音效，无音频设备或禁播时保持静音。
  function unlockSound() {
    if (!sound) return;
    try {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio) return;
      if (!audio) audio = new Audio();
      if (audio.state === "suspended") audio.resume().catch(() => {});
    } catch { audio = null; }
  }
  function note(freq, end, duration = 0.11, delay = 0, level = 0.055) {
    if (!sound || !audio) return;
    const oscillator = audio.createOscillator();
    const gain = audio.createGain(), t = audio.currentTime + delay;
    oscillator.frequency.setValueAtTime(freq, t);
    oscillator.frequency.exponentialRampToValueAtTime(end, t + duration);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(level, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(t);
    oscillator.stop(t + duration + 0.01);
  }
  function soundIcon() {
    const label = sound ? "关闭音效" : "开启音效";
    $("sound").title = label;
    $("sound").setAttribute("aria-label", label);
    $("sound").querySelector("use").setAttribute("href", sound ? "#speaker" : "#muted");
  }
  $("sound").onclick = () => {
    sound = !sound;
    save(CFG.soundKey, sound ? "on" : "off");
    soundIcon();
    unlockSound();
    note(523, 784);
  };
  soundIcon();

  function icon(id) {
    return '<svg aria-hidden="true"><use href="#' + id + '"/></svg>';
  }
  function pick(i, feedback = true) {
    selected = i;
    const item = MICE[i];
    $("heroMouse").src = item.img.src;
    $("miniMouse").src = item.img.src;
    MICE.forEach((m, j) => m.button.setAttribute("aria-pressed", String(j === i)));
    if (feedback) {
      save(CFG.mouseKey, item.id);
      $("heroMouse").classList.remove("pop");
      void $("heroMouse").offsetWidth;
      $("heroMouse").classList.add("pop");
      unlockSound();
      note(462 + i * 43, 690 + i * 50);
    }
  }
  MICE.forEach((m, i) => {
    const b = document.createElement("button");
    b.className = "choice";
    b.type = "button";
    b.style.setProperty("--tint", m.tint);
    b.setAttribute("aria-label", m.name);
    b.innerHTML = '<span class="avatar"><span class="portrait"><img alt="" draggable="false"></span>' +
      icon("check") + '</span><span class="mouse-name"></span>';
    b.querySelector(".mouse-name").textContent = m.name;
    m.img = b.querySelector("img");
    m.img.src = "assets/characters/mouse-" + m.id + ".png";
    b.onclick = () => pick(i);
    m.button = b;
    roster.append(b);
  });
  const savedMouse = MICE.findIndex(m => m.id === Number(read(CFG.mouseKey, 3)));
  pick(savedMouse < 0 ? 2 : savedMouse, false);
  for (let i = 0; i < 37; i++) {
    const el = document.createElement("i");
    el.style.left = (2 + (i * 53.73) % 96) + "%";
    el.style.top = (3 + (i * 31.39) % 83) + "%";
    el.style.setProperty("--size", (2 + i % 4) + "px");
    el.style.setProperty("--delay", -i * 0.38 + "s");
    document.querySelector(".motes").append(el);
  }

  function resize() {
    const w = game.clientWidth, h = game.clientHeight;
    if (!w || !h) return;
    const viewWidth = Math.min(w, h * CFG.width / CFG.minHeight);
    fieldHeight = h * CFG.width / viewWidth;
    const dpr = Math.min(devicePixelRatio || 1, 3);
    canvas.style.width = viewWidth + "px";
    canvas.width = Math.round(viewWidth * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(canvas.width / CFG.width, 0, 0, canvas.height / fieldHeight, 0, 0);
    ctx.imageSmoothingQuality = "high";
    if (world) {
      world.resize(fieldHeight);
      draw();
    }
  }
  window.addEventListener("resize", resize);
  resize();

  // 视差小星光只参与绘制，不作为碰撞目标。
  function sparkle(x, y, r, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.quadraticCurveTo(x + r * .12, y - r * .1, x + r * .74, y);
    ctx.quadraticCurveTo(x + r * .12, y + r * .1, x, y + r);
    ctx.quadraticCurveTo(x - r * .12, y + r * .1, x - r * .74, y);
    ctx.quadraticCurveTo(x - r * .12, y - r * .1, x, y - r);
    ctx.fill();
  }

  // 蓝色双箭头随移动云一起走。云本身的位置就是碰撞位置。
  function driftMarks(x, y, w) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const side of [-1, 1]) {
      const start = clamp(x + side * (w * .5 + 1), 9, CFG.width - 9);
      ctx.beginPath();
      ctx.moveTo(start, y - 5);
      ctx.lineTo(start + side * 5, y);
      ctx.lineTo(start, y + 5);
      ctx.strokeStyle = "#f2ffff";
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.strokeStyle = "#167fa9";
      ctx.lineWidth = 2.6;
      ctx.stroke();
    }
    ctx.restore();
  }

  // 原创矢量老鹰。分开绘制远翼、胸腹、近翼与头部，两翼围绕肩部摆动。
  const feathers = {
    tail: new Path2D("M-13 1 L-31 -4 Q-37 -3 -32 2 L-27 5 Q-35 7 -31 11 L-16 10 Z"),
    wing: new Path2D("M1 3 Q-4 -14 -19 -19 Q-36 -24 -30 -17 L-24 -13 Q-36 -16 -31 -10 L-23 -6 Q-33 -7 -27 -2 Q-18 6 -9 7 Q-2 9 1 3Z"),
    cover: new Path2D("M0 0 Q-8 -16 -22 -15 L-15 -8 Q-24 -10 -17 -5 L-11 0 Q-16 -1 -14 2 Q-4 8 0 0"),
    body: new Path2D("M-25 4 Q-17 -10 3 -10 Q17 -9 17 3 Q16 15 -3 14 Q-16 13 -25 4Z"),
    bib: new Path2D("M-1 -4 Q-2 -20 13 -20 Q25 -20 27 -7 Q29 4 18 10 L14 7 L10 12 L6 8 L-1 10 L1 5 L-6 3Z"),
    beak: new Path2D("M21 -6 Q38 -7 33 6 L28 2 L20 2 Q17 -1 21 -6Z"),
    brow: new Path2D("M9 -12 Q15 -12 22 -7 L21 -5 Q13 -6 9 -12Z"),
    claw: new Path2D("M-5 12 L-6 17 L-3 15 L0 17 L1 14 M5 12 L5 17 L8 15 L11 17 L11 11")
  };
  function drawEagle(e, top) {
    const y = top - e.y;
    if (y < -50 || y > fieldHeight + 50) return;
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(187, 76, 35, .7)";
    ctx.fillStyle = "#e27434";
    ctx.lineWidth = 1.6;
    ctx.setLineDash([4, 6]);
    ctx.beginPath();
    ctx.moveTo(e.homeX - e.amplitude, y);
    ctx.lineTo(e.homeX + e.amplitude, y);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const sign of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(e.homeX + sign * e.amplitude, y, 3, 0, TAU);
      ctx.fill();
    }

    if (!world.eagleTime) {
      ctx.restore();
      return;
    }
    ctx.translate(e.x, y);
    ctx.scale(e.facing * 1.08, 1.08);
    const flap = reduce.matches ? 0 : Math.sin(world.time * 11 + e.phase);
    const ink = "#492d37";
    function shape(path, color, stroke = ink, width = 1.9) {
      ctx.fillStyle = color;
      ctx.fill(path);
      if (stroke) {
        ctx.lineWidth = width;
        ctx.strokeStyle = stroke;
        ctx.stroke(path);
      }
    }
    function wing(far) {
      ctx.save();
      ctx.translate(far ? 8 : -2, far ? -6 : 0);
      ctx.rotate((far ? .53 : -.17) + flap * .52);
      ctx.scale(far ? .85 : 1, .81 + flap * .18);
      shape(feathers.wing, far ? "#80503d" : "#9c5738");
      shape(feathers.cover, far ? "#ae6437" : "#da8348", null);
      ctx.restore();
    }
    wing(true);
    shape(feathers.claw, "#ffbd41", ink, 1.5);
    shape(feathers.tail, "#fff6db");
    shape(feathers.body, "#a85835");
    wing(false);
    shape(feathers.bib, "#fffdf0");
    shape(feathers.beak, "#ffbd31");
    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.ellipse(16, -4.3, 2.6, 3.4, 0, 0, TAU);
    ctx.fill();
    shape(feathers.brow, ink, ink, 1.1);
    ctx.fillStyle = "white";
    ctx.beginPath();
    ctx.arc(16.9, -5.4, .9, 0, TAU);
    ctx.fill();
    ctx.fillStyle = "#ffb49b";
    ctx.beginPath();
    ctx.ellipse(10, .6, 3.5, 1.8, 0, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  function draw() {
    const top = world.bottom + fieldHeight, p = world.player;
    ctx.clearRect(0, 0, CFG.width, fieldHeight);
    for (const star of backgroundStars) {
      const y = (star.y + (world.bottom + 600) * 0.23) % (fieldHeight + 35) - 17;
      sparkle(star.x, y, star.r, star.color);
    }
    for (const c of world.clouds) {
      const y = top - c.y;
      if (c.id < world.clearedThrough || y < -50 || y > fieldHeight + 30) continue;
      const age = c.id === world.clearedThrough ? world.time - world.lastLandingTime : 0;
      const fade = clamp((age - CFG.contactTime) / CFG.cloudFade, 0, 1);
      if (fade === 1) continue;
      ctx.globalAlpha = 1 - fade;
      const squash = !reduce.matches && age < .2 ? Math.sin(Math.PI * age / .2) : 0;
      const w = c.w * 1.135 * (1 + .048 * squash);
      const h = Math.max(w * .325, 35) * (1 - .15 * squash);
      if (cloudArt.naturalWidth) {
        ctx.drawImage(cloudArt, c.x - w / 2, y - h * .39, w, h);
      } else {
        ctx.fillStyle = "white";
        ctx.beginPath();
        ctx.roundRect(c.x - c.w / 2, y, c.w, 23, 11);
        ctx.fill();
      }
      if (world.driftTime && c.amplitude && c.id > world.clearedThrough) driftMarks(c.x, y + h * .16, w);
    }
    ctx.globalAlpha = 1;
    for (const eagle of world.eagles) {
      if (world.eagleTime || eagle.warned) drawEagle(eagle, top);
    }
    for (const b of dust) {
      const t = world.time - b.start;
      ctx.globalAlpha = Math.max(0, 1 - t / b.life);
      sparkle(b.x + t * b.vx, top - b.y - b.vy * t + 180 * t * t, b.r, b.color);
    }
    ctx.globalAlpha = 1;

    const m = MICE[selected];
    if (m.img.naturalWidth) {
      const s = CFG.mouseWidth / m.img.naturalWidth;
      const stretch = reduce.matches ? 0 : p.rest > 0 ? -.12 : .047 * (p.vy / CFG.jump);
      ctx.save();
      ctx.translate(p.x, top - p.y);
      // 原图朝左，以脚底为中心左右镜像，转身不改变碰撞位置。
      ctx.scale(-p.facing * s * (1 - stretch * .65), s * (1 + stretch));
      ctx.drawImage(m.img, -m.fx, -m.fy);
      ctx.restore();
    }
  }

  function bounce(c) {
    if (!reduce.matches) {
      const p = world.player;
      dust = dust.filter(b => world.time - b.start < b.life);
      for (let i = 0; i < 8; i++) {
        const sign = i % 2 ? -1 : 1;
        dust.push({ x: p.x + sign * 10, y: p.y, vx: sign * (44 + Math.random() * 105),
          vy: 45 + Math.random() * 115, start: world.time, life: .3 + Math.random() * .24,
          r: 4 + Math.random() * 6, color: i % 3 ? "#fff" : "#ffbf26" });
      }
    }
    const freq = [392, 440, 523, 587, 659][c.id % 5];
    note(freq * .8, freq * 1.36, .145, 0, .045);
  }

  function announce(text, danger = false) {
    const sign = $("milestone");
    sign.textContent = text;
    sign.classList.toggle("danger", danger);
    sign.classList.remove("show");
    void sign.offsetWidth;
    sign.classList.add("show");
  }

  function updateScore() {
    const height = meters(world.player.y), high = meters(world.peak);
    const pace = world.pace.toFixed(2) + "×";
    if ($("pace").textContent !== pace) $("pace").textContent = pace;
    for (const e of world.eagles) {
      const mark = meters(e.y);
      if (e.warned && !e.passed && high >= mark + 2) {
        e.passed = true;
        if ($("milestone").classList.contains("danger")) $("milestone").classList.remove("show");
      }
      if (!e.warned && high >= mark - CFG.eagleWarning && high < mark) {
        e.warned = true;
        announce(mark + " m 有老鹰，往" + (e.left ? "右" : "左") + "躲！", true);
        note(660, 520, .13);
        note(660, 520, .13, .13);
      }
    }
    if ($("height").value !== String(height)) $("height").value = String(height);
    if (high > best) {
      best = high;
      $("best").textContent = best;
    }
    if (high >= nextMark) {
      announce("飞越 " + nextMark + " m！");
      nextMark += 100;
      note(784, 784, .18);
      note(1047, 1047, .28, .12);
      save(CFG.bestKey, best);
    }
  }

  function direction() {
    let left = keys.has("ArrowLeft") || keys.has("KeyA");
    let right = keys.has("ArrowRight") || keys.has("KeyD");
    for (const dir of presses.values()) {
      if (dir === -1) left = true;
      if (dir === 1) right = true;
    }
    $("left").classList.toggle("on", left);
    $("right").classList.toggle("on", right);
    return Number(right) - Number(left);
  }
  function resetInputs() { keys.clear(); presses.clear(); direction(); }

  // 固定时间步保证不同刷新率下相同的重力、落点和加速过程。
  function loop(now) {
    if (mode !== "playing") return;
    const dir = direction();
    remainder += Math.min(CFG.maxDelta, (now - lastTime) / 1000);
    lastTime = now;
    while (remainder >= CFG.step) {
      const hit = world.step(dir, CFG.step);
      if (hit) bounce(hit);
      remainder -= CFG.step;
      if (world.finished) break;
    }
    updateScore();
    draw();
    if (world.finished) openPanel("over");
    else frame = requestAnimationFrame(loop);
  }

  function setMode(next) {
    mode = next;
    game.dataset.mode = next;
    const home = next === "home" || next === "help";
    $("home").hidden = !home;
    stage.hidden = home;
    $("info").hidden = !home;
    $("pauseBtn").hidden = home;
    document.querySelector(".height").hidden = home;
    resetInputs();
    cancelAnimationFrame(frame);
  }
  function play(fresh) {
    if (panel.open) panel.close();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    unlockSound();
    if (fresh) {
      oldBest = best;
      world = new JumpWorld(fieldHeight);
      dust = [];
      nextMark = 100;
      $("milestone").classList.remove("show");
      backgroundStars = Array.from({ length: 23 }, (_, i) => ({
        x: Math.random() * CFG.width, y: Math.random() * fieldHeight,
        r: Math.random() * 6 + 3, color: i % 5 ? "#ffffffac" : "#ffce53ed"
      }));
      note(423, 712, .2);
      updateScore();
    }
    setMode("playing");
    lastTime = performance.now();
    remainder = 0;
    draw();
    frame = requestAnimationFrame(loop);
  }

  function home() {
    if (panel.open) panel.close();
    world = null;
    setMode("home");
  }

  function openPanel(next) {
    if (panel.open) return;
    const help = next === "help", over = next === "over";
    if (!help && mode !== "playing") return;
    setMode(next);
    $("close").hidden = !help;
    $("how").hidden = !help;
    $("stats").hidden = help;
    $("message").hidden = help;
    $("back").hidden = help;
    if (!help) {
      save(CFG.bestKey, best);
      $("score").textContent = meters(world.peak);
      $("record").textContent = best;
    }
    if (help) {
      $("panelTitle").textContent = "怎么玩？";
      $("action").textContent = "知道啦";
    } else if (over) {
      $("panelTitle").textContent = world.caught ? "撞到老鹰啦！" : best > oldBest ? "新纪录！" : "这次飞得真高！";
      $("message").textContent = world.caught
        ? (best > oldBest ? "刷新纪录了！" : "") + "下次绕开橙色航线吧。"
        : best > oldBest ? "又离星星近了一点！" : "云朵打了个盹，再跳一次吧！";
      $("action").innerHTML = icon("again") + "再玩一次";
      note(523, 440, .2);
      note(392, 310, .33, .16);
    } else {
      $("panelTitle").textContent = "游戏暂停";
      $("message").textContent = "歇一歇，云朵在等你。";
      $("action").innerHTML = icon("play") + "继续游戏";
    }
    panel.showModal();
    $("action").focus({ preventScroll: true });
  }

  $("start").onclick = () => play(true);
  $("info").onclick = () => openPanel("help");
  $("pauseBtn").onclick = () => openPanel("paused");
  // 快速滑动换向后，部分触屏浏览器会省略下一次 click。抬指时也可暂停。
  $("pauseBtn").addEventListener("pointerup", event => {
    if (event.pointerType === "touch" && mode === "playing") openPanel("paused");
  });
  $("action").onclick = () => mode === "help" ? home() : play(mode === "over");
  $("close").onclick = $("back").onclick = home;
  panel.addEventListener("cancel", event => {
    event.preventDefault();
    if (mode === "paused") play(false);
    else home();
  });

  window.addEventListener("keydown", event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const code = event.code;
    if (code in keyDirs) {
      if (mode === "playing") {
        event.preventDefault();
        keys.add(code);
      } else if (mode === "home" && !event.repeat) {
        event.preventDefault();
        pick((selected + keyDirs[code] + MICE.length) % MICE.length);
        if (roster.contains(document.activeElement)) MICE[selected].button.focus();
      }
      return;
    }
    if (event.repeat) return;
    if (mode === "playing" && (code === "Escape" || code === "KeyP")) {
      event.preventDefault();
      openPanel("paused");
    } else if (mode === "paused" && code === "KeyP") {
      play(false);
    } else if (mode === "home" && (code === "Enter" || code === "Space") &&
        !(document.activeElement instanceof HTMLButtonElement)) {
      event.preventDefault();
      play(true);
    }
  });
  window.addEventListener("keyup", event => keys.delete(event.code));

  function pointerDir(event) { return event.clientX < game.clientWidth / 2 ? -1 : 1; }
  stage.addEventListener("pointerdown", event => {
    if (mode !== "playing" || event.button !== 0) return;
    event.preventDefault();
    stage.setPointerCapture(event.pointerId);
    presses.set(event.pointerId, pointerDir(event));
  });
  stage.addEventListener("pointermove", event => {
    if (presses.has(event.pointerId)) presses.set(event.pointerId, pointerDir(event));
  });
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) {
    stage.addEventListener(name, e => presses.delete(e.pointerId));
  }
  stage.addEventListener("contextmenu", e => e.preventDefault());
  function autoPause() {
    if (mode === "playing") openPanel("paused");
    resetInputs();
  }
  window.addEventListener("blur", autoPause);
  window.addEventListener("pagehide", () => save(CFG.bestKey, best));
  document.addEventListener("visibilitychange", () => { if (document.hidden) autoPause(); });
})();
