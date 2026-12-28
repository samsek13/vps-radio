/* JAM 黄金五灵浴殿 · 给猪猪侠洗澡游戏引擎 (参考 pipo.game/muddy-pet-wash#play，100% 前端娱乐零音频干扰) */
(function (root) {
  "use strict";

  const STORAGE_KEY = "jam_pigwash_v1";
  const SPOTLESS_THRESHOLD = 98.5;
  const TANK_CAPACITY = 100;
  const TANK_REFILL_RATE = 34;
  const BUBBLE_MILESTONES = [20, 40, 60, 80];

  const EDITIONS = {
    classic: {
      id: "classic",
      name: "经典红侠",
      title: "经典红侠 · 猪猪侠",
      tag: "75秒 · 均衡泥浴",
      duration: 75,
      spookThresh: 0.48,
      cakedChance: 0.25,
      mudWeight: 1.0,
      desc: "泥坑打滚归来的经典红侠！脚靴、胸徽与背后披风粘了裂纹硬泥，注意别用高压水柱冲脸！",
      suitMain: "#cf1525",
      suitDark: "#820913",
      suitHi: "#ff4f5e",
      trim: "#ffe033",
      cape: "#b91c1c",
      goldTrim: false,
    },
    kungfu: {
      id: "kungfu",
      name: "功夫萌猪",
      title: "功夫萌猪 · 敏速挑战",
      tag: "65秒 · 极敏防惊",
      duration: 65,
      spookThresh: 0.30,
      cakedChance: 0.32,
      mudWeight: 1.15,
      desc: "节奏超快的功夫萌猪！65 秒极速挑战，面部更怕高压 JET 冲水，练就黄金水刀精准度！",
      suitMain: "#e11d48",
      suitDark: "#881337",
      suitHi: "#fb7185",
      trim: "#fde047",
      cape: "#f59e0b",
      goldTrim: false,
    },
    golden: {
      id: "golden",
      name: "黄金五灵神",
      title: "黄金五灵神 · 重泥终战",
      tag: "95秒 · 重度硬泥",
      duration: 95,
      spookThresh: 0.44,
      cakedChance: 0.50,
      mudWeight: 1.3,
      desc: "身披 24K 黄金五灵战甲的猪猪侠！全身布满厚重浅色裂纹硬泥，360° 翻面洗净后闪耀超神金光！",
      suitMain: "#d97706",
      suitDark: "#78350f",
      suitHi: "#fde047",
      trim: "#ffffff",
      cape: "#ffd700",
      goldTrim: true,
    },
  };
  const EDITION_ORDER = ["classic", "kungfu", "golden"];

  const NOZZLES = {
    fan: {
      id: "fan",
      name: "FAN 扇形柔雾",
      drainRate: 11,
      softPower: 1.85,
      cakedPower: 0.02,
      screenRadiusRatio: 0.145,
      spooksFace: false,
    },
    jet: {
      id: "jet",
      name: "JET 高压水柱",
      drainRate: 26,
      softPower: 3.4,
      cakedPower: 1.65,
      screenRadiusRatio: 0.056,
      spooksFace: true,
    },
  };

  const THANKS_QUOTES = [
    "哇塞！！本侠现在闪闪发光，比黄金超级棒棒糖还亮！！",
    "聪明勇敢有力气，洗完澡澡香喷喷！降龙十巴掌点赞！！",
    "五灵威力全开！！身上连一粒泥巴都没有了，太爽啦！！",
    "谢谢你这么温柔给本侠搓澡，下回我还敢去泥坑打滚！！",
  ];

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function makeRng(seed) {
    let s = (seed >>> 0) || 20261205;
    return function () {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /* ================= 3D 几何体与泥巴表面单元构建 ================= */
  const BODY_PARTS = {
    head:  { cx: 0,     cy: -0.78, cz: 0.0,   rx: 0.88, ry: 0.80, rz: 0.84, samples: 210, cakedBias: 0.55 },
    torso: { cx: 0,     cy: 0.44,  cz: 0.0,   rx: 0.72, ry: 0.70, rz: 0.65, samples: 155, cakedBias: 0.85 },
    cape:  { cx: 0,     cy: 0.54,  cz: -0.58, rx: 0.54, ry: 0.64, rz: 0.14, samples: 44,  cakedBias: 1.15 },
    armL:  { cx: -0.84, cy: 0.34,  cz: 0.04,  rx: 0.22, ry: 0.42, rz: 0.22, samples: 32,  cakedBias: 0.90 },
    armR:  { cx: 0.84,  cy: 0.14,  cz: 0.14,  rx: 0.22, ry: 0.43, rz: 0.22, samples: 32,  cakedBias: 0.90 },
    bootL: { cx: -0.33, cy: 1.24,  cz: 0.08,  rx: 0.26, ry: 0.30, rz: 0.32, samples: 36,  cakedBias: 1.65 },
    bootR: { cx: 0.33,  cy: 1.24,  cz: 0.08,  rx: 0.26, ry: 0.30, rz: 0.32, samples: 36,  cakedBias: 1.65 },
  };

  function isFaceSurfaceNormal(partName, nx, ny, nz) {
    if (partName !== "head") return false;
    // 正脸区域（眼、大猪鼻、双颊）与双耳侧面敏感区域
    if (nz > 0.40 && ny > -0.32 && ny < 0.52 && Math.abs(nx) < 0.78) return true;
    if (Math.abs(nx) > 0.76 && ny > -0.34 && ny < 0.16 && nz > -0.18) return true;
    return false;
  }

  function createSurfaceCells(editionId, seed) {
    const ed = EDITIONS[editionId] || EDITIONS.classic;
    const rng = makeRng(seed || 98765);
    const cells = [];
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));

    for (const [partName, p] of Object.entries(BODY_PARTS)) {
      const n = p.samples;
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n;
        const ny = 1 - 2 * t;
        const rPlane = Math.sqrt(Math.max(0, 1 - ny * ny));
        const theta = goldenAngle * i + (rng() - 0.5) * 0.16;
        const nx = Math.cos(theta) * rPlane;
        const nz = Math.sin(theta) * rPlane;

        if (partName === "cape" && nz > 0.18) continue;

        const lx = p.cx + nx * p.rx;
        const ly = p.cy + ny * p.ry;
        const lz = p.cz + nz * p.rz;
        const isFace = isFaceSurfaceNormal(partName, nx, ny, nz);

        // 眼鼻正中央留出呼吸感，让猪猪侠可爱表情立即可辨，脸颊/额头沾着泥斑
        const nearEyesOrNose = partName === "head" && nz > 0.65 && Math.abs(nx) < 0.36 && ny > -0.20 && ny < 0.22;

        // 保证面部敏感区绝不生成需要 JET 才能洗的硬泥，确保无惊吓 3 星绝对公平可达
        const cakedProb = isFace ? 0 : clamp(ed.cakedChance * p.cakedBias, 0, 0.78);
        const roll = rng();
        let mud = 0;
        let caked = 0;

        if (roll < cakedProb) {
          caked = 0.74 + rng() * 0.26;
          mud = 0.24 + rng() * 0.32;
        } else if (nearEyesOrNose ? (rng() < 0.25) : (isFace ? (rng() < 0.44) : (rng() < 0.72))) {
          mud = 0.62 + rng() * 0.38;
        }

        if (mud <= 0 && caked <= 0) continue;

        const initDirt = mud + caked * 1.45;
        cells.push({
          id: cells.length,
          part: partName,
          lx, ly, lz,
          nx, ny, nz,
          isFace,
          mud,
          caked,
          wet: 0,
          foam: 0,
          initDirt,
          radius: isFace ? (0.11 + rng() * 0.03) : (partName === "head" || partName === "torso" ? (0.145 + rng() * 0.04) : (0.12 + rng() * 0.035)),
          seed: (rng() * 1e6) | 0,
          sx: 0,
          sy: 0,
          sz: 0,
          snz: 0,
          sr: 0,
          visible: false,
        });
      }
    }
    return cells;
  }

  function rotateVec3(x, y, z, yaw, pitch) {
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const x1 = x * cy + z * sy;
    const z1 = -x * sy + z * cy;
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const y2 = y * cp - z1 * sp;
    const z2 = y * sp + z1 * cp;
    return { x: x1, y: y2, z: z2 };
  }

  function computeCleanPercent(cells) {
    if (!cells || !cells.length) return 100;
    let totalInit = 0;
    let totalRem = 0;
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      totalInit += c.initDirt;
      totalRem += c.mud + c.caked * 1.45;
    }
    if (totalInit <= 0) return 100;
    const pct = clamp((1 - totalRem / totalInit) * 100, 0, 100);
    return pct >= SPOTLESS_THRESHOLD ? 100 : pct;
  }

  function computeStarRating(mode, spooks, timeLeft, duration) {
    if (spooks === 0) {
      if (mode === "relax") return 3;
      return timeLeft >= Math.max(4, duration * 0.06) ? 3 : 2;
    }
    if (spooks === 1) return 2;
    return 1;
  }

  function createGameState(opts) {
    const editionId = EDITIONS[opts && opts.editionId] ? opts.editionId : "classic";
    const mode = (opts && opts.mode === "relax") ? "relax" : "rush";
    const ed = EDITIONS[editionId];
    const seed = (opts && opts.seed) || ((Date.now() ^ 0x5f3759df) >>> 0);
    const cells = createSurfaceCells(editionId, seed);
    return {
      phase: (opts && opts.autoStart) ? "playing" : "ready", // ready | playing | won | lost
      lossReason: "",
      editionId,
      mode,
      nozzle: "fan",
      water: TANK_CAPACITY,
      hearts: 3,
      maxHearts: 3,
      timeLeft: ed.duration,
      duration: ed.duration,
      elapsed: 0,
      cleanPct: 0,
      mudScore: 0,
      bubbleScore: 0,
      timeBonus: 0,
      gentleBonus: 0,
      spookPenalty: 0,
      totalScore: 0,
      stars: 0,
      spooks: 0,
      spookMeter: 0,
      spookCooldown: 0,
      spookAnimTimer: 0,
      streakTimer: 0,
      streakMissTimer: 0,
      streakMult: 1.0,
      bubblesPopped: 0,
      milestonesSpawned: {},
      bubbles: [],
      yaw: -0.18,
      pitch: 0.06,
      yawVel: 0,
      pitchVel: 0,
      pushX: 0,
      pushY: 0,
      sprayingAirTimer: 0,
      cakedFanHintTimer: 0,
      cells,
    };
  }

  function stepWashSimulation(state, input, dtRaw) {
    const dt = clamp(dtRaw || 0, 0, 0.08);
    if (!state || state.phase !== "playing" || dt <= 0) {
      return { events: [] };
    }

    const events = [];
    const ed = EDITIONS[state.editionId] || EDITIONS.classic;
    const noz = NOZZLES[state.nozzle] || NOZZLES.fan;
    state.elapsed += dt;
    if (state.spookCooldown > 0) state.spookCooldown = Math.max(0, state.spookCooldown - dt);
    if (state.spookAnimTimer > 0) state.spookAnimTimer = Math.max(0, state.spookAnimTimer - dt);
    if (state.cakedFanHintTimer > 0) state.cakedFanHintTimer = Math.max(0, state.cakedFanHintTimer - dt);

    // 1. 计时器倒计时 (Rush 模式)
    if (state.mode === "rush") {
      state.timeLeft = Math.max(0, state.timeLeft - dt);
      if (state.timeLeft <= 0) {
        state.cleanPct = computeCleanPercent(state.cells);
        if (state.cleanPct < SPOTLESS_THRESHOLD) {
          state.phase = "lost";
          state.lossReason = "timeout";
          events.push({ type: "lost", reason: "timeout" });
          return { events };
        }
      }
    }

    // 2. 水箱消耗与松手自动回充
    const wantsSpray = !!(input && input.spraying);
    let effectiveSpraying = false;
    if (wantsSpray && state.water > 0.05) {
      state.water = Math.max(0, state.water - noz.drainRate * dt);
      effectiveSpraying = true;
      if (state.water <= 0.05) {
        events.push({ type: "tank_empty" });
      }
    } else if (!wantsSpray) {
      state.water = Math.min(TANK_CAPACITY, state.water + TANK_REFILL_RATE * dt);
    }

    // 3. 喷水命中与清污 / 泡泡 / 惊吓判定
    let removedTotal = 0;
    let hitAnyBody = false;
    let hitFace = false;
    let hitCakedWithFan = false;
    const aimX = input && typeof input.aimX === "number" ? input.aimX : 0;
    const aimY = input && typeof input.aimY === "number" ? input.aimY : 0;
    const hitR = (input && typeof input.hitRadius === "number" && input.hitRadius > 0)
      ? input.hitRadius
      : (noz.id === "jet" ? 24 : 62);

    if (effectiveSpraying) {
      // 检查是否击中漂浮的黄金泡泡
      for (let i = state.bubbles.length - 1; i >= 0; i--) {
        const b = state.bubbles[i];
        const distB = Math.hypot(b.x - aimX, b.y - aimY);
        if (distB <= b.r + hitR * 0.72) {
          state.bubbles.splice(i, 1);
          state.bubblesPopped++;
          state.bubbleScore += 250;
          if (state.mode === "rush") {
            state.timeLeft = Math.min(state.duration + 30, state.timeLeft + 3);
          }
          events.push({ type: "bubble_pop", x: b.x, y: b.y, bonusSec: state.mode === "rush" ? 3 : 0 });
        }
      }

      const cells = state.cells;
      for (let i = 0; i < cells.length; i++) {
        const c = cells[i];
        if (!c.visible || c.snz < 0.02) continue;
        const d = Math.hypot(c.sx - aimX, c.sy - aimY);
        const effR = hitR + c.sr * 0.6;
        if (d > effR) continue;

        hitAnyBody = true;
        if (c.isFace) hitFace = true;

        const falloff = clamp(1 - d / effR, 0.25, 1) * clamp(0.45 + c.snz * 0.7, 0.35, 1.1);
        c.wet = Math.min(1, c.wet + dt * 2.4 * falloff);

        let removedCell = 0;
        if (c.caked > 0) {
          if (noz.id === "fan" && c.caked > 0.3 && d <= Math.max(24, hitR * 0.75)) {
            hitCakedWithFan = true;
          }
          const deltaCaked = Math.min(c.caked, noz.cakedPower * falloff * dt);
          c.caked -= deltaCaked;
          removedCell += deltaCaked * 1.45;
          if (noz.id === "jet" && deltaCaked > 0.01) {
            events.push({ type: "chip", x: c.sx, y: c.sy });
          }
        }
        if (c.mud > 0) {
          // 浅色硬泥结壳会牢牢罩住底层软泥，需先用高压 JET 震碎硬壳
          const shield = c.caked > 0.22 ? 0 : 1.0;
          const deltaMud = Math.min(c.mud, noz.softPower * shield * falloff * dt);
          c.mud -= deltaMud;
          removedCell += deltaMud;
        }
        if (removedCell > 0.001) {
          c.foam = Math.min(1, c.foam + dt * 2.8 * falloff);
          removedTotal += removedCell;
        }
      }

      if (!hitAnyBody) {
        state.sprayingAirTimer += dt;
        if (state.sprayingAirTimer > 1.2) {
          state.sprayingAirTimer = 0;
          events.push({ type: "spray_air" });
        }
      } else {
        state.sprayingAirTimer = 0;
      }

      if (hitCakedWithFan && state.cakedFanHintTimer <= 0) {
        state.cakedFanHintTimer = 4.0;
        events.push({ type: "caked_needs_jet" });
      }
    }

    // 泡沫自然消散
    for (let i = 0; i < state.cells.length; i++) {
      const c = state.cells[i];
      if (c.foam > 0) c.foam = Math.max(0, c.foam - dt * 1.25);
    }

    // 4. 连击倍率 (4秒 x1.5, 9秒 x2.0) — 阈值按 dt 归一化，兼容 60Hz/120Hz
    if (removedTotal > 0.12 * dt) {
      state.streakTimer += dt;
      state.streakMissTimer = 0;
      const prevMult = state.streakMult;
      state.streakMult = state.streakTimer >= 9 ? 2.0 : (state.streakTimer >= 4 ? 1.5 : 1.0);
      if (state.streakMult > prevMult) {
        events.push({ type: "streak_up", mult: state.streakMult });
      }
      state.mudScore += removedTotal * 22 * ed.mudWeight * state.streakMult;
    } else if (effectiveSpraying && !hitAnyBody) {
      state.streakMissTimer += dt;
      if (state.streakMissTimer > 0.7) {
        state.streakTimer = 0;
        state.streakMult = 1.0;
      }
    } else {
      state.streakMissTimer += dt;
      if (state.streakMissTimer > 1.5) {
        state.streakTimer = 0;
        state.streakMult = 1.0;
      }
    }

    // 5. 高压 JET 冲脸惊吓判定
    if (effectiveSpraying && noz.spooksFace && hitFace && state.spookCooldown <= 0) {
      state.spookMeter += dt / ed.spookThresh;
      if (state.spookMeter > 0.28) {
        events.push({ type: "face_warning", level: state.spookMeter });
      }
      if (state.spookMeter >= 1.0) {
        state.spookMeter = 0;
        state.spooks++;
        state.spookCooldown = 1.7;
        state.spookAnimTimer = 0.95;
        state.streakTimer = 0;
        state.streakMult = 1.0;
        state.spookPenalty += 200;
        if (state.mode === "rush") {
          state.hearts = Math.max(0, state.hearts - 1);
        }
        events.push({ type: "spooked", hearts: state.hearts, spooks: state.spooks });
        if (state.mode === "rush" && state.hearts <= 0) {
          state.phase = "lost";
          state.lossReason = "spooked";
          events.push({ type: "lost", reason: "spooked" });
          return { events };
        }
      }
    } else {
      state.spookMeter = Math.max(0, state.spookMeter - dt * 0.9);
    }

    // 6. 洁净度 & 黄金泡泡里程碑 & 100% 胜利
    const nextPct = computeCleanPercent(state.cells);
    state.cleanPct = nextPct;

    for (let i = 0; i < BUBBLE_MILESTONES.length; i++) {
      const m = BUBBLE_MILESTONES[i];
      if (nextPct >= m && !state.milestonesSpawned[m]) {
        state.milestonesSpawned[m] = true;
        events.push({ type: "spawn_bubble", milestone: m });
      }
    }

    if (nextPct >= 100) {
      for (let i = 0; i < state.cells.length; i++) {
        state.cells[i].mud = 0;
        state.cells[i].caked = 0;
      }
      state.phase = "won";
      state.timeBonus = state.mode === "rush" ? Math.round(state.timeLeft) * 40 : 0;
      state.gentleBonus = state.spooks === 0 ? 500 : 0;
      state.totalScore = Math.max(
        100,
        Math.round(state.mudScore + state.bubbleScore + state.timeBonus + state.gentleBonus - state.spookPenalty)
      );
      state.stars = computeStarRating(state.mode, state.spooks, state.timeLeft, state.duration);
      events.push({ type: "won", totalScore: state.totalScore, stars: state.stars });
    }

    return { events, effectiveSpraying, removedTotal, hitAnyBody };
  }

  const exportedApi = {
    EDITIONS,
    EDITION_ORDER,
    NOZZLES,
    TANK_CAPACITY,
    TANK_REFILL_RATE,
    BUBBLE_MILESTONES,
    SPOTLESS_THRESHOLD,
    createSurfaceCells,
    computeCleanPercent,
    computeStarRating,
    createGameState,
    stepWashSimulation,
    rotateVec3,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exportedApi;
  }
  if (typeof document === "undefined") {
    return;
  }

  /* ================= 持久化存档 & 排行榜 ================= */
  function createDefaultSave() {
    return {
      v: 1,
      edition: "classic",
      mode: "rush",
      sound: true,
      radar: false,
      totalWashes: 0,
      bestScore: 0,
      bestStars: { classic: 0, kungfu: 0, golden: 0 },
      leaderboard: [],
    };
  }

  function loadSave() {
    const def = createDefaultSave();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return def;
      const p = JSON.parse(raw);
      return {
        ...def,
        ...p,
        bestStars: { ...def.bestStars, ...(p.bestStars || {}) },
        leaderboard: Array.isArray(p.leaderboard) ? p.leaderboard.slice(0, 12) : [],
      };
    } catch {
      return def;
    }
  }

  let save = loadSave();
  function storeSave() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(save)); } catch {}
  }

  function getBridge() {
    return root.JAM_PALACE_BRIDGE || {
      getState: () => ({ isPlaying: false, isLite: false, trackText: "", srcText: "JAM IMPERIAL RADIO" }),
      togglePlay: () => {},
      ensureFxAudio: () => null,
      showToast: () => {},
      celebrateTier: () => {},
    };
  }

  /* ================= 独立 WebAudio 水枪/泡泡/惊喜音效 ================= */
  let localAc = null;
  let noiseBuf = null;
  let sprayAudio = null;

  function getAc() {
    if (!save.sound) return null;
    try {
      const bridgeAc = getBridge().ensureFxAudio && getBridge().ensureFxAudio();
      const ctx = bridgeAc || localAc || new (window.AudioContext || window.webkitAudioContext)();
      localAc = ctx;
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      if (!noiseBuf) {
        noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 1.5, ctx.sampleRate);
        const d = noiseBuf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      }
      return ctx;
    } catch {
      return null;
    }
  }

  function updateSprayAudio(active, nozzleId) {
    if (!active || !save.sound) {
      if (sprayAudio && localAc) {
        try {
          sprayAudio.g.gain.setTargetAtTime(0.0001, localAc.currentTime, 0.04);
        } catch {}
      }
      return;
    }
    const ctx = getAc();
    if (!ctx || !noiseBuf) return;
    if (!sprayAudio) {
      try {
        const src = ctx.createBufferSource();
        src.buffer = noiseBuf;
        src.loop = true;
        const flt = ctx.createBiquadFilter();
        flt.type = "bandpass";
        flt.frequency.value = 1800;
        flt.Q.value = 0.9;
        const g = ctx.createGain();
        g.gain.value = 0.0001;
        src.connect(flt);
        flt.connect(g);
        g.connect(ctx.destination);
        src.start();
        sprayAudio = { src, flt, g };
      } catch {
        return;
      }
    }
    try {
      const t = ctx.currentTime;
      const isJet = nozzleId === "jet";
      sprayAudio.flt.frequency.setTargetAtTime(isJet ? 3200 : 1550, t, 0.04);
      sprayAudio.flt.Q.setTargetAtTime(isJet ? 1.8 : 0.85, t, 0.04);
      sprayAudio.g.gain.setTargetAtTime(isJet ? 0.085 : 0.052, t, 0.03);
    } catch {}
  }

  function playWashSfx(kind) {
    const ctx = getAc();
    if (!ctx) return;
    try {
      const t = ctx.currentTime + 0.005;
      const tone = (freq0, freq1, dur, vol, type, delay) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = type || "triangle";
        const t0 = t + (delay || 0);
        o.frequency.setValueAtTime(freq0, t0);
        if (freq1) o.frequency.exponentialRampToValueAtTime(freq1, t0 + dur);
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(vol, t0 + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        o.connect(g);
        g.connect(ctx.destination);
        o.start(t0);
        o.stop(t0 + dur + 0.03);
      };

      if (kind === "nozzle") {
        tone(620, 980, 0.09, 0.06, "triangle");
      } else if (kind === "bubble") {
        [880, 1174.66, 1567.98, 2093].forEach((f, i) => tone(f, f * 1.03, 0.18, 0.065, "sine", i * 0.04));
      } else if (kind === "streak") {
        [659.25, 880, 1318.51].forEach((f, i) => tone(f, null, 0.16, 0.055, "triangle", i * 0.045));
      } else if (kind === "spook") {
        tone(760, 260, 0.24, 0.11, "sawtooth", 0);
        tone(520, 190, 0.26, 0.09, "square", 0.07);
      } else if (kind === "clink") {
        tone(280, 180, 0.06, 0.04, "square", 0);
      } else if (kind === "won") {
        [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98].forEach((f, i) =>
          tone(f, f * 1.01, 0.38, 0.075, "triangle", i * 0.065)
        );
      } else if (kind === "lost") {
        [440, 349.23, 293.66, 220].forEach((f, i) =>
          tone(f, f * 0.92, 0.25, 0.07, "sawtooth", i * 0.09)
        );
      }
    } catch {}
  }

  /* ================= DOM 构建（单次注入 #jamWashModal） ================= */
  const modal = document.createElement("div");
  modal.id = "jamWashModal";
  modal.className = "wash-modal";
  modal.hidden = true;
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-label", "黄金五灵浴殿 · 给猪猪侠洗澡");

  modal.innerHTML = `
    <div class="pw-backdrop-glow" aria-hidden="true"></div>
    <header class="pw-topbar">
      <div class="pw-top-left">
        <span class="pw-brand-pill">👑 黄金五灵浴殿 · 洗猪猪侠</span>
        <button type="button" class="pw-radio-chip" id="pwRadioChip" title="点击切换播放/暂停直播电台">
          <span class="pw-radio-dot"></span>
          <span id="pwRadioTitle">JAM 电台同频中</span>
        </button>
      </div>
      <div class="pw-top-right">
        <button type="button" class="pw-tool-btn" id="pwLbBtn" title="查看极速挑战排行榜">🏆 榜单</button>
        <button type="button" class="pw-tool-btn" id="pwSoundBtn" title="开关水枪音效">🔊 音效</button>
        <button type="button" class="pw-close-btn" id="pwCloseBtn" aria-label="退出洗猪游戏">✕</button>
      </div>
    </header>

    <main class="pw-arena" id="pwArena">
      <canvas class="pw-canvas" id="pwCanvas"></canvas>

      <div class="pw-play-hud" id="pwPlayHud" hidden>
        <div class="pw-hud-card">
          <div class="pw-clean-box">
            <div class="pw-clean-head">
              <span id="pwEdHudName">经典红侠</span>
              <b id="pwCleanPct">0.0%</b>
            </div>
            <div class="pw-clean-bar"><div class="pw-clean-fill" id="pwCleanFill"></div></div>
          </div>
          <span class="pw-streak-badge" id="pwStreakBadge" hidden>🔥 x1.5</span>
        </div>

        <div class="pw-hud-card">
          <div class="pw-stat-stack">
            <div class="pw-stat-pill timer" id="pwTimerPill">
              <small>倒计时</small>
              <b id="pwTimerVal">75s</b>
            </div>
            <div class="pw-stat-pill">
              <small>当前得分</small>
              <b id="pwScoreVal">0</b>
            </div>
            <div class="pw-hearts" id="pwHearts" title="高压 JET 冲脸受惊会掉心">
              <span class="pw-heart">❤️</span>
              <span class="pw-heart">❤️</span>
              <span class="pw-heart">❤️</span>
            </div>
          </div>
          <button type="button" class="pw-tool-btn" id="pwRestartBtn" title="重新选择或重开本局">↺ 重选</button>
        </div>
      </div>

      <div class="pw-alert-toast" id="pwAlertToast"></div>

      <div class="pw-controls-bar" id="pwControlsBar" hidden>
        <div class="pw-tank-panel" id="pwTankPanel">
          <div class="pw-tank-head">
            <span>💧 水箱储量</span>
            <b id="pwWaterVal">100 L</b>
          </div>
          <div class="pw-tank-bar"><div class="pw-tank-fill" id="pwWaterFill"></div></div>
          <div class="pw-tank-sub">松手自动补水 · 勿空喷空气</div>
        </div>

        <div class="pw-nozzle-panel">
          <button type="button" class="pw-nozzle-btn active fan" id="pwFanBtn" title="FAN 扇形柔雾 (快捷键 Space)">
            <strong>💦 FAN 柔雾</strong>
            <span>洗软泥 · 护脸安全</span>
          </button>
          <button type="button" class="pw-nozzle-btn jet" id="pwJetBtn" title="JET 高压水柱 (快捷键 Space)">
            <strong>⚡ JET 高压</strong>
            <span>破硬泥 · 勿冲眼睛</span>
          </button>
          <button type="button" class="pw-radar-btn" id="pwRadarBtn" title="高亮提示残留泥巴位置">✨ 寻污</button>
        </div>

        <div class="pw-touch-mode-panel" id="pwTouchModePanel">
          <button type="button" class="pw-touch-mode-btn" id="pwTouchModeBtn" title="一键切换触摸模式：喷水模式 / 360°旋转模式">
            <span id="pwTouchModeMain">💦 当前：喷水模式</span>
            <span class="pw-touch-mode-sub" id="pwTouchModeSub">长按+滑动喷水 · 点我切旋转</span>
          </button>
          <button type="button" class="pw-quick-flip-btn" id="pwQuickFlipBtn" title="一键翻面看背后/回正">🔄 翻面</button>
        </div>

        <div class="pw-turn-panel" aria-label="360度旋转猪猪侠">
          <button type="button" class="pw-turn-btn" data-turn="left" title="向左转 (A)">◀</button>
          <button type="button" class="pw-turn-btn" data-turn="up" title="向上倾斜看肚皮 (W)">▲</button>
          <button type="button" class="pw-turn-btn" data-turn="down" title="向下倾斜看头顶 (S)">▼</button>
          <button type="button" class="pw-turn-btn" data-turn="right" title="向右转 (D)">▶</button>
          <button type="button" class="pw-turn-btn wide" id="pwFlipBtn" title="一键翻面看背后/回正">🔄 翻面</button>
        </div>
      </div>

      <section class="pw-start-card" id="pwStartCard">
        <div class="pw-card-kicker">SPRAY · RINSE · SHINE</div>
        <h2 class="pw-card-title">💦 给猪猪侠洗澡</h2>
        <div class="pw-editions" id="pwEditionList"></div>
        <p class="pw-ed-desc" id="pwEditionDesc"></p>

        <div class="pw-modes">
          <button type="button" class="pw-mode-btn rush active" data-mode="rush">
            <strong>⏱️ 极速挑战 Rush</strong>
            <span>限时 + 3颗红心冲榜</span>
          </button>
          <button type="button" class="pw-mode-btn relax" data-mode="relax">
            <strong>✨ 佛系慢洗 Relax</strong>
            <span>不限时 · 治愈解压</span>
          </button>
        </div>

        <ul class="pw-tips">
          <li>💦 <b>手机可一键切换</b>「喷水模式（长按+滑动喷水）」与「360°旋转（触摸滑动旋转）」；电脑拖背景或按 WASD 转向！</li>
          <li>💎 <b>浅色裂纹是硬泥</b>：FAN 洗不动，按 <b>Space</b> 切换 <b>JET 高压水柱</b>击碎！</li>
          <li>😣 <b>别用 JET 冲眼鼻耳</b>：受惊甩水会断连击扣 200 分并掉红心！用 FAN 洗脸！</li>
          <li>🌟 <b>每洗净 20%</b> 浮现黄金泡泡：冲破得 <b>+250 分</b> 与极速模式 <b>+3 秒</b>！</li>
        </ul>

        <button type="button" class="pw-start-cta" id="pwStartBtn">💦 开始超神搓澡！</button>

        <div class="pw-card-foot">
          <button type="button" class="pw-mini-btn" id="pwCardSoundBtn">🔊 水枪音效：开</button>
          <button type="button" class="pw-mini-btn" id="pwCardLbBtn">🏆 冲榜记录</button>
        </div>
      </section>

      <div class="pw-result-overlay" id="pwResultOverlay" hidden>
        <div class="pw-result-card">
          <div class="pw-res-stars" id="pwResStars">★★★</div>
          <h3 class="pw-res-title" id="pwResTitle">猪猪侠光彩重生！</h3>
          <p class="pw-res-quote" id="pwResQuote"></p>
          <div class="pw-ba-grid">
            <div class="pw-ba-box">
              <span class="pw-ba-tag">洗前 BEFORE</span>
              <img id="pwBeforeImg" alt="洗前泥巴猪猪侠">
            </div>
            <div class="pw-ba-box">
              <span class="pw-ba-tag">洗后 AFTER</span>
              <img id="pwAfterImg" alt="洗净闪亮猪猪侠">
            </div>
          </div>
          <div class="pw-score-total" id="pwResTotal">0 分</div>
          <div class="pw-score-breakdown" id="pwResBreakdown"></div>
          <div class="pw-res-actions">
            <button type="button" class="pw-res-btn primary" id="pwPlayAgainBtn">💦 再洗一次</button>
            <button type="button" class="pw-res-btn sec" id="pwBackMenuBtn">⚙️ 换形态/模式</button>
          </div>
        </div>
      </div>
    </main>

    <div class="pw-dialog-backdrop" id="pwDialog" hidden>
      <div class="pw-dialog-panel">
        <div class="pw-dialog-head">
          <h3 id="pwDialogTitle">🏆 黄金五灵浴殿 · 极速排行榜</h3>
          <button type="button" class="pw-close-btn" id="pwDialogClose">✕</button>
        </div>
        <div id="pwDialogBody"></div>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  /* ================= 节点引用 ================= */
  const elHudBtn = document.getElementById("washHudBtn");
  const elEntryBtn = document.getElementById("btnOpenWash");
  const elEntrySub = document.getElementById("washHeroSub");
  const elFab = document.getElementById("washFab");
  const elFabBadge = document.getElementById("washFabBadge");

  const pwArena = document.getElementById("pwArena");
  const pwCanvas = document.getElementById("pwCanvas");
  const ctx = pwCanvas.getContext("2d");
  const pwRadioChip = document.getElementById("pwRadioChip");
  const pwRadioTitle = document.getElementById("pwRadioTitle");
  const pwLbBtn = document.getElementById("pwLbBtn");
  const pwSoundBtn = document.getElementById("pwSoundBtn");
  const pwCloseBtn = document.getElementById("pwCloseBtn");

  const pwPlayHud = document.getElementById("pwPlayHud");
  const pwEdHudName = document.getElementById("pwEdHudName");
  const pwCleanPct = document.getElementById("pwCleanPct");
  const pwCleanFill = document.getElementById("pwCleanFill");
  const pwStreakBadge = document.getElementById("pwStreakBadge");
  const pwTimerPill = document.getElementById("pwTimerPill");
  const pwTimerVal = document.getElementById("pwTimerVal");
  const pwScoreVal = document.getElementById("pwScoreVal");
  const pwHearts = document.getElementById("pwHearts");
  const pwRestartBtn = document.getElementById("pwRestartBtn");
  const pwAlertToast = document.getElementById("pwAlertToast");

  const pwControlsBar = document.getElementById("pwControlsBar");
  const pwTankPanel = document.getElementById("pwTankPanel");
  const pwWaterVal = document.getElementById("pwWaterVal");
  const pwWaterFill = document.getElementById("pwWaterFill");
  const pwFanBtn = document.getElementById("pwFanBtn");
  const pwJetBtn = document.getElementById("pwJetBtn");
  const pwRadarBtn = document.getElementById("pwRadarBtn");
  const pwFlipBtn = document.getElementById("pwFlipBtn");
  const pwTouchModeBtn = document.getElementById("pwTouchModeBtn");
  const pwTouchModeMain = document.getElementById("pwTouchModeMain");
  const pwTouchModeSub = document.getElementById("pwTouchModeSub");
  const pwQuickFlipBtn = document.getElementById("pwQuickFlipBtn");

  const pwStartCard = document.getElementById("pwStartCard");
  const pwEditionList = document.getElementById("pwEditionList");
  const pwEditionDesc = document.getElementById("pwEditionDesc");
  const pwStartBtn = document.getElementById("pwStartBtn");
  const pwCardSoundBtn = document.getElementById("pwCardSoundBtn");
  const pwCardLbBtn = document.getElementById("pwCardLbBtn");

  const pwResultOverlay = document.getElementById("pwResultOverlay");
  const pwResStars = document.getElementById("pwResStars");
  const pwResTitle = document.getElementById("pwResTitle");
  const pwResQuote = document.getElementById("pwResQuote");
  const pwBeforeImg = document.getElementById("pwBeforeImg");
  const pwAfterImg = document.getElementById("pwAfterImg");
  const pwResTotal = document.getElementById("pwResTotal");
  const pwResBreakdown = document.getElementById("pwResBreakdown");
  const pwPlayAgainBtn = document.getElementById("pwPlayAgainBtn");
  const pwBackMenuBtn = document.getElementById("pwBackMenuBtn");

  const pwDialog = document.getElementById("pwDialog");
  const pwDialogBody = document.getElementById("pwDialogBody");
  const pwDialogClose = document.getElementById("pwDialogClose");

  let isOpen = false;
  let rafId = 0;
  let lastT = 0;
  let viewW = 800;
  let viewH = 600;
  let dpr = 1;

  let game = createGameState({ editionId: save.edition, mode: save.mode, autoStart: false });
  let beforeSnapUrl = "";
  let particles = [];
  let drips = [];
  let alertTimer = null;
  let touchMode = "spray"; // "spray" | "rotate"
  let lastPointerType = "mouse";

  const pointer = {
    active: false,
    mode: "none", // "spray" | "orbit"
    id: null,
    x: 400,
    y: 300,
    lastX: 400,
    lastY: 300,
  };
  const heldKeys = new Set();
  const heldTurns = new Set();

  function showGameAlert(msg, warn) {
    if (!pwAlertToast) return;
    pwAlertToast.textContent = msg;
    pwAlertToast.classList.toggle("warn", !!warn);
    pwAlertToast.classList.add("show");
    clearTimeout(alertTimer);
    alertTimer = setTimeout(() => pwAlertToast.classList.remove("show"), 2000);
  }

  /* ================= 入口与统计同步 ================= */
  function syncEntryStats() {
    if (elHudBtn) {
      elHudBtn.textContent = save.totalWashes > 0 ? `💦 洗猪 ×${save.totalWashes}` : "💦 洗猪猪侠";
    }
    if (elFabBadge) {
      elFabBadge.textContent = save.bestScore > 0 ? `${save.bestScore}` : "超神";
    }
    if (elEntrySub) {
      const totalStars = (save.bestStars.classic || 0) + (save.bestStars.kungfu || 0) + (save.bestStars.golden || 0);
      elEntrySub.textContent = save.totalWashes > 0
        ? `已助猪猪侠焕新 ${save.totalWashes} 次 · 累计 ${totalStars}/9★ · 最高 ${save.bestScore} 分 · 按 W 立刻冲水！`
        : "360°悬浮高压洗猪猪侠 · 软泥/裂纹硬泥/黄金泡泡/洗前洗后照 · 按 W 开洗！";
    }
  }

  /* ================= 粒子 / 水滴生成 ================= */
  function spawnSplashParticles(x, y, nozzleId, kind) {
    const isLite = !!getBridge().getState().isLite;
    const cap = isLite ? 140 : 320;
    const count = kind === "bubble" ? (isLite ? 12 : 28) : (kind === "chip" ? (isLite ? 2 : 5) : (nozzleId === "jet" ? (isLite ? 2 : 5) : (isLite ? 1 : 3)));
    for (let i = 0; i < count; i++) {
      if (particles.length > cap) particles.shift();
      const ang = Math.random() * Math.PI * 2;
      const spd = kind === "bubble" ? (110 + Math.random() * 240) : (kind === "chip" ? (90 + Math.random() * 190) : (65 + Math.random() * 165));
      const color = kind === "bubble"
        ? (i % 2 === 0 ? "#ffd700" : "#fff8b8")
        : (kind === "chip"
          ? (i % 2 === 0 ? "#d9c29c" : "#8c6943")
          : (nozzleId === "jet" ? (i % 3 === 0 ? "#fff" : "#7eeeff") : "rgba(215, 248, 255, 0.85)"));
      particles.push({
        x, y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - (kind === "chip" ? 80 : 40),
        r: kind === "chip" ? (2.5 + Math.random() * 3.5) : (1.8 + Math.random() * 3.2),
        color,
        life: kind === "bubble" ? 0.75 : (0.32 + Math.random() * 0.34),
        maxLife: 0.75,
        grav: kind === "chip" ? 420 : 210,
      });
    }
  }

  function spawnGoldenBubble(milestone) {
    const cx = viewW * (0.28 + Math.random() * 0.44);
    game.bubbles.push({
      x: cx,
      y: viewH * 0.78,
      vx: (Math.random() - 0.5) * 32,
      vy: -(48 + Math.random() * 24),
      r: Math.max(24, Math.min(viewW, viewH) * 0.048),
      phase: Math.random() * Math.PI * 2,
      milestone,
    });
    showGameAlert(`✨ ${milestone}% 黄金泡泡浮现！快用水枪击破 (+250分${game.mode === "rush" ? " +3秒" : ""})`, false);
  }

  /* ================= 3D 猪猪侠 + 泥巴 + 泡沫渲染引擎 ================= */
  function getCharacterAnchor() {
    const isStartMobile = game.phase === "ready" && viewW <= 780;
    const isStartDesktop = game.phase === "ready" && viewW > 780;
    const cx = isStartDesktop ? viewW * 0.34 : viewW * 0.5;
    const cy = isStartMobile ? viewH * 0.22 : (viewW <= 680 ? viewH * 0.41 : viewH * 0.48);
    const availH = isStartMobile ? viewH * 0.38 : (viewW <= 680 ? viewH * 0.55 : viewH * 0.78);
    const availW = isStartDesktop ? viewW * 0.54 : viewW * 0.86;
    const scale = Math.min(availH / 3.1, availW / 2.6, 175);
    return { cx, cy, scale };
  }

  function projectPoint(lx, ly, lz, anchor, bobY, spookShakeX) {
    const v = rotateVec3(lx, ly, lz, game.yaw, game.pitch);
    const camDist = 6.2;
    const p = camDist / Math.max(2.2, camDist - v.z);
    return {
      x: anchor.cx + game.pushX + (spookShakeX || 0) + v.x * anchor.scale * p,
      y: anchor.cy + game.pushY + bobY + v.y * anchor.scale * p,
      z: v.z,
      scale: anchor.scale * p,
      v,
    };
  }

  function drawShadedEllipse(c, x, y, rx, ry, rot, cMain, cDark, cHi, outline) {
    c.save();
    c.translate(x, y);
    if (rot) c.rotate(rot);
    const maxR = Math.max(rx, ry, 2);
    const g = c.createRadialGradient(-rx * 0.32, -ry * 0.34, maxR * 0.08, 0, 0, maxR * 1.05);
    g.addColorStop(0, cHi);
    g.addColorStop(0.45, cMain);
    g.addColorStop(1, cDark);
    c.beginPath();
    c.ellipse(0, 0, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2);
    c.fillStyle = g;
    c.fill();
    if (outline) {
      c.lineWidth = 1.6;
      c.strokeStyle = outline;
      c.stroke();
    }
    c.restore();
  }

  function drawPartMudCells(c, partName, clipFn, ed) {
    const cells = game.cells;
    c.save();
    clipFn(c);
    c.clip();

    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      if (cell.part !== partName || !cell.visible || cell.snz < -0.05) continue;

      const x = cell.sx;
      const y = cell.sy;
      const r = cell.sr;
      const tilt = Math.atan2(cell.snx || 0, cell.sny || 0);
      const squash = clamp(0.32 + Math.abs(cell.snz) * 0.72, 0.28, 1);

      // 湿润光泽反光（洗净处泛水光）
      if (cell.wet > 0.12 && cell.mud < 0.35 && cell.caked < 0.25) {
        c.save();
        c.globalAlpha = cell.wet * 0.22;
        c.fillStyle = "#e0f7ff";
        c.beginPath();
        c.ellipse(x, y, r * 0.52, r * 0.32, tilt, 0, Math.PI * 2);
        c.fill();
        c.restore();
      }

      // 软泥层（圆润光泽有机泥斑）
      if (cell.mud > 0.03) {
        const mr = r * (0.42 + cell.mud * 0.66);
        c.save();
        c.translate(x, y);
        c.rotate(tilt);
        c.scale(1, squash);
        c.globalAlpha = clamp(0.42 + cell.mud * 0.56, 0, 0.94);

        const mg = c.createRadialGradient(-mr * 0.25, -mr * 0.25, mr * 0.1, 0, 0, mr * 1.1);
        mg.addColorStop(0, "#7c4922");
        mg.addColorStop(0.65, "#4d2a11");
        mg.addColorStop(1, "rgba(44, 21, 7, 0.92)");
        c.fillStyle = mg;

        // 用平滑二次贝塞尔曲线绘制自然圆润泥滩，避免尖锐锯齿
        const kPts = 8;
        const ptsArr = [];
        for (let k = 0; k < kPts; k++) {
          const a = (k / kPts) * Math.PI * 2;
          const wob = 0.86 + 0.16 * Math.sin(a * 3 + cell.seed);
          ptsArr.push([Math.cos(a) * mr * wob, Math.sin(a) * mr * wob]);
        }
        c.beginPath();
        const startMidX = (ptsArr[kPts - 1][0] + ptsArr[0][0]) * 0.5;
        const startMidY = (ptsArr[kPts - 1][1] + ptsArr[0][1]) * 0.5;
        c.moveTo(startMidX, startMidY);
        for (let k = 0; k < kPts; k++) {
          const next = ptsArr[(k + 1) % kPts];
          const midX = (ptsArr[k][0] + next[0]) * 0.5;
          const midY = (ptsArr[k][1] + next[1]) * 0.5;
          c.quadraticCurveTo(ptsArr[k][0], ptsArr[k][1], midX, midY);
        }
        c.closePath();
        c.fill();

        // 湿泥高光
        c.fillStyle = "rgba(255, 224, 178, 0.24)";
        c.beginPath();
        c.arc(-mr * 0.24, -mr * 0.26, mr * 0.2, 0, Math.PI * 2);
        c.fill();
        c.restore();
      }

      // 浅色裂纹结块硬泥（圆润干涸硬壳 + 细密龟裂纹，需 JET 高压水柱）
      if (cell.caked > 0.03) {
        const cr = r * (0.44 + cell.caked * 0.70);
        c.save();
        c.translate(x, y);
        c.rotate(tilt);
        c.scale(1, squash);
        c.globalAlpha = clamp(0.55 + cell.caked * 0.43, 0, 0.96);

        const cg = c.createRadialGradient(-cr * 0.2, -cr * 0.2, cr * 0.1, 0, 0, cr);
        cg.addColorStop(0, "#ead8b8");
        cg.addColorStop(0.75, "#ccb38a");
        cg.addColorStop(1, "#a6895f");
        c.fillStyle = cg;
        c.strokeStyle = "#6e5335";
        c.lineWidth = 1.1;

        const cPts = 8;
        const cVerts = [];
        for (let k = 0; k < cPts; k++) {
          const a = (k / cPts) * Math.PI * 2 + (cell.seed % 5) * 0.25;
          const rad = cr * (0.85 + 0.16 * Math.cos(k * 2.1 + cell.seed));
          cVerts.push([Math.cos(a) * rad, Math.sin(a) * rad]);
        }
        c.beginPath();
        c.moveTo((cVerts[cPts - 1][0] + cVerts[0][0]) * 0.5, (cVerts[cPts - 1][1] + cVerts[0][1]) * 0.5);
        for (let k = 0; k < cPts; k++) {
          const next = cVerts[(k + 1) % cPts];
          c.quadraticCurveTo(cVerts[k][0], cVerts[k][1], (cVerts[k][0] + next[0]) * 0.5, (cVerts[k][1] + next[1]) * 0.5);
        }
        c.closePath();
        c.fill();
        c.stroke();

        // 龟裂纹理线
        c.beginPath();
        for (let k = 0; k < cVerts.length; k += 2) {
          c.moveTo(0, 0);
          c.lineTo(cVerts[k][0] * 0.8, cVerts[k][1] * 0.8);
        }
        c.strokeStyle = "rgba(86, 61, 36, 0.72)";
        c.lineWidth = 1.0;
        c.stroke();
        c.restore();
      }

      // 泡沫白金泡泡
      if (cell.foam > 0.05) {
        c.save();
        c.globalAlpha = cell.foam * 0.85;
        c.fillStyle = "#ffffff";
        c.strokeStyle = "#a5f3fc";
        c.lineWidth = 1;
        c.beginPath();
        c.arc(x - r * 0.2, y - r * 0.15, r * 0.34, 0, Math.PI * 2);
        c.arc(x + r * 0.25, y + r * 0.18, r * 0.24, 0, Math.PI * 2);
        c.fill();
        c.stroke();
        c.restore();
      }

      // 寻污雷达 / 高洁净度高亮提示
      const isDirty = cell.mud > 0.04 || cell.caked > 0.04;
      if (isDirty && (save.radar || game.cleanPct >= 86) && cell.snz > 0.08) {
        const pulse = 0.55 + 0.45 * Math.sin(performance.now() * 0.01 + cell.id);
        c.save();
        c.strokeStyle = cell.caked > 0.04 ? `rgba(255, 215, 0, ${pulse})` : `rgba(0, 245, 255, ${pulse})`;
        c.lineWidth = 2;
        c.beginPath();
        c.arc(x, y, r * (0.9 + pulse * 0.25), 0, Math.PI * 2);
        c.stroke();
        c.restore();
      }
    }

    c.restore();
  }

  function renderGGBond(c, nowSec) {
    const ed = EDITIONS[game.editionId] || EDITIONS.classic;
    const anchor = getCharacterAnchor();
    const bobY = Math.sin(nowSec * 2.1) * 5.5;
    const spookShakeX = game.spookAnimTimer > 0
      ? Math.sin(nowSec * 52) * 14 * game.spookAnimTimer
      : 0;

    // 投影所有表面泥巴单元到当前帧屏幕坐标
    for (let i = 0; i < game.cells.length; i++) {
      const cell = game.cells[i];
      const pt = projectPoint(cell.lx, cell.ly, cell.lz, anchor, bobY, spookShakeX);
      const nRot = rotateVec3(cell.nx, cell.ny, cell.nz, game.yaw, game.pitch);
      cell.sx = pt.x;
      cell.sy = pt.y;
      cell.sz = pt.z;
      cell.snx = nRot.x;
      cell.sny = nRot.y;
      cell.snz = nRot.z;
      cell.sr = cell.radius * pt.scale;
      cell.visible = nRot.z > -0.18;
    }

    // 黄金洁净光环 (洗净 100% 时闪耀)
    if (game.cleanPct >= 100) {
      c.save();
      const rg = c.createRadialGradient(anchor.cx, anchor.cy, anchor.scale * 0.4, anchor.cx, anchor.cy, anchor.scale * 2.3);
      rg.addColorStop(0, "rgba(255, 244, 150, 0.45)");
      rg.addColorStop(0.5, "rgba(255, 215, 0, 0.22)");
      rg.addColorStop(1, "transparent");
      c.fillStyle = rg;
      c.beginPath();
      c.arc(anchor.cx, anchor.cy, anchor.scale * 2.3, 0, Math.PI * 2);
      c.fill();
      c.restore();
    }

    // 底部柔和阴影
    c.save();
    c.fillStyle = "rgba(3, 8, 22, 0.34)";
    c.beginPath();
    c.ellipse(anchor.cx + game.pushX, anchor.cy + anchor.scale * 1.72, anchor.scale * 0.92, anchor.scale * 0.2, 0, 0, Math.PI * 2);
    c.fill();
    c.restore();

    // 各部位按 Z 深度从后往前排序绘制
    const pHead = projectPoint(0, -0.78, 0, anchor, bobY, spookShakeX);
    const pTorso = projectPoint(0, 0.44, 0, anchor, bobY, spookShakeX);
    const pCape = projectPoint(0, 0.54, -0.58, anchor, bobY, spookShakeX);
    const pArmL = projectPoint(-0.84, 0.34, 0.04, anchor, bobY, spookShakeX);
    const pArmR = projectPoint(0.84, 0.14, 0.14, anchor, bobY, spookShakeX);
    const pBootL = projectPoint(-0.33, 1.24, 0.08, anchor, bobY, spookShakeX);
    const pBootR = projectPoint(0.33, 1.24, 0.08, anchor, bobY, spookShakeX);
    const pTail = projectPoint(0, 0.88, -0.70, anchor, bobY, spookShakeX);
    const pEarL = projectPoint(-0.84, -1.04, 0.06, anchor, bobY, spookShakeX);
    const pEarR = projectPoint(0.84, -1.04, 0.06, anchor, bobY, spookShakeX);

    const drawList = [
      { key: "cape", z: pCape.z },
      { key: "tail", z: pTail.z },
      { key: "bootL", z: pBootL.z },
      { key: "bootR", z: pBootR.z },
      { key: "armL", z: pArmL.z },
      { key: "armR", z: pArmR.z },
      { key: "torso", z: pTorso.z },
      { key: "earL", z: pEarL.z },
      { key: "earR", z: pEarR.z },
      { key: "head", z: pHead.z },
    ].sort((a, b) => a.z - b.z);

    for (let dIdx = 0; dIdx < drawList.length; dIdx++) {
      const partKey = drawList[dIdx].key;

      if (partKey === "cape") {
        const topL = projectPoint(-0.46, -0.02, -0.46, anchor, bobY, spookShakeX);
        const topR = projectPoint(0.46, -0.02, -0.46, anchor, bobY, spookShakeX);
        const botR = projectPoint(0.62, 1.12, -0.68 - Math.sin(nowSec * 3.5) * 0.05, anchor, bobY, spookShakeX);
        const botL = projectPoint(-0.62, 1.12, -0.68 - Math.cos(nowSec * 3.5) * 0.05, anchor, bobY, spookShakeX);
        const pathCape = (g) => {
          g.beginPath();
          g.moveTo(topL.x, topL.y);
          g.lineTo(topR.x, topR.y);
          g.quadraticCurveTo((topR.x + botR.x) * 0.5 + 8, (topR.y + botR.y) * 0.5, botR.x, botR.y);
          g.quadraticCurveTo((botR.x + botL.x) * 0.5, (botR.y + botL.y) * 0.5 + 14, botL.x, botL.y);
          g.quadraticCurveTo((botL.x + topL.x) * 0.5 - 8, (botL.y + topL.y) * 0.5, topL.x, topL.y);
          g.closePath();
        };
        c.save();
        pathCape(c);
        const cg = c.createLinearGradient(topL.x, topL.y, botR.x, botR.y);
        cg.addColorStop(0, ed.cape);
        cg.addColorStop(1, ed.goldTrim ? "#b45309" : "#7f1d1d");
        c.fillStyle = cg;
        c.fill();
        c.lineWidth = 2.2;
        c.strokeStyle = ed.trim;
        c.stroke();

        // 披风背面五灵金色星徽
        const backNormal = rotateVec3(0, 0, -1, game.yaw, game.pitch);
        if (backNormal.z > 0.15) {
          const pCrest = projectPoint(0, 0.56, -0.62, anchor, bobY, spookShakeX);
          c.fillStyle = ed.goldTrim ? "#fff7c2" : "#ffd700";
          c.beginPath();
          c.arc(pCrest.x, pCrest.y, pCrest.scale * 0.17, 0, Math.PI * 2);
          c.fill();
          c.fillStyle = ed.suitMain;
          c.font = `900 ${Math.round(pCrest.scale * 0.2)}px sans-serif`;
          c.textAlign = "center";
          c.textBaseline = "middle";
          c.fillText("★", pCrest.x, pCrest.y + 1);
        }
        c.restore();
        drawPartMudCells(c, "cape", pathCape, ed);
      } else if (partKey === "tail") {
        const backNormal = rotateVec3(0, 0, -1, game.yaw, game.pitch);
        if (backNormal.z > -0.15) {
          c.save();
          c.strokeStyle = "#f4978e";
          c.lineWidth = Math.max(4, pTail.scale * 0.08);
          c.lineCap = "round";
          c.beginPath();
          c.arc(pTail.x, pTail.y, pTail.scale * 0.11, 0, Math.PI * 1.65);
          c.stroke();
          c.restore();
        }
      } else if (partKey === "bootL" || partKey === "bootR") {
        const p = partKey === "bootL" ? pBootL : pBootR;
        const rx = 0.27 * p.scale;
        const ry = 0.30 * p.scale;
        const clipBoot = (g) => {
          g.beginPath();
          g.ellipse(p.x, p.y, rx, ry, 0, 0, Math.PI * 2);
        };
        drawShadedEllipse(c, p.x, p.y, rx, ry, 0, ed.suitMain, ed.suitDark, ed.suitHi, ed.goldTrim ? "#fef08a" : "#6b0710");
        // 靴底金边/暗边
        c.save();
        c.fillStyle = ed.goldTrim ? "#fef08a" : "#450a0a";
        c.beginPath();
        c.ellipse(p.x, p.y + ry * 0.62, rx * 0.94, ry * 0.32, 0, 0, Math.PI * 2);
        c.fill();
        c.restore();
        drawPartMudCells(c, partKey, clipBoot, ed);
      } else if (partKey === "armL" || partKey === "armR") {
        const isR = partKey === "armR";
        const p = isR ? pArmR : pArmL;
        const shoulder = projectPoint(isR ? 0.66 : -0.66, -0.02, 0.06, anchor, bobY, spookShakeX);
        const hand = projectPoint(isR ? 0.94 : -0.90, isR ? -0.26 : 0.62, isR ? 0.22 : 0.08, anchor, bobY, spookShakeX);
        const ang = Math.atan2(hand.y - shoulder.y, hand.x - shoulder.x) - Math.PI / 2;
        const rx = 0.21 * p.scale;
        const ry = 0.42 * p.scale;
        const mx = (shoulder.x + hand.x) * 0.5;
        const my = (shoulder.y + hand.y) * 0.5;
        const clipArm = (g) => {
          g.beginPath();
          g.ellipse(mx, my, rx, ry, ang, 0, Math.PI * 2);
        };
        drawShadedEllipse(c, mx, my, rx, ry, ang, ed.suitMain, ed.suitDark, ed.suitHi, "#690711");
        // 黄色袖口 + 红色手套
        const cuff = projectPoint(isR ? 0.87 : -0.84, isR ? -0.14 : 0.44, isR ? 0.18 : 0.07, anchor, bobY, spookShakeX);
        drawShadedEllipse(c, cuff.x, cuff.y, 0.20 * cuff.scale, 0.11 * cuff.scale, ang, "#fce277", "#d97706", "#fffbeb");
        drawShadedEllipse(c, hand.x, hand.y, 0.20 * hand.scale, 0.20 * hand.scale, 0, ed.suitMain, ed.suitDark, ed.suitHi, "#5c060e");
        // 招牌指天食指
        if (isR) {
          const finger = projectPoint(0.98, -0.52, 0.24, anchor, bobY, spookShakeX);
          c.save();
          c.strokeStyle = ed.suitMain;
          c.lineWidth = Math.max(4, hand.scale * 0.1);
          c.lineCap = "round";
          c.beginPath();
          c.moveTo(hand.x, hand.y);
          c.lineTo(finger.x, finger.y);
          c.stroke();
          c.restore();
        }
        drawPartMudCells(c, partKey, clipArm, ed);
      } else if (partKey === "torso") {
        const rx = 0.72 * pTorso.scale;
        const ry = 0.70 * pTorso.scale;
        const clipTorso = (g) => {
          g.beginPath();
          g.ellipse(pTorso.x, pTorso.y, rx, ry, 0, 0, Math.PI * 2);
        };
        drawShadedEllipse(c, pTorso.x, pTorso.y, rx, ry, 0, ed.suitMain, ed.suitDark, ed.suitHi, ed.goldTrim ? "#fff59d" : "#6e0812");

        // 黄金五灵战甲肩饰
        if (ed.goldTrim) {
          const pShL = projectPoint(-0.56, -0.05, 0.15, anchor, bobY, spookShakeX);
          const pShR = projectPoint(0.56, -0.05, 0.15, anchor, bobY, spookShakeX);
          drawShadedEllipse(c, pShL.x, pShL.y, 0.22 * pShL.scale, 0.12 * pShL.scale, -0.35, "#ffd700", "#b45309", "#fffce0");
          drawShadedEllipse(c, pShR.x, pShR.y, 0.22 * pShR.scale, 0.12 * pShR.scale, 0.35, "#ffd700", "#b45309", "#fffce0");
        }

        // 正面经典黄色猪鼻子胸徽
        const frontNorm = rotateVec3(0, 0, 1, game.yaw, game.pitch);
        if (frontNorm.z > 0.08) {
          const pEmb = projectPoint(0, 0.28, 0.65, anchor, bobY, spookShakeX);
          const foreshorten = clamp(frontNorm.z, 0.2, 1);
          const ew = 0.30 * pEmb.scale * foreshorten;
          const eh = 0.22 * pEmb.scale;
          c.save();
          c.translate(pEmb.x, pEmb.y);
          c.fillStyle = ed.goldTrim ? "#fff59d" : "#ffe033";
          c.strokeStyle = "#d97706";
          c.lineWidth = 1.6;
          c.beginPath();
          c.ellipse(0, 0, ew, eh, 0, 0, Math.PI * 2);
          c.fill();
          c.stroke();

          // 胸徽两颗小黄点 & 鼻孔竖杠
          c.fillStyle = ed.goldTrim ? "#fff59d" : "#ffe033";
          c.beginPath();
          c.arc(-ew * 0.55, -eh * 1.15, ew * 0.22, 0, Math.PI * 2);
          c.arc(ew * 0.55, -eh * 1.15, ew * 0.22, 0, Math.PI * 2);
          c.fill();

          c.fillStyle = "#e85d22";
          c.beginPath();
          c.roundRect(-ew * 0.34, -eh * 0.42, ew * 0.22, eh * 0.84, 4);
          c.roundRect(ew * 0.12, -eh * 0.42, ew * 0.22, eh * 0.84, 4);
          c.fill();
          c.restore();
        }
        drawPartMudCells(c, "torso", clipTorso, ed);
      } else if (partKey === "earL" || partKey === "earR") {
        const isR = partKey === "earR";
        const p = isR ? pEarR : pEarL;
        drawShadedEllipse(c, p.x, p.y, 0.21 * p.scale, 0.16 * p.scale, isR ? -0.45 : 0.45, "#f5bfa2", "#d98262", "#ffe2d1", "#8c3d25");
      } else if (partKey === "head") {
        const rx = 0.88 * pHead.scale;
        const ry = 0.80 * pHead.scale;
        const clipHead = (g) => {
          g.beginPath();
          g.ellipse(pHead.x, pHead.y, rx, ry, 0, 0, Math.PI * 2);
        };
        // 红色英雄头套主球体
        drawShadedEllipse(c, pHead.x, pHead.y, rx, ry, 0, ed.suitMain, ed.suitDark, ed.suitHi, ed.goldTrim ? "#fff59d" : "#6b0710");

        // 黄金皇冠头饰 (黄金五灵神形态)
        if (ed.goldTrim) {
          const pCrown = projectPoint(0, -1.60, 0.08, anchor, bobY, spookShakeX);
          c.save();
          c.translate(pCrown.x, pCrown.y);
          const cw = 0.44 * pCrown.scale;
          const ch = 0.26 * pCrown.scale;
          c.fillStyle = "#ffd700";
          c.strokeStyle = "#fff9c4";
          c.lineWidth = 2;
          c.beginPath();
          c.moveTo(-cw, ch * 0.5);
          c.lineTo(-cw * 1.1, -ch * 0.5);
          c.lineTo(-cw * 0.42, -ch * 0.05);
          c.lineTo(0, -ch * 0.85);
          c.lineTo(cw * 0.42, -ch * 0.05);
          c.lineTo(cw * 1.1, -ch * 0.5);
          c.lineTo(cw, ch * 0.5);
          c.closePath();
          c.fill();
          c.stroke();
          c.restore();
        }

        // 头套额头黄风镜护目片
        const headFront = rotateVec3(0, 0, 1, game.yaw, game.pitch);
        if (headFront.z > -0.15) {
          const pVisL = projectPoint(-0.34, -1.32, 0.58, anchor, bobY, spookShakeX);
          const pVisR = projectPoint(0.34, -1.32, 0.58, anchor, bobY, spookShakeX);
          const foreshorten = clamp(headFront.z + 0.15, 0.12, 1);
          drawShadedEllipse(c, pVisL.x, pVisL.y, 0.22 * pVisL.scale * foreshorten, 0.10 * pVisL.scale, -0.24, "#ffe033", "#ca8a04", "#fffbeb", "#7c2d12");
          drawShadedEllipse(c, pVisR.x, pVisR.y, 0.22 * pVisR.scale * foreshorten, 0.10 * pVisR.scale, 0.24, "#ffe033", "#ca8a04", "#fffbeb", "#7c2d12");
        }

        // 正脸（粉嫩皮肤、五官、大猪鼻）
        if (headFront.z > 0.05) {
          const pFace = projectPoint(0, -0.68, 0.50, anchor, bobY, spookShakeX);
          const fs = clamp(headFront.z, 0.12, 1);
          const fRx = 0.68 * pFace.scale * fs;
          const fRy = 0.54 * pFace.scale;
          drawShadedEllipse(c, pFace.x, pFace.y, fRx, fRy, 0, "#f5bfa2", "#de9070", "#ffe5d6");

          // 头套白小角标签
          const pTabL = projectPoint(-0.56, -1.04, 0.62, anchor, bobY, spookShakeX);
          const pTabR = projectPoint(0.56, -1.04, 0.62, anchor, bobY, spookShakeX);
          c.save();
          c.fillStyle = "#f8fafc";
          c.beginPath();
          c.ellipse(pTabL.x, pTabL.y, 0.05 * pTabL.scale, 0.11 * pTabL.scale, 0.28, 0, Math.PI * 2);
          c.ellipse(pTabR.x, pTabR.y, 0.05 * pTabR.scale, 0.11 * pTabR.scale, -0.28, 0, Math.PI * 2);
          c.fill();
          c.restore();

          // 双眼（平时大亮眼，受惊 > < 挤眼，100%洁净 ^_^ 笑眼）
          const pEyeL = projectPoint(-0.26, -0.84, 0.78, anchor, bobY, spookShakeX);
          const pEyeR = projectPoint(0.26, -0.84, 0.78, anchor, bobY, spookShakeX);
          const eyeR = 0.115 * pEyeL.scale;
          const isSpooked = game.spookAnimTimer > 0 || game.spookMeter > 0.55;
          const isHappy = game.cleanPct >= 100;

          c.save();
          // 眉毛
          c.strokeStyle = "#6b3e26";
          c.lineWidth = Math.max(2, eyeR * 0.3);
          c.lineCap = "round";
          c.beginPath();
          c.moveTo(pEyeL.x - eyeR * 0.9, pEyeL.y - eyeR * 1.4);
          c.lineTo(pEyeL.x + eyeR * 0.7, pEyeL.y - eyeR * (isSpooked ? 1.0 : 1.55));
          c.moveTo(pEyeR.x - eyeR * 0.7, pEyeR.y - eyeR * (isSpooked ? 1.0 : 1.55));
          c.lineTo(pEyeR.x + eyeR * 0.9, pEyeR.y - eyeR * 1.4);
          c.stroke();

          if (isSpooked) {
            c.strokeStyle = "#3b1d12";
            c.lineWidth = Math.max(2.4, eyeR * 0.28);
            c.beginPath();
            c.moveTo(pEyeL.x - eyeR * 0.7, pEyeL.y - eyeR * 0.5);
            c.lineTo(pEyeL.x + eyeR * 0.4, pEyeL.y);
            c.lineTo(pEyeL.x - eyeR * 0.7, pEyeL.y + eyeR * 0.5);
            c.moveTo(pEyeR.x + eyeR * 0.7, pEyeR.y - eyeR * 0.5);
            c.lineTo(pEyeR.x - eyeR * 0.4, pEyeR.y);
            c.lineTo(pEyeR.x + eyeR * 0.7, pEyeR.y + eyeR * 0.5);
            c.stroke();
          } else if (isHappy) {
            c.strokeStyle = "#3b1d12";
            c.lineWidth = Math.max(2.6, eyeR * 0.3);
            c.beginPath();
            c.arc(pEyeL.x, pEyeL.y + eyeR * 0.2, eyeR * 0.75, Math.PI * 1.1, Math.PI * 1.9);
            c.stroke();
            c.beginPath();
            c.arc(pEyeR.x, pEyeR.y + eyeR * 0.2, eyeR * 0.75, Math.PI * 1.1, Math.PI * 1.9);
            c.stroke();
          } else {
            const drawEye = (px, py) => {
              c.fillStyle = "#fff";
              c.beginPath();
              c.ellipse(px, py, eyeR * fs, eyeR * 1.08, 0, 0, Math.PI * 2);
              c.fill();
              c.fillStyle = "#3b1c0c";
              c.beginPath();
              c.ellipse(px, py + eyeR * 0.06, eyeR * 0.68 * fs, eyeR * 0.78, 0, 0, Math.PI * 2);
              c.fill();
              c.fillStyle = "#fff";
              c.beginPath();
              c.arc(px - eyeR * 0.22 * fs, py - eyeR * 0.25, eyeR * 0.26, 0, Math.PI * 2);
              c.fill();
            };
            drawEye(pEyeL.x, pEyeL.y);
            drawEye(pEyeR.x, pEyeR.y);
          }

          // 腮红
          c.fillStyle = "rgba(255, 110, 140, 0.32)";
          c.beginPath();
          c.ellipse(pEyeL.x - eyeR * 1.0, pEyeL.y + eyeR * 1.6, eyeR * 0.85, eyeR * 0.48, 0, 0, Math.PI * 2);
          c.ellipse(pEyeR.x + eyeR * 1.0, pEyeR.y + eyeR * 1.6, eyeR * 0.85, eyeR * 0.48, 0, 0, Math.PI * 2);
          c.fill();
          c.restore();

          // 嘴巴
          const pMouth = projectPoint(0, -0.40, 0.80, anchor, bobY, spookShakeX);
          c.save();
          if (isSpooked) {
            c.fillStyle = "#7f1d1d";
            c.beginPath();
            c.ellipse(pMouth.x, pMouth.y, 0.12 * pMouth.scale * fs, 0.14 * pMouth.scale, 0, 0, Math.PI * 2);
            c.fill();
          } else {
            c.strokeStyle = "#7c2d12";
            c.fillStyle = "#fb7185";
            c.lineWidth = 2;
            c.beginPath();
            c.arc(pMouth.x, pMouth.y - 2, 0.18 * pMouth.scale * fs, 0.1, Math.PI - 0.1);
            c.closePath();
            c.fill();
            c.stroke();
          }
          c.restore();

          // 招牌大猪鼻 (突出 3D z+ 位置)
          const pSnout = projectPoint(0, -0.60, 0.90, anchor, bobY, spookShakeX);
          const sRx = 0.27 * pSnout.scale * clamp(fs + 0.15, 0.25, 1);
          const sRy = 0.19 * pSnout.scale;
          drawShadedEllipse(c, pSnout.x, pSnout.y, sRx, sRy, 0, "#f7a899", "#d47566", "#ffd9cf", "#a84c3d");
          c.save();
          c.fillStyle = "#5c1f16";
          c.beginPath();
          c.ellipse(pSnout.x - sRx * 0.34, pSnout.y + sRy * 0.06, sRx * 0.16, sRy * 0.34, -0.1, 0, Math.PI * 2);
          c.ellipse(pSnout.x + sRx * 0.34, pSnout.y + sRy * 0.06, sRx * 0.16, sRy * 0.34, 0.1, 0, Math.PI * 2);
          c.fill();
          c.restore();
        }

        drawPartMudCells(c, "head", clipHead, ed);
      }
    }

    // 受惊面部红圈警示
    if (game.spookMeter > 0.18 && game.phase === "playing") {
      const pSnout = projectPoint(0, -0.66, 0.85, anchor, bobY, spookShakeX);
      c.save();
      c.strokeStyle = `rgba(255, 45, 95, ${clamp(game.spookMeter, 0.3, 1)})`;
      c.lineWidth = 4;
      c.beginPath();
      c.arc(pSnout.x, pSnout.y, anchor.scale * 0.58, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * clamp(game.spookMeter, 0, 1));
      c.stroke();
      c.restore();
    }
  }

  /* ================= 前景黄金高压水枪 + 水流绘制 ================= */
  function renderWaterStreamAndGun(c, nowSec, effectiveSpraying) {
    if (game.phase !== "playing") return;
    const tx = pointer.x;
    const ty = pointer.y;
    const baseX = viewW * 0.78;
    const baseY = viewH * 1.05;
    const dx = tx - baseX;
    const dy = ty - baseY;
    const ang = Math.atan2(dy, dx);
    const wandLen = Math.min(viewW, viewH) * 0.24;
    const tipX = baseX + Math.cos(ang) * wandLen;
    const tipY = baseY + Math.sin(ang) * wandLen;

    // 1. 先画喷射水流
    if (effectiveSpraying) {
      const isJet = game.nozzle === "jet";
      c.save();
      if (isJet) {
        // 聚能高压白金水柱
        const grad = c.createLinearGradient(tipX, tipY, tx, ty);
        grad.addColorStop(0, "rgba(255, 255, 255, 0.96)");
        grad.addColorStop(0.5, "rgba(126, 238, 255, 0.86)");
        grad.addColorStop(1, "rgba(255, 215, 0, 0.88)");
        c.strokeStyle = grad;
        c.lineWidth = 10 + Math.sin(nowSec * 40) * 2;
        c.lineCap = "round";
        c.beginPath();
        c.moveTo(tipX, tipY);
        c.lineTo(tx, ty);
        c.stroke();

        c.strokeStyle = "#ffffff";
        c.lineWidth = 4;
        c.beginPath();
        c.moveTo(tipX, tipY);
        c.lineTo(tx, ty);
        c.stroke();

        // 命中冲击圈
        c.strokeStyle = "rgba(255, 255, 255, 0.85)";
        c.lineWidth = 2.5;
        c.beginPath();
        c.arc(tx, ty, 16 + Math.sin(nowSec * 36) * 5, 0, Math.PI * 2);
        c.stroke();
      } else {
        // FAN 扇形柔雾水幕
        const spread = 46;
        const perpX = -Math.sin(ang);
        const perpY = Math.cos(ang);
        const fanGrad = c.createLinearGradient(tipX, tipY, tx, ty);
        fanGrad.addColorStop(0, "rgba(255, 255, 255, 0.78)");
        fanGrad.addColorStop(0.65, "rgba(180, 245, 255, 0.42)");
        fanGrad.addColorStop(1, "rgba(255, 255, 255, 0.14)");
        c.fillStyle = fanGrad;
        c.beginPath();
        c.moveTo(tipX, tipY);
        c.lineTo(tx + perpX * spread, ty + perpY * spread);
        c.lineTo(tx - perpX * spread, ty - perpY * spread);
        c.closePath();
        c.fill();

        // 水雾条纹
        c.strokeStyle = "rgba(255, 255, 255, 0.42)";
        c.lineWidth = 1.6;
        for (let k = -3; k <= 3; k++) {
          const j = Math.sin(nowSec * 25 + k * 2) * 5;
          c.beginPath();
          c.moveTo(tipX, tipY);
          c.lineTo(tx + perpX * (k * 12 + j), ty + perpY * (k * 12 + j));
          c.stroke();
        }
      }
      c.restore();
    }

    // 2. 瞄准准星圈（移动端旋转模式下隐藏水枪准星，改为 360° 旋转提示环）
    const isRotateCursor = isTouchModeUiActive() && touchMode === "rotate";
    if (!isRotateCursor) {
      const hitR = game.nozzle === "jet" ? Math.max(16, Math.min(viewW, viewH) * 0.036) : Math.max(40, Math.min(viewW, viewH) * 0.088);
      c.save();
      c.strokeStyle = game.nozzle === "jet" ? "rgba(255, 215, 0, 0.9)" : "rgba(0, 245, 255, 0.75)";
      c.lineWidth = 2;
      c.setLineDash([6, 4]);
      c.beginPath();
      c.arc(tx, ty, hitR, 0, Math.PI * 2);
      c.stroke();
      c.restore();
    } else {
      const anchor = getCharacterAnchor();
      c.save();
      c.strokeStyle = "rgba(255, 215, 0, 0.45)";
      c.lineWidth = 2;
      c.setLineDash([8, 6]);
      c.beginPath();
      c.ellipse(anchor.cx + game.pushX, anchor.cy + anchor.scale * 1.56, anchor.scale * 1.05, anchor.scale * 0.24, 0, 0, Math.PI * 2);
      c.stroke();
      c.restore();
    }

    // 3. 黄金橙奢华高压水枪主体
    c.save();
    c.translate(baseX, baseY);
    c.rotate(ang);
    // 金属枪杆
    c.fillStyle = "#cbd5e1";
    c.fillRect(0, -5, wandLen - 14, 10);
    // 黄金橙枪身 (缓存渐变避免每帧分配)
    if (!cachedGunGrad || cachedGunCtx !== c) {
      cachedGunCtx = c;
      cachedGunGrad = c.createLinearGradient(0, -18, 0, 18);
      cachedGunGrad.addColorStop(0, "#fb923c");
      cachedGunGrad.addColorStop(0.5, "#ea580c");
      cachedGunGrad.addColorStop(1, "#9a3412");
    }
    c.fillStyle = cachedGunGrad;
    c.beginPath();
    c.roundRect(-24, -18, wandLen * 0.45, 36, 10);
    c.fill();
    c.strokeStyle = "#ffd700";
    c.lineWidth = 2;
    c.stroke();
    // 喷嘴头 (FAN 青色 / JET 黄金色)
    c.fillStyle = game.nozzle === "jet" ? "#ffd700" : "#00f5ff";
    c.beginPath();
    c.roundRect(wandLen - 18, -9, 18, 18, 4);
    c.fill();
    c.restore();
  }

  function renderBubblesAndFx(c, dt, nowSec) {
    // 1. 黄金泡泡
    for (let i = game.bubbles.length - 1; i >= 0; i--) {
      const b = game.bubbles[i];
      b.x += (b.vx + Math.sin(nowSec * 2.5 + b.phase) * 24) * dt;
      b.y += b.vy * dt;
      if (b.y < -60) {
        game.bubbles.splice(i, 1);
        continue;
      }
      c.save();
      const g = c.createRadialGradient(b.x - b.r * 0.3, b.y - b.r * 0.3, b.r * 0.1, b.x, b.y, b.r);
      g.addColorStop(0, "rgba(255, 255, 255, 0.95)");
      g.addColorStop(0.45, "rgba(255, 224, 102, 0.55)");
      g.addColorStop(0.85, "rgba(255, 165, 0, 0.65)");
      g.addColorStop(1, "rgba(255, 245, 180, 0.92)");
      c.fillStyle = g;
      c.strokeStyle = "#fff9c4";
      c.lineWidth = 2;
      c.beginPath();
      c.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      c.fill();
      c.stroke();

      c.fillStyle = "#fffbe0";
      c.font = `900 ${Math.round(b.r * 0.55)}px sans-serif`;
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText("+250", b.x, b.y);
      c.restore();
    }

    // 2. 滴落的脏水/清水珠
    for (let i = drips.length - 1; i >= 0; i--) {
      const d = drips[i];
      d.vy += 380 * dt;
      d.y += d.vy * dt;
      d.life -= dt;
      if (d.life <= 0 || d.y > viewH + 20) {
        drips.splice(i, 1);
        continue;
      }
      c.save();
      c.globalAlpha = clamp(d.life / d.maxLife, 0, 0.85);
      c.fillStyle = d.dirty ? "#6b3e1b" : "#bae6fd";
      c.beginPath();
      c.ellipse(d.x, d.y, 2.2, 4.5, 0, 0, Math.PI * 2);
      c.fill();
      c.restore();
    }

    // 3. 溅射粒子
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= dt;
      if (p.life <= 0) { particles.splice(i, 1); continue; }
      p.vy += p.grav * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      c.save();
      c.globalAlpha = clamp(p.life / p.maxLife, 0, 1);
      c.fillStyle = p.color;
      c.beginPath();
      c.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      c.fill();
      c.restore();
    }
  }

  /* ================= 洗前/洗后快照生成器 ================= */
  function captureCharacterSnapshot() {
    try {
      const snapCanvas = document.createElement("canvas");
      snapCanvas.width = 400;
      snapCanvas.height = 300;
      const sc = snapCanvas.getContext("2d");
      const grad = sc.createRadialGradient(200, 140, 20, 200, 150, 220);
      grad.addColorStop(0, "#334d73");
      grad.addColorStop(1, "#0f172a");
      sc.fillStyle = grad;
      sc.fillRect(0, 0, 400, 300);

      const savedW = viewW, savedH = viewH;
      const savedYaw = game.yaw, savedPitch = game.pitch, savedPhase = game.phase;
      const savedPx = game.pushX, savedPy = game.pushY;
      viewW = 400; viewH = 300;
      game.yaw = -0.18; game.pitch = 0.04;
      game.pushX = 0; game.pushY = 0;
      game.phase = "won";
      renderGGBond(sc, performance.now() / 1000);
      viewW = savedW; viewH = savedH;
      game.yaw = savedYaw; game.pitch = savedPitch; game.phase = savedPhase;
      game.pushX = savedPx; game.pushY = savedPy;
      return snapCanvas.toDataURL("image/png");
    } catch {
      return "/ggbond.webp?v=20261207c";
    }
  }

  let cachedGunGrad = null;
  let cachedGunCtx = null;
  const hudCache = {
    edId: "",
    clean: "",
    mult: -1,
    secs: -1,
    hearts: -1,
    mode: "",
    score: "",
    water: "",
    waterLow: null,
    nozzle: "",
    radar: null,
    sound: null,
  };

  /* ================= UI 渲染与开始/结算流程 ================= */
  function renderStartCard() {
    pwEditionList.innerHTML = EDITION_ORDER.map((id) => {
      const ed = EDITIONS[id];
      const best = save.bestStars[id] || 0;
      const starsStr = "★".repeat(best) + "☆".repeat(3 - best);
      return `
        <button type="button" class="pw-edition-btn${save.edition === id ? " active" : ""}" data-ed="${id}">
          <img class="pw-ed-avatar" src="/ggbond.webp?v=20261207c" loading="lazy" decoding="async" alt="${escHtml(ed.name)}">
          <span class="pw-ed-name">${escHtml(ed.name)}</span>
          <span class="pw-ed-tag">${escHtml(ed.tag)}</span>
          <span class="pw-ed-stars">${starsStr}</span>
        </button>
      `;
    }).join("");

    const curEd = EDITIONS[save.edition] || EDITIONS.classic;
    pwEditionDesc.textContent = curEd.desc;

    pwStartCard.querySelectorAll("button[data-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === save.mode);
    });
    pwCardSoundBtn.textContent = `🔊 水枪音效：${save.sound ? "开" : "关"}`;
  }

  function syncPlayHud(force) {
    const ed = EDITIONS[game.editionId] || EDITIONS.classic;
    if (force || hudCache.edId !== game.editionId) {
      hudCache.edId = game.editionId;
      pwEdHudName.textContent = ed.name;
    }

    const cleanStr = `${game.cleanPct.toFixed(1)}%`;
    if (force || hudCache.clean !== cleanStr) {
      hudCache.clean = cleanStr;
      pwCleanPct.textContent = cleanStr;
      pwCleanFill.style.width = `${clamp(game.cleanPct, 0, 100).toFixed(1)}%`;
    }

    if (force || hudCache.mult !== game.streakMult) {
      hudCache.mult = game.streakMult;
      if (game.streakMult > 1) {
        pwStreakBadge.hidden = false;
        pwStreakBadge.textContent = game.streakMult >= 2 ? "⚡ x2.0 超神连击" : "🔥 x1.5 黄金连击";
        pwStreakBadge.classList.toggle("x2", game.streakMult >= 2);
      } else {
        pwStreakBadge.hidden = true;
      }
    }

    if (force || hudCache.mode !== game.mode) {
      hudCache.mode = game.mode;
      pwTimerPill.hidden = game.mode !== "rush";
      pwHearts.hidden = game.mode !== "rush";
    }
    if (game.mode === "rush") {
      const secs = Math.ceil(game.timeLeft);
      if (force || hudCache.secs !== secs) {
        hudCache.secs = secs;
        pwTimerVal.textContent = `${secs}s`;
        pwTimerPill.classList.toggle("urgent", secs <= 12);
      }
      if (force || hudCache.hearts !== game.hearts) {
        hudCache.hearts = game.hearts;
        const heartEls = pwHearts.children;
        for (let i = 0; i < heartEls.length; i++) {
          heartEls[i].classList.toggle("lost", i >= game.hearts);
        }
      }
    }

    const liveScoreStr = String(Math.max(0, Math.round(game.mudScore + game.bubbleScore - game.spookPenalty)));
    if (force || hudCache.score !== liveScoreStr) {
      hudCache.score = liveScoreStr;
      pwScoreVal.textContent = liveScoreStr;
    }

    const waterRound = Math.round(game.water);
    const waterStr = `${waterRound} L`;
    if (force || hudCache.water !== waterStr) {
      hudCache.water = waterStr;
      pwWaterVal.textContent = waterStr;
      pwWaterFill.style.width = `${clamp(game.water, 0, 100).toFixed(1)}%`;
    }
    const isLow = game.water < 22;
    if (force || hudCache.waterLow !== isLow) {
      hudCache.waterLow = isLow;
      pwTankPanel.classList.toggle("low", isLow);
    }

    if (force || hudCache.nozzle !== game.nozzle) {
      hudCache.nozzle = game.nozzle;
      pwFanBtn.classList.toggle("active", game.nozzle === "fan");
      pwJetBtn.classList.toggle("active", game.nozzle === "jet");
    }

    const radarOn = !!save.radar;
    if (force || hudCache.radar !== radarOn) {
      hudCache.radar = radarOn;
      pwRadarBtn.classList.toggle("on", radarOn);
    }

    const soundOn = !!save.sound;
    if (force || hudCache.sound !== soundOn) {
      hudCache.sound = soundOn;
      pwSoundBtn.textContent = soundOn ? "🔊 音效" : "🔇 静音";
    }
  }

  function startWashRound() {
    game = createGameState({ editionId: save.edition, mode: save.mode, autoStart: true });
    particles = [];
    drips = [];
    touchMode = "spray";
    syncTouchModeUi();
    beforeSnapUrl = captureCharacterSnapshot();
    pwStartCard.hidden = true;
    pwResultOverlay.hidden = true;
    pwPlayHud.hidden = false;
    pwControlsBar.hidden = false;
    syncPlayHud(true);
    showGameAlert(
      isTouchModeUiActive()
        ? "💦 当前「喷水模式」：长按并滑动即可喷水！下方可一键切「360°旋转」！"
        : "💦 按住猪猪侠冲泥巴！拖拽背景或 WASD 可 360° 旋转！",
      false
    );
  }

  function showMenuCard() {
    updateSprayAudio(false);
    game = createGameState({ editionId: save.edition, mode: save.mode, autoStart: false });
    particles = [];
    drips = [];
    pwPlayHud.hidden = true;
    pwControlsBar.hidden = true;
    pwResultOverlay.hidden = true;
    pwStartCard.hidden = false;
    renderStartCard();
  }

  function finishRound(won) {
    updateSprayAudio(false);
    pointer.active = false;
    const afterSnapUrl = captureCharacterSnapshot();
    pwBeforeImg.src = beforeSnapUrl || "/ggbond.webp?v=20261207c";
    pwAfterImg.src = afterSnapUrl || "/ggbond.webp?v=20261207c";

    if (won) {
      playWashSfx("won");
      save.totalWashes++;
      if (game.totalScore > save.bestScore) save.bestScore = game.totalScore;
      if (game.stars > (save.bestStars[game.editionId] || 0)) {
        save.bestStars[game.editionId] = game.stars;
      }
      if (game.mode === "rush") {
        save.leaderboard.push({
          score: game.totalScore,
          edition: EDITIONS[game.editionId].name,
          stars: game.stars,
          timeLeft: Math.round(game.timeLeft),
          spooks: game.spooks,
          ts: Date.now(),
        });
        save.leaderboard.sort((a, b) => b.score - a.score);
        save.leaderboard = save.leaderboard.slice(0, 10);
      }
      storeSave();
      syncEntryStats();
      getBridge().celebrateTier(game.stars >= 3 ? 6 : 4);
      getBridge().showToast(`👑 猪猪侠洗澡大成功！获得 ${game.stars}★ · ${game.totalScore} 分！`);

      pwResStars.textContent = "★".repeat(game.stars) + "☆".repeat(3 - game.stars);
      pwResTitle.textContent = game.stars >= 3 ? "超神搓澡宗师 · 闪耀满分！" : "猪猪侠焕然一新！";
      pwResQuote.textContent = `🐷「${THANKS_QUOTES[save.totalWashes % THANKS_QUOTES.length]}」`;
      pwResTotal.textContent = `${game.totalScore.toLocaleString()} 分`;
      pwResBreakdown.innerHTML = `
        <div class="pw-sb-item"><span>洗净得分</span><b>+${Math.round(game.mudScore)}</b></div>
        <div class="pw-sb-item"><span>黄金泡泡 (${game.bubblesPopped})</span><b>+${game.bubbleScore}</b></div>
        <div class="pw-sb-item"><span>剩余时间奖</span><b>+${game.timeBonus}</b></div>
        <div class="pw-sb-item"><span>温柔无惊吓</span><b>+${game.gentleBonus}</b></div>
        <div class="pw-sb-item"><span>惊吓扣分 (${game.spooks})</span><b>-${game.spookPenalty}</b></div>
        <div class="pw-sb-item"><span>清洁度</span><b>100%</b></div>
      `;
    } else {
      playWashSfx("lost");
      pwResStars.textContent = "☆☆☆";
      pwResTitle.textContent = game.lossReason === "spooked" ? "哎呀！猪猪侠被吓跑啦！" : "时间到！泥还没洗完！";
      pwResQuote.textContent = game.lossReason === "spooked"
        ? "🐷「呜哇高压水枪冲眼睛太痛啦！记得切 FAN 柔雾洗脸呀！」"
        : "🐷「差一点点就洗干净了！多用黄金连击和泡泡加时吧！」";
      pwResTotal.textContent = `${game.cleanPct.toFixed(1)}% 洗净`;
      pwResBreakdown.innerHTML = `
        <div class="pw-sb-item"><span>洗净得分</span><b>+${Math.round(game.mudScore)}</b></div>
        <div class="pw-sb-item"><span>黄金泡泡</span><b>+${game.bubbleScore}</b></div>
        <div class="pw-sb-item"><span>受惊次数</span><b>${game.spooks} 次</b></div>
        <div class="pw-sb-item"><span>建议模式</span><b>按 Space 切换喷头</b></div>
      `;
    }

    pwResultOverlay.hidden = false;
  }

  function openLeaderboardDialog() {
    const rows = save.leaderboard.length
      ? save.leaderboard.map((item, idx) =>
        `<tr><td>#${idx + 1}</td><td>${escHtml(item.edition)}</td><td><b>${item.score}</b></td><td>${"★".repeat(item.stars)}</td><td>${item.timeLeft}s</td></tr>`
      ).join("")
      : `<tr><td colspan="5" style="text-align:center;color:#cbd5e1;padding:16px;">暂无极速挑战纪录，快去开启 Rush 模式冲榜！</td></tr>`;

    pwDialogBody.innerHTML = `
      <p style="font-size:12px;color:#ffe8a3;margin-bottom:8px;">累计帮猪猪侠洗澡 <b>${save.totalWashes}</b> 次 · 历史最高 <b>${save.bestScore}</b> 分</p>
      <table class="pw-lb-table">
        <thead><tr><th>名次</th><th>形态</th><th>总分</th><th>星级</th><th>余时</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    `;
    pwDialog.hidden = false;
  }

  /* ================= Canvas 尺寸与 60FPS 主循环 ================= */
  function resizeCanvas() {
    if (!isOpen) return;
    const rect = pwArena.getBoundingClientRect();
    viewW = Math.max(280, Math.floor(rect.width || window.innerWidth));
    viewH = Math.max(240, Math.floor(rect.height || window.innerHeight - 60));
    dpr = getBridge().getState().isLite ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    pwCanvas.width = Math.floor(viewW * dpr);
    pwCanvas.height = Math.floor(viewH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  let lastHudSyncT = 0;
  let lastRenderStamp = 0;
  function gameTick(now) {
    if (!isOpen || document.hidden) { rafId = 0; return; }
    if (game.phase !== "playing" && now - lastRenderStamp < 50) {
      rafId = requestAnimationFrame(gameTick);
      return;
    }
    lastRenderStamp = now;
    const dt = Math.min(0.05, Math.max(0.001, (now - (lastT || now)) / 1000));
    lastT = now;
    const nowSec = now / 1000;

    // 键盘 / 按钮持续转向
    const turnSpeed = 2.4;
    if (heldKeys.has("a") || heldKeys.has("arrowleft") || heldTurns.has("left")) game.yaw -= turnSpeed * dt;
    if (heldKeys.has("d") || heldKeys.has("arrowright") || heldTurns.has("right")) game.yaw += turnSpeed * dt;
    if (heldKeys.has("w") || heldKeys.has("arrowup") || heldTurns.has("up")) game.pitch = clamp(game.pitch - turnSpeed * 0.75 * dt, -1.0, 1.0);
    if (heldKeys.has("s") || heldKeys.has("arrowdown") || heldTurns.has("down")) game.pitch = clamp(game.pitch + turnSpeed * 0.75 * dt, -1.0, 1.0);

    // 漂浮弹簧回弹
    game.pushX *= Math.exp(-6.5 * dt);
    game.pushY *= Math.exp(-6.5 * dt);
    game.yaw += game.yawVel * dt;
    game.yawVel *= Math.exp(-5.0 * dt);

    const isSprayingInput = game.phase === "playing" && pointer.active && pointer.mode === "spray";
    const hitR = game.nozzle === "jet" ? Math.max(16, Math.min(viewW, viewH) * 0.036) : Math.max(40, Math.min(viewW, viewH) * 0.088);

    // 开始展示界面的轻微优雅慢转
    if (game.phase === "ready") {
      game.yaw = -0.22 + Math.sin(nowSec * 0.85) * 0.42;
    }

    const sim = stepWashSimulation(
      game,
      { spraying: isSprayingInput, aimX: pointer.x, aimY: pointer.y, hitRadius: hitR },
      dt
    );

    updateSprayAudio(!!sim.effectiveSpraying, game.nozzle);

    if (sim.effectiveSpraying) {
      // 水流推力微微推动悬浮中的猪猪侠
      const anchor = getCharacterAnchor();
      const dx = (pointer.x - anchor.cx) / Math.max(1, anchor.scale);
      const dy = (pointer.y - anchor.cy) / Math.max(1, anchor.scale);
      const force = game.nozzle === "jet" ? 18 : 8;
      if (sim.hitAnyBody) {
        game.pushX = clamp(game.pushX - dx * force * dt * 2.2, -18, 18);
        game.pushY = clamp(game.pushY - dy * force * dt * 2.2, -14, 14);
        game.yawVel = clamp(game.yawVel + dx * dt * (game.nozzle === "jet" ? 1.4 : 0.6), -1.2, 1.2);
      }
      if (Math.random() < (sim.hitAnyBody ? 0.65 : 0.25)) {
        spawnSplashParticles(pointer.x, pointer.y, game.nozzle, "spray");
      }
      if (Math.random() < 0.22 && sim.hitAnyBody) {
        drips.push({
          x: pointer.x + (Math.random() - 0.5) * 26,
          y: pointer.y + 8,
          vy: 45,
          life: 0.9,
          maxLife: 0.9,
          dirty: sim.removedTotal > 0.01,
        });
      }
    }

    // 处理仿真事件
    for (let i = 0; i < sim.events.length; i++) {
      const ev = sim.events[i];
      if (ev.type === "spawn_bubble") {
        spawnGoldenBubble(ev.milestone);
      } else if (ev.type === "bubble_pop") {
        playWashSfx("bubble");
        spawnSplashParticles(ev.x, ev.y, game.nozzle, "bubble");
        showGameAlert(`✨ 击破黄金泡泡！+250 分${ev.bonusSec ? ` & +${ev.bonusSec}s 时间` : ""}`, false);
      } else if (ev.type === "chip") {
        spawnSplashParticles(ev.x, ev.y, "jet", "chip");
      } else if (ev.type === "streak_up") {
        playWashSfx("streak");
        showGameAlert(`🔥 连续洗刷达成 x${ev.mult} 倍得分！`, false);
      } else if (ev.type === "caked_needs_jet") {
        playWashSfx("clink");
        showGameAlert(
          isTouchModeUiActive()
            ? "💎 浅色裂纹是硬泥结块！点下方 ⚡ JET 高压水柱！"
            : "💎 浅色裂纹是硬泥结块！按 Space 切 ⚡ JET 高压水柱！",
          true
        );
      } else if (ev.type === "spray_air") {
        showGameAlert("💧 对着空气空喷会白费水箱哦！", false);
      } else if (ev.type === "face_warning") {
        showGameAlert("😣 别用高压 JET 冲眼睛鼻子！切 FAN 洗脸！", true);
      } else if (ev.type === "spooked") {
        playWashSfx("spook");
        showGameAlert("💦 猪猪侠受惊甩水了！连击中断 -200分！", true);
      } else if (ev.type === "won") {
        syncPlayHud(true);
        finishRound(true);
      } else if (ev.type === "lost") {
        syncPlayHud(true);
        finishRound(false);
      }
    }

    if (game.phase === "playing" && now - lastHudSyncT >= 80) {
      lastHudSyncT = now;
      syncPlayHud(false);
    }

    // 绘制帧
    ctx.clearRect(0, 0, viewW, viewH);
    renderGGBond(ctx, nowSec);
    renderBubblesAndFx(ctx, dt, nowSec);
    renderWaterStreamAndGun(ctx, nowSec, !!sim.effectiveSpraying);

    rafId = requestAnimationFrame(gameTick);
  }

  /* ================= 交互事件绑定 ================= */
  function isTouchModeUiActive() {
    return !!(window.matchMedia && window.matchMedia("(max-width: 900px), (pointer: coarse)").matches);
  }

  function syncTouchModeUi() {
    const isRot = touchMode === "rotate";
    if (pwTouchModeBtn) pwTouchModeBtn.classList.toggle("is-rotate", isRot);
    if (pwTouchModeMain) pwTouchModeMain.textContent = isRot ? "🔄 当前：360°旋转" : "💦 当前：喷水模式";
    if (pwTouchModeSub) pwTouchModeSub.textContent = isRot ? "触摸滑动旋转 · 点我切喷水" : "长按+滑动喷水 · 点我切旋转";
    if (pwCanvas) pwCanvas.classList.toggle("rotate-cursor", isRot);
  }

  function setTouchMode(nextMode, announce) {
    touchMode = nextMode === "rotate" ? "rotate" : "spray";
    if (touchMode === "rotate") {
      pointer.active = false;
      pointer.mode = "none";
      updateSprayAudio(false);
    }
    syncTouchModeUi();
    if (announce) {
      playWashSfx("nozzle");
      showGameAlert(
        touchMode === "rotate"
          ? "🔄 已切换「360°旋转模式」：触摸滑动屏幕即可旋转猪猪侠！"
          : "💦 已切换「喷水模式」：长按并滑动屏幕即可持续喷水！",
        false
      );
    }
  }

  function flipCharacterView() {
    const isBack = Math.abs(((game.yaw % (Math.PI * 2)) + Math.PI * 3) % (Math.PI * 2) - Math.PI) < 0.7;
    game.yaw = isBack ? -0.18 : Math.PI;
    game.pitch = 0.05;
  }

  function isPointOnCharacter(x, y) {
    const anchor = getCharacterAnchor();
    return Math.hypot((x - (anchor.cx + game.pushX)) / 1.32, (y - (anchor.cy + game.pushY)) / 1.65) <= anchor.scale * 1.24;
  }

  pwCanvas.addEventListener("pointerdown", (e) => {
    if (game.phase !== "playing") return;
    lastPointerType = e.pointerType || "mouse";
    const rect = pwCanvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    pointer.active = true;
    pointer.id = e.pointerId;
    pointer.x = px;
    pointer.y = py;
    pointer.lastX = px;
    pointer.lastY = py;
    const useExplicitTouchMode = (e.pointerType === "touch") || isTouchModeUiActive();
    pointer.mode = useExplicitTouchMode
      ? (touchMode === "rotate" ? "orbit" : "spray")
      : (isPointOnCharacter(px, py) ? "spray" : "orbit");
    try { pwCanvas.setPointerCapture(e.pointerId); } catch {}
  });

  pwCanvas.addEventListener("pointermove", (e) => {
    const rect = pwCanvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    if (pointer.active && pointer.id === e.pointerId && pointer.mode === "orbit") {
      const dx = px - pointer.lastX;
      const dy = py - pointer.lastY;
      const sens = (e.pointerType === "touch" || isTouchModeUiActive()) ? 0.015 : 0.011;
      game.yaw += dx * sens;
      game.pitch = clamp(game.pitch + dy * (sens * 0.8), -1.0, 1.0);
    }
    pointer.x = px;
    pointer.y = py;
    pointer.lastX = px;
    pointer.lastY = py;
  });

  function stopCanvasPointer(e) {
    if (pointer.id !== e.pointerId) return;
    pointer.active = false;
    pointer.mode = "none";
    updateSprayAudio(false);
    try { if (pwCanvas.hasPointerCapture(e.pointerId)) pwCanvas.releasePointerCapture(e.pointerId); } catch {}
  }
  pwCanvas.addEventListener("pointerup", stopCanvasPointer);
  pwCanvas.addEventListener("pointercancel", stopCanvasPointer);

  // 阻止手机长按弹出浏览器菜单；仅鼠标右键快捷切喷头
  pwCanvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (game.phase === "playing" && lastPointerType === "mouse" && e.button === 2) {
      toggleNozzle();
    }
  });

  function setNozzle(nextId) {
    if (!NOZZLES[nextId]) return;
    game.nozzle = nextId;
    playWashSfx("nozzle");
    syncPlayHud(true);
  }
  function toggleNozzle() {
    setNozzle(game.nozzle === "fan" ? "jet" : "fan");
  }

  pwFanBtn.addEventListener("click", () => setNozzle("fan"));
  pwJetBtn.addEventListener("click", () => setNozzle("jet"));
  pwRadarBtn.addEventListener("click", () => {
    save.radar = !save.radar;
    storeSave();
    syncPlayHud(true);
    showGameAlert(save.radar ? "✨ 寻污雷达已开启：残留泥巴将闪烁圈标！" : "寻污雷达已关闭", false);
  });
  pwFlipBtn.addEventListener("click", flipCharacterView);
  if (pwQuickFlipBtn) pwQuickFlipBtn.addEventListener("click", flipCharacterView);
  if (pwTouchModeBtn) {
    pwTouchModeBtn.addEventListener("click", () => {
      setTouchMode(touchMode === "spray" ? "rotate" : "spray", true);
    });
  }

  modal.querySelectorAll("button[data-turn]").forEach((btn) => {
    const dir = btn.dataset.turn;
    const onDown = (e) => { e.preventDefault(); heldTurns.add(dir); };
    const onUp = () => heldTurns.delete(dir);
    btn.addEventListener("pointerdown", onDown);
    btn.addEventListener("pointerup", onUp);
    btn.addEventListener("pointerleave", onUp);
    btn.addEventListener("pointercancel", onUp);
  });

  pwEditionList.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-ed]");
    if (!btn) return;
    save.edition = btn.dataset.ed;
    storeSave();
    game = createGameState({ editionId: save.edition, mode: save.mode, autoStart: false });
    renderStartCard();
  });

  pwStartCard.querySelectorAll("button[data-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      save.mode = btn.dataset.mode;
      storeSave();
      renderStartCard();
    });
  });

  pwStartBtn.addEventListener("click", startWashRound);
  pwPlayAgainBtn.addEventListener("click", startWashRound);
  pwBackMenuBtn.addEventListener("click", showMenuCard);
  pwRestartBtn.addEventListener("click", showMenuCard);

  function toggleSound() {
    save.sound = !save.sound;
    if (!save.sound) updateSprayAudio(false);
    storeSave();
    renderStartCard();
    syncPlayHud(true);
  }
  pwSoundBtn.addEventListener("click", toggleSound);
  pwCardSoundBtn.addEventListener("click", toggleSound);

  pwLbBtn.addEventListener("click", openLeaderboardDialog);
  pwCardLbBtn.addEventListener("click", openLeaderboardDialog);
  pwDialogClose.addEventListener("click", () => { pwDialog.hidden = true; });
  pwDialog.addEventListener("click", (e) => { if (e.target === pwDialog) pwDialog.hidden = true; });

  pwRadioChip.addEventListener("click", () => {
    getBridge().togglePlay();
    setTimeout(syncRadioChip, 120);
  });

  function syncRadioChip() {
    const rs = getBridge().getState();
    pwRadioChip.classList.toggle("live", !!rs.isPlaying);
    pwRadioTitle.textContent = rs.trackText ? `🎵 ${rs.trackText}` : "👑 听歌搓澡两不误";
  }

  let radioChipTimer = null;

  function openWash() {
    isOpen = true;
    document.body.classList.add("wash-open");
    modal.hidden = false;
    requestAnimationFrame(() => modal.classList.add("open"));
    resizeCanvas();
    syncRadioChip();
    showMenuCard();
    if (!radioChipTimer) {
      radioChipTimer = setInterval(() => {
        if (isOpen && !document.hidden) syncRadioChip();
      }, 1500);
    }
    if (!rafId && !document.hidden) {
      lastT = performance.now();
      rafId = requestAnimationFrame(gameTick);
    }
  }

  function closeWash() {
    isOpen = false;
    if (radioChipTimer) {
      clearInterval(radioChipTimer);
      radioChipTimer = null;
    }
    updateSprayAudio(false);
    pointer.active = false;
    heldKeys.clear();
    heldTurns.clear();
    document.body.classList.remove("wash-open");
    pwDialog.hidden = true;
    modal.classList.remove("open");
    setTimeout(() => { if (!isOpen) modal.hidden = true; }, 220);
    window.dispatchEvent(new Event("jam:stage-resume"));
  }

  if (elHudBtn) elHudBtn.addEventListener("click", openWash);
  if (elEntryBtn) elEntryBtn.addEventListener("click", openWash);
  if (elFab) elFab.addEventListener("click", openWash);
  pwCloseBtn.addEventListener("click", closeWash);

  addEventListener("keydown", (e) => {
    if (!isOpen) return;
    if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
    const k = (e.key || "").toLowerCase();
    if (k === "a" || k === "d" || k === "w" || k === "s" || k.startsWith("arrow")) {
      heldKeys.add(k);
    } else if (e.code === "Space" && game.phase === "playing") {
      e.preventDefault();
      toggleNozzle();
    }
  });
  addEventListener("keyup", (e) => {
    heldKeys.delete((e.key || "").toLowerCase());
  });

  addEventListener("resize", resizeCanvas);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      updateSprayAudio(false);
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    } else if (isOpen && !rafId) {
      lastT = performance.now();
      rafId = requestAnimationFrame(gameTick);
    }
  });

  syncTouchModeUi();
  syncEntryStats();

  root.JAM_PIGWASH = {
    ...exportedApi,
    open: openWash,
    close: closeWash,
    toggle: () => (isOpen ? closeWash() : openWash()),
    isOpen: () => isOpen,
    getGame: () => game,
    getSave: () => save,
    getTouchMode: () => touchMode,
    setTouchMode: (m) => setTouchMode(m, false),
  };
})(typeof window !== "undefined" ? window : globalThis);
