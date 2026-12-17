(() => {
  // --- Game Configuration ---
  const TRACK_WIDTH = 22;
  const TRACK_SEGMENTS = 360;
  const AI_COUNT = 5;
  const MAX_SPEED = 68;
  const OFFROAD_MAX_SPEED = 28;
  const ACCEL = 34;
  const BRAKE = 48;
  const DRAG = 14;
  const TURN_SPEED = 2.1;

  // --- State ---
  let totalLaps = 3;
  let gameState = "menu"; // menu | countdown | racing | finished
  let raceTime = 0;
  let countdownTimer = 0;
  let lastCountdownVal = 4;
  let lastTime = performance.now();

  const keys = { left: false, right: false, gas: false, brake: false };

  // --- Audio (Web Audio API for Safari) ---
  let audioCtx = null;
  let engineOsc = null;
  let engineGain = null;

  function initAudio() {
    if (audioCtx) {
      if (audioCtx.state === "suspended") audioCtx.resume();
      return;
    }
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    audioCtx = new AudioContext();
    engineOsc = audioCtx.createOscillator();
    engineGain = audioCtx.createGain();
    engineOsc.type = "sawtooth";
    engineOsc.frequency.value = 55;
    engineGain.gain.value = 0.0;

    const filter = audioCtx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 260;

    engineOsc.connect(filter);
    filter.connect(engineGain);
    engineGain.connect(audioCtx.destination);
    engineOsc.start();
  }

  function updateAudio(speed) {
    if (!audioCtx || !engineOsc) return;
    if (gameState !== "racing") {
      engineGain.gain.setTargetAtTime(0, audioCtx.currentTime, 0.1);
      return;
    }
    const ratio = Math.min(1, Math.abs(speed) / MAX_SPEED);
    engineOsc.frequency.setTargetAtTime(52 + ratio * 145, audioCtx.currentTime, 0.05);
    engineGain.gain.setTargetAtTime(0.03 + ratio * 0.05, audioCtx.currentTime, 0.05);
  }

  // --- DOM Elements ---
  const container = document.getElementById("game-container");
  const menuOverlay = document.getElementById("menu-overlay");
  const finishOverlay = document.getElementById("finish-overlay");
  const hud = document.getElementById("hud");
  const cockpit = document.getElementById("cockpit");
  const touchControls = document.getElementById("touch-controls");
  const countdownEl = document.getElementById("countdown");
  const steeringWheelEl = document.getElementById("steering-wheel");

  const hudPos = document.getElementById("hud-pos");
  const hudLap = document.getElementById("hud-lap");
  const hudTime = document.getElementById("hud-time");
  const hudSpeed = document.getElementById("hud-speed");
  const finishPos = document.getElementById("finish-pos");
  const finishTime = document.getElementById("finish-time");

  const minimapCanvas = document.getElementById("minimap");
  const minimapCtx = minimapCanvas.getContext("2d");

  // --- Three.js Scene ---
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x87ceeb);
  scene.fog = new THREE.Fog(0x9fd3f0, 120, 620);

  const camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.1, 1000);

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = false; // Keeps Safari mobile smooth at 60fps
  container.appendChild(renderer.domElement);

  // Lighting
  const hemiLight = new THREE.HemisphereLight(0xdff2ff, 0x3b6e38, 1.0);
  scene.add(hemiLight);

  const dirLight = new THREE.DirectionalLight(0xffffff, 1.15);
  dirLight.position.set(160, 260, 120);
  scene.add(dirLight);

  // Ground Plane
  const groundGeo = new THREE.PlaneGeometry(2400, 2400);
  const groundMat = new THREE.MeshLambertMaterial({ color: 0x3e7a35 });
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.15;
  scene.add(ground);

  // --- Build Closed Circuit Track ---
  const controlPoints = [
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, -140),
    new THREE.Vector3(60, 0, -250),
    new THREE.Vector3(190, 0, -260),
    new THREE.Vector3(280, 0, -170),
    new THREE.Vector3(230, 0, -60),
    new THREE.Vector3(150, 0, -10),
    new THREE.Vector3(180, 0, 110),
    new THREE.Vector3(120, 0, 210),
    new THREE.Vector3(15, 0, 180),
    new THREE.Vector3(-15, 0, 90),
  ];
  const trackCurve = new THREE.CatmullRomCurve3(controlPoints, true, "catmullrom", 0.5);

  const trackPoints = [];
  const trackTangents = [];
  const trackNormals = [];

  for (let i = 0; i < TRACK_SEGMENTS; i++) {
    const t = i / TRACK_SEGMENTS;
    const p = trackCurve.getPointAt(t);
    const tan = trackCurve.getTangentAt(t).normalize();
    const norm = new THREE.Vector3(-tan.z, 0, tan.x).normalize();
    trackPoints.push(p);
    trackTangents.push(tan);
    trackNormals.push(norm);
  }

  // Create Track Surface & Curbs Geometry
  function buildRibbon(width, yOffset, mat, isCurb = false, sideOffset = 0) {
    const positions = [];
    const colors = [];
    const indices = [];

    for (let i = 0; i < TRACK_SEGMENTS; i++) {
      const p = trackPoints[i];
      const n = trackNormals[i];
      const left = p.clone().addScaledVector(n, sideOffset - width / 2);
      const right = p.clone().addScaledVector(n, sideOffset + width / 2);

      positions.push(left.x, yOffset, left.z);
      positions.push(right.x, yOffset, right.z);

      if (isCurb) {
        const red = Math.floor(i / 2) % 2 === 0;
        const c = red ? [0.85, 0.14, 0.18] : [0.95, 0.95, 0.95];
        colors.push(...c, ...c);
      }
    }

    for (let i = 0; i < TRACK_SEGMENTS; i++) {
      const next = (i + 1) % TRACK_SEGMENTS;
      const a = i * 2;
      const b = i * 2 + 1;
      const c = next * 2;
      const d = next * 2 + 1;
      indices.push(a, c, b, b, c, d);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    if (isCurb) {
      geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    }
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mat);
    scene.add(mesh);
  }

  // Asphalt Road
  buildRibbon(TRACK_WIDTH, 0.0, new THREE.MeshLambertMaterial({ color: 0x2c323b }));
  // Dashed center line
  const lineMat = new THREE.MeshBasicMaterial({ color: 0xe2e8f0 });
  const dashGeo = new THREE.PlaneGeometry(0.45, 3.6);
  dashGeo.rotateX(-Math.PI / 2);
  for (let i = 0; i < TRACK_SEGMENTS; i += 4) {
    const dash = new THREE.Mesh(dashGeo, lineMat);
    const p = trackPoints[i];
    const t = trackTangents[i];
    dash.position.set(p.x, 0.02, p.z);
    dash.rotation.y = Math.atan2(t.x, t.z);
    scene.add(dash);
  }

  // Curbs on both edges
  const curbMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  buildRibbon(1.6, 0.03, curbMat, true, -(TRACK_WIDTH / 2 + 0.8));
  buildRibbon(1.6, 0.03, curbMat, true, TRACK_WIDTH / 2 + 0.8);

  // Start / Finish Line & Gantry
  const startP = trackPoints[0];
  const startT = trackTangents[0];
  const startAngle = Math.atan2(startT.x, startT.z);

  const checkerCanvas = document.createElement("canvas");
  checkerCanvas.width = 256;
  checkerCanvas.height = 64;
  const cctx = checkerCanvas.getContext("2d");
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 16; x++) {
      cctx.fillStyle = (x + y) % 2 === 0 ? "#ffffff" : "#111111";
      cctx.fillRect(x * 16, y * 16, 16, 16);
    }
  }
  const checkerTex = new THREE.CanvasTexture(checkerCanvas);
  const startLine = new THREE.Mesh(
    new THREE.PlaneGeometry(TRACK_WIDTH, 4),
    new THREE.MeshBasicMaterial({ map: checkerTex })
  );
  startLine.rotation.x = -Math.PI / 2;
  startLine.rotation.z = startAngle;
  startLine.position.set(startP.x, 0.04, startP.z);
  scene.add(startLine);

  const gantryGroup = new THREE.Group();
  const pillarGeo = new THREE.BoxGeometry(1.2, 10, 1.2);
  const pillarMat = new THREE.MeshLambertMaterial({ color: 0xd1d5db });
  const leftPillar = new THREE.Mesh(pillarGeo, pillarMat);
  leftPillar.position.set(-TRACK_WIDTH / 2 - 2.2, 5, 0);
  const rightPillar = new THREE.Mesh(pillarGeo, pillarMat);
  rightPillar.position.set(TRACK_WIDTH / 2 + 2.2, 5, 0);
  const banner = new THREE.Mesh(
    new THREE.BoxGeometry(TRACK_WIDTH + 6, 2.2, 1.4),
    new THREE.MeshLambertMaterial({ color: 0xe63946 })
  );
  banner.position.set(0, 9.2, 0);
  gantryGroup.add(leftPillar, rightPillar, banner);
  gantryGroup.position.copy(startP);
  gantryGroup.rotation.y = startAngle;
  scene.add(gantryGroup);

  // --- Barriers ---
  const barrierMat = new THREE.MeshLambertMaterial({ color: 0xcbd5e1 });
  const barrierGeo = new THREE.BoxGeometry(0.6, 1.3, 6.2);
  for (let i = 0; i < TRACK_SEGMENTS; i += 3) {
    const p = trackPoints[i];
    const n = trackNormals[i];
    const t = trackTangents[i];
    const ang = Math.atan2(t.x, t.z);
    for (const side of [-1, 1]) {
      const b = new THREE.Mesh(barrierGeo, barrierMat);
      b.position.copy(p).addScaledVector(n, side * (TRACK_WIDTH / 2 + 3.2));
      b.position.y = 0.65;
      b.rotation.y = ang;
      scene.add(b);
    }
  }

  // --- Scenery: Distant Mountains ---
  const mountainMat = new THREE.MeshLambertMaterial({ color: 0x566c7a });
  const snowMat = new THREE.MeshLambertMaterial({ color: 0xeef4f8 });
  for (let i = 0; i < 36; i++) {
    const ang = (i / 36) * Math.PI * 2;
    const dist = 420 + Math.random() * 140;
    const h = 75 + Math.random() * 115;
    const r = 65 + Math.random() * 55;
    const m = new THREE.Mesh(new THREE.ConeGeometry(r, h, 6), mountainMat);
    m.position.set(110 + Math.cos(ang) * dist, h / 2 - 2, -20 + Math.sin(ang) * dist);
    scene.add(m);

    const cap = new THREE.Mesh(new THREE.ConeGeometry(r * 0.34, h * 0.34, 6), snowMat);
    cap.position.set(m.position.x, h * 0.83 - 2, m.position.z);
    scene.add(cap);
  }

  // --- Scenery: Trees & Shrubbery ---
  const trunkMat = new THREE.MeshLambertMaterial({ color: 0x5c3a21 });
  const pineMat = new THREE.MeshLambertMaterial({ color: 0x1f5c2e });
  const bushMat = new THREE.MeshLambertMaterial({ color: 0x2f7d32 });
  const trunkGeo = new THREE.CylinderGeometry(0.45, 0.65, 4, 6);
  const pineGeo = new THREE.ConeGeometry(3.6, 10, 7);
  const bushGeo = new THREE.DodecahedronGeometry(1.8, 0);

  function addTree(x, z, scale = 1) {
    const g = new THREE.Group();
    const tr = new THREE.Mesh(trunkGeo, trunkMat);
    tr.position.y = 2;
    const foliage = new THREE.Mesh(pineGeo, pineMat);
    foliage.position.y = 7.5;
    g.add(tr, foliage);
    g.position.set(x, 0, z);
    g.scale.setScalar(scale);
    scene.add(g);
  }

  for (let i = 0; i < TRACK_SEGMENTS; i += 2) {
    const p = trackPoints[i];
    const n = trackNormals[i];
    for (const side of [-1, 1]) {
      // Skip right around the start/finish grandstands
      if (i < 16 || i > TRACK_SEGMENTS - 16) continue;
      if (Math.random() < 0.65) {
        const offset = TRACK_WIDTH / 2 + 12 + Math.random() * 55;
        const pos = p.clone().addScaledVector(n, side * offset);
        addTree(pos.x, pos.z, 0.85 + Math.random() * 0.8);
      }
      if (Math.random() < 0.5) {
        const offset = TRACK_WIDTH / 2 + 5.5 + Math.random() * 5;
        const pos = p.clone().addScaledVector(n, side * offset);
        const bush = new THREE.Mesh(bushGeo, bushMat);
        bush.position.set(pos.x, 0.9, pos.z);
        bush.scale.setScalar(0.6 + Math.random() * 0.7);
        scene.add(bush);
      }
    }
  }

  // --- Scenery: Grandstands, Spectators & Buildings ---
  const spectators = [];
  const spectatorColors = [0xff4757, 0xffd32a, 0x1e90ff, 0xffffff, 0x2ed573, 0xff7f50];

  function createGrandstand(segIndex, side) {
    const p = trackPoints[segIndex];
    const n = trackNormals[segIndex];
    const t = trackTangents[segIndex];
    const group = new THREE.Group();

    const base = new THREE.Mesh(
      new THREE.BoxGeometry(10, 6, 36),
      new THREE.MeshLambertMaterial({ color: 0x475569 })
    );
    base.position.set(side * 2, 3, 0);
    group.add(base);

    const roof = new THREE.Mesh(
      new THREE.BoxGeometry(12, 0.6, 38),
      new THREE.MeshLambertMaterial({ color: 0xe2e8f0 })
    );
    roof.position.set(side * 1.5, 10.5, 0);
    group.add(roof);

    // Spectators sitting on steps
    const specGeo = new THREE.BoxGeometry(0.9, 1.3, 0.9);
    for (let row = 0; row < 3; row++) {
      for (let z = -15; z <= 15; z += 2.2) {
        if (Math.random() < 0.15) continue;
        const color = spectatorColors[Math.floor(Math.random() * spectatorColors.length)];
        const s = new THREE.Mesh(specGeo, new THREE.MeshLambertMaterial({ color }));
        const baseY = 6.7 + row * 0.75;
        s.position.set(side * (row * 1.8 - 1), baseY, z);
        group.add(s);
        spectators.push({ mesh: s, baseY, phase: Math.random() * Math.PI * 2 });
      }
    }

    group.position.copy(p).addScaledVector(n, side * (TRACK_WIDTH / 2 + 12));
    group.rotation.y = Math.atan2(t.x, t.z);
    scene.add(group);
  }

  createGrandstand(6, 1);
  createGrandstand(6, -1);
  createGrandstand(120, 1);
  createGrandstand(250, -1);

  // City / Pit Buildings in the distance
  const buildingColors = [0x64748b, 0x475569, 0x94a3b8, 0x334155];
  const buildingSpots = [
    [55, -75, 18, 22, 18],
    [85, -135, 22, 34, 22],
    [120, -155, 16, 46, 16],
    [110, 65, 24, 18, 20],
    [-65, -25, 22, 26, 28],
    [-70, 50, 18, 16, 22],
  ];
  buildingSpots.forEach(([x, z, w, h, d]) => {
    const col = buildingColors[Math.floor(Math.random() * buildingColors.length)];
    const b = new THREE.Mesh(
      new THREE.BoxGeometry(w, h, d),
      new THREE.MeshLambertMaterial({ color: col })
    );
    b.position.set(x, h / 2, z);
    scene.add(b);
  });

  // --- Cars ---
  function createCarMesh(color) {
    const car = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(2.1, 0.75, 4.4),
      new THREE.MeshLambertMaterial({ color })
    );
    body.position.y = 0.65;
    car.add(body);

    const cabin = new THREE.Mesh(
      new THREE.BoxGeometry(1.6, 0.55, 1.9),
      new THREE.MeshLambertMaterial({ color: 0x1e293b })
    );
    cabin.position.set(0, 1.25, -0.2);
    car.add(cabin);

    const wing = new THREE.Mesh(
      new THREE.BoxGeometry(2.1, 0.16, 0.6),
      new THREE.MeshLambertMaterial({ color: 0x111827 })
    );
    wing.position.set(0, 1.35, -1.9);
    car.add(wing);

    const wheelGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.35, 10);
    wheelGeo.rotateZ(Math.PI / 2);
    const wheelMat = new THREE.MeshLambertMaterial({ color: 0x111111 });
    [
      [-1.08, 0.42, 1.35],
      [1.08, 0.42, 1.35],
      [-1.08, 0.42, -1.35],
      [1.08, 0.42, -1.35],
    ].forEach(([wx, wy, wz]) => {
      const w = new THREE.Mesh(wheelGeo, wheelMat);
      w.position.set(wx, wy, wz);
      car.add(w);
    });
    return car;
  }

  const player = {
    pos: new THREE.Vector3(),
    heading: 0,
    speed: 0,
    steer: 0,
    segIndex: 0,
    lap: 1,
    progress: 0,
    lastT: 0,
  };

  const aiColors = [0x1e90ff, 0x2ed573, 0xffd32a, 0xff7f50, 0x9b59b6];
  const aiCars = [];

  for (let i = 0; i < AI_COUNT; i++) {
    const mesh = createCarMesh(aiColors[i % aiColors.length]);
    scene.add(mesh);
    aiCars.push({
      mesh,
      t: 0,
      laneOffset: 0,
      targetLane: 0,
      baseSpeed: 0,
      lap: 1,
      progress: 0,
      finished: false,
      finishTime: 0,
    });
  }

  function resetRace() {
    raceTime = 0;
    countdownTimer = 3.2;
    lastCountdownVal = 4;

    // Place player at the back of the grid
    const pIdx = (TRACK_SEGMENTS - 6) % TRACK_SEGMENTS;
    const pPos = trackPoints[pIdx];
    const pTan = trackTangents[pIdx];
    const pNorm = trackNormals[pIdx];

    player.pos.copy(pPos).addScaledVector(pNorm, 3.5);
    player.heading = Math.atan2(pTan.x, pTan.z);
    player.speed = 0;
    player.steer = 0;
    player.segIndex = pIdx;
    player.lap = 1;
    player.progress = -0.02;
    player.lastT = pIdx / TRACK_SEGMENTS;

    // Place AI cars ahead in a staggered 2x3 grid
    aiCars.forEach((ai, i) => {
      const startSeg = (TRACK_SEGMENTS - 2 - i * 1.6 + TRACK_SEGMENTS) % TRACK_SEGMENTS;
      ai.t = startSeg / TRACK_SEGMENTS;
      ai.laneOffset = i % 2 === 0 ? -3.8 : 3.8;
      ai.targetLane = ai.laneOffset;
      ai.baseSpeed = 0.088 + i * 0.0055 + Math.random() * 0.004; // normalized track progress/sec
      ai.lap = 1;
      ai.progress = ai.t - 1;
      ai.finished = false;
      ai.finishTime = 0;
      positionAiMesh(ai);
    });

    updateCamera();
  }

  function positionAiMesh(ai) {
    const idxFloat = ai.t * TRACK_SEGMENTS;
    const i0 = Math.floor(idxFloat) % TRACK_SEGMENTS;
    const p = trackPoints[i0];
    const n = trackNormals[i0];
    const t = trackTangents[i0];
    ai.mesh.position.copy(p).addScaledVector(n, ai.laneOffset);
    ai.mesh.rotation.y = Math.atan2(t.x, t.z);
  }

  function findClosestSegment(pos, hintIndex) {
    let bestIdx = hintIndex;
    let bestDistSq = Infinity;
    for (let offset = -18; offset <= 18; offset++) {
      const idx = (hintIndex + offset + TRACK_SEGMENTS) % TRACK_SEGMENTS;
      const d = pos.distanceToSquared(trackPoints[idx]);
      if (d < bestDistSq) {
        bestDistSq = d;
        bestIdx = idx;
      }
    }
    return { idx: bestIdx, dist: Math.sqrt(bestDistSq) };
  }

  function updateCamera() {
    camera.position.set(player.pos.x, 1.85, player.pos.z);
    const lookX = player.pos.x + Math.sin(player.heading) * 30;
    const lookZ = player.pos.z + Math.cos(player.heading) * 30;
    camera.lookAt(lookX, 1.55, lookZ);
  }

  function formatTime(sec) {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    const d = Math.floor((sec % 1) * 10);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${d}`;
  }

  function ordinal(n) {
    if (n === 1) return "1st";
    if (n === 2) return "2nd";
    if (n === 3) return "3rd";
    return `${n}th`;
  }

  function drawMinimap() {
    const w = minimapCanvas.width;
    const h = minimapCanvas.height;
    minimapCtx.clearRect(0, 0, w, h);

    const scale = 0.22;
    const ox = w * 0.28;
    const oy = h * 0.56;

    minimapCtx.strokeStyle = "rgba(255,255,255,0.45)";
    minimapCtx.lineWidth = 4;
    minimapCtx.beginPath();
    for (let i = 0; i < TRACK_SEGMENTS; i += 3) {
      const p = trackPoints[i];
      const mx = ox + p.x * scale;
      const my = oy + p.z * scale;
      if (i === 0) minimapCtx.moveTo(mx, my);
      else minimapCtx.lineTo(mx, my);
    }
    minimapCtx.closePath();
    minimapCtx.stroke();

    // AI dots
    aiCars.forEach((ai) => {
      minimapCtx.fillStyle = "#38bdf8";
      minimapCtx.beginPath();
      minimapCtx.arc(ox + ai.mesh.position.x * scale, oy + ai.mesh.position.z * scale, 3, 0, Math.PI * 2);
      minimapCtx.fill();
    });

    // Player dot
    minimapCtx.fillStyle = "#ff4757";
    minimapCtx.beginPath();
    minimapCtx.arc(ox + player.pos.x * scale, oy + player.pos.z * scale, 4, 0, Math.PI * 2);
    minimapCtx.fill();
  }

  // --- Main Loop ---
  function update(dt) {
    // Animate spectators
    const timeSec = performance.now() * 0.005;
    for (let i = 0; i < spectators.length; i++) {
      const s = spectators[i];
      s.mesh.position.y = s.baseY + Math.abs(Math.sin(timeSec + s.phase)) * 0.25;
    }

    if (gameState === "menu") {
      // Gentle scenic camera orbit while in menu
      const t = (performance.now() * 0.00003) % 1;
      const p = trackCurve.getPointAt(t);
      const tan = trackCurve.getTangentAt(t);
      camera.position.set(p.x, 4.5, p.z);
      camera.lookAt(p.x + tan.x * 40, 2.2, p.z + tan.z * 40);
      return;
    }

    if (gameState === "countdown") {
      countdownTimer -= dt;
      const val = Math.ceil(countdownTimer);
      if (val !== lastCountdownVal && val > 0) {
        lastCountdownVal = val;
        countdownEl.textContent = val;
      }
      if (countdownTimer <= 0) {
        gameState = "racing";
        countdownEl.textContent = "GO!";
        setTimeout(() => countdownEl.classList.add("hidden"), 650);
      }
      updateCamera();
      drawMinimap();
      return;
    }

    if (gameState === "racing") {
      raceTime += dt;

      // Player steering
      const steerInput = (keys.left ? 1 : 0) - (keys.right ? 1 : 0);
      player.steer += (steerInput - player.steer) * Math.min(1, dt * 10);
      steeringWheelEl.style.transform = `rotate(${-player.steer * 65}deg)`;

      // Check track distance
      const closest = findClosestSegment(player.pos, player.segIndex);
      player.segIndex = closest.idx;
      const onOffroad = closest.dist > TRACK_WIDTH / 2 + 0.8;
      const maxSpd = onOffroad ? OFFROAD_MAX_SPEED : MAX_SPEED;

      if (keys.gas) {
        player.speed += ACCEL * dt;
      } else if (keys.brake) {
        player.speed -= BRAKE * dt;
      } else {
        const drag = Math.sign(player.speed) * DRAG * dt;
        player.speed = Math.abs(drag) > Math.abs(player.speed) ? 0 : player.speed - drag;
      }
      player.speed = Math.max(-14, Math.min(maxSpd, player.speed));

      // Turning scales with speed
      const speedFactor = Math.min(1, Math.abs(player.speed) / 14);
      const dir = player.speed >= 0 ? 1 : -1;
      player.heading += player.steer * TURN_SPEED * speedFactor * dir * dt;

      player.pos.x += Math.sin(player.heading) * player.speed * dt;
      player.pos.z += Math.cos(player.heading) * player.speed * dt;

      // Keep inside outer barriers
      const centerP = trackPoints[player.segIndex];
      const norm = trackNormals[player.segIndex];
      const delta = player.pos.clone().sub(centerP);
      const lateral = delta.dot(norm);
      const maxLat = TRACK_WIDTH / 2 + 2.4;
      if (Math.abs(lateral) > maxLat) {
        player.pos.addScaledVector(norm, -Math.sign(lateral) * (Math.abs(lateral) - maxLat));
        player.speed *= 0.72;
      }

      // Lap tracking
      const newT = player.segIndex / TRACK_SEGMENTS;
      let dT = newT - player.lastT;
      if (dT < -0.5) dT += 1;
      if (dT > 0.5) dT -= 1;
      player.progress += dT;
      player.lastT = newT;
      player.lap = Math.max(1, Math.min(totalLaps, Math.floor(player.progress) + 1));

      // AI Cars update
      aiCars.forEach((ai) => {
        if (Math.random() < dt * 0.4) {
          ai.targetLane = (Math.random() - 0.5) * (TRACK_WIDTH - 8);
        }
        ai.laneOffset += (ai.targetLane - ai.laneOffset) * Math.min(1, dt * 1.5);
        const speedJitter = 0.94 + Math.sin(raceTime * 1.3 + ai.baseSpeed * 100) * 0.08;
        const step = ai.baseSpeed * speedJitter * dt;
        ai.t = (ai.t + step) % 1;
        ai.progress += step;
        ai.lap = Math.max(1, Math.floor(ai.progress) + 1);
        positionAiMesh(ai);
      });

      // Calculate Position
      let rank = 1;
      aiCars.forEach((ai) => {
        if (ai.progress > player.progress) rank++;
      });

      // Update HUD
      hudPos.textContent = `${rank} / ${AI_COUNT + 1}`;
      hudLap.textContent = `${player.lap} / ${totalLaps}`;
      hudTime.textContent = formatTime(raceTime);
      hudSpeed.textContent = Math.abs(Math.round(player.speed * 3.1));

      updateCamera();
      drawMinimap();
      updateAudio(player.speed);

      // Finish check
      if (player.progress >= totalLaps) {
        gameState = "finished";
        finishPos.textContent = ordinal(rank);
        finishTime.textContent = formatTime(raceTime);
        hud.classList.add("hidden");
        cockpit.classList.add("hidden");
        touchControls.classList.add("hidden");
        finishOverlay.classList.remove("hidden");
        updateAudio(0);
      }
    }
  }

  function animate(now) {
    requestAnimationFrame(animate);
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;
    update(dt);
    renderer.render(scene, camera);
  }

  // --- Events ---
  document.querySelectorAll(".lap-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".lap-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      totalLaps = parseInt(btn.dataset.laps, 10);
    });
  });

  function startRace() {
    initAudio();
    resetRace();
    menuOverlay.classList.add("hidden");
    finishOverlay.classList.add("hidden");
    hud.classList.remove("hidden");
    cockpit.classList.remove("hidden");
    touchControls.classList.remove("hidden");
    countdownEl.textContent = "3";
    countdownEl.classList.remove("hidden");
    gameState = "countdown";
  }

  document.getElementById("start-btn").addEventListener("click", startRace);
  document.getElementById("restart-btn").addEventListener("click", startRace);

  window.addEventListener("keydown", (e) => {
    if (e.code === "ArrowUp" || e.code === "KeyW") keys.gas = true;
    if (e.code === "ArrowDown" || e.code === "KeyS") keys.brake = true;
    if (e.code === "ArrowLeft" || e.code === "KeyA") keys.left = true;
    if (e.code === "ArrowRight" || e.code === "KeyD") keys.right = true;
  });
  window.addEventListener("keyup", (e) => {
    if (e.code === "ArrowUp" || e.code === "KeyW") keys.gas = false;
    if (e.code === "ArrowDown" || e.code === "KeyS") keys.brake = false;
    if (e.code === "ArrowLeft" || e.code === "KeyA") keys.left = false;
    if (e.code === "ArrowRight" || e.code === "KeyD") keys.right = false;
  });

  // Mobile Touch Bindings
  const bindTouch = (id, key) => {
    const el = document.getElementById(id);
    const on = (e) => { e.preventDefault(); keys[key] = true; };
    const off = (e) => { e.preventDefault(); keys[key] = false; };
    el.addEventListener("touchstart", on, { passive: false });
    el.addEventListener("touchend", off, { passive: false });
    el.addEventListener("touchcancel", off, { passive: false });
  };
  bindTouch("btn-left", "left");
  bindTouch("btn-right", "right");
  bindTouch("btn-gas", "gas");
  bindTouch("btn-brake", "brake");

  window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // Start rendering loop
  requestAnimationFrame(animate);
})();