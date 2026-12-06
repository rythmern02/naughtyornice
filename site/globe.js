// The snow globe: Santa and the six elves (sculpted in Blender, art/build_figures.py) inside a
// glass globe on a lacquered base. Drag to turn it; flick it and the snow swirls. Every sale that
// lands on the Hedera ledger shakes it, and the elf that sold hops.
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/** Hat colours an elf can inherit, picked by its genome hash. */
const HATS = [0xa3171a, 0x2c6a49, 0x6f4a8e, 0xc9a45c, 0x1f4e79, 0xb5562a];
const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const R = 2; // globe radius
const C = new THREE.Vector3(0, 2.35, 0); // globe centre
const FLOOR = 1.42; // snow floor inside the globe

const brass = () => new THREE.MeshPhysicalMaterial({ color: 0xc9a465, metalness: 1, roughness: 0.26, clearcoat: 0.3 });

/** Swap the exported materials for physical ones: velvet sheen, fur, glossy leather. */
export function dress(root, hatColor) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    const src = o.material;
    const name = src.name;
    const base = src.color.clone();
    let m;
    if (["coat", "hat", "tunic", "mitten", "stripe"].includes(name)) {
      m = new THREE.MeshPhysicalMaterial({ color: name === "hat" && hatColor !== undefined ? new THREE.Color(hatColor) : base, roughness: 0.62, sheen: 1, sheenRoughness: 0.45 });
      m.sheenColor = m.color.clone().multiplyScalar(1.6);
    } else if (name === "fur") {
      m = new THREE.MeshPhysicalMaterial({ color: base, roughness: 1, sheen: 0.8, sheenRoughness: 0.7, sheenColor: new THREE.Color(0xffffff) });
    } else if (name === "skin" || name === "cheek" || name === "nose") {
      m = new THREE.MeshPhysicalMaterial({ color: base, roughness: 0.5, sheen: 0.3, sheenColor: new THREE.Color(0xffc8b4), clearcoat: 0.06 });
    } else if (name === "eye" || name === "leather" || name === "book") {
      m = new THREE.MeshPhysicalMaterial({ color: base, roughness: name === "book" ? 0.4 : 0.2, clearcoat: 1, clearcoatRoughness: 0.12 });
    } else if (name === "brass") {
      m = brass();
    } else {
      m = new THREE.MeshStandardMaterial({ color: base, roughness: 0.85 });
    }
    m.name = name;
    o.material = m;
  });
  return root;
}

let figures;
/** Santa and the elf, loaded once: the page may warm this before the globe is built. */
export function loadFigures() {
  figures ??= (async () => {
    const draco = new DRACOLoader().setDecoderPath("https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/gltf/");
    const loader = new GLTFLoader().setDRACOLoader(draco);
    const [santa, elf] = await Promise.all([loader.loadAsync("/site/assets/santa.glb"), loader.loadAsync("/site/assets/elf.glb")]);
    return { santa: santa.scene, elf: elf.scene };
  })();
  return figures;
}

/** Scale an object so it is `height` tall and stands on y = 0. */
function fit(obj, height) {
  const box = new THREE.Box3().setFromObject(obj);
  const s = height / (box.max.y - box.min.y);
  obj.scale.setScalar(s);
  obj.position.y = -box.min.y * s;
  return obj;
}

/** The engraved brass plaque on the front of the base. */
function plaque() {
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 160;
  const g = c.getContext("2d");
  const grad = g.createLinearGradient(0, 0, 0, 160);
  grad.addColorStop(0, "#e6c98f");
  grad.addColorStop(0.5, "#b8904f");
  grad.addColorStop(1, "#8c6a35");
  g.fillStyle = grad;
  g.fillRect(0, 0, 1024, 160);
  g.strokeStyle = "rgba(40,26,8,.55)";
  g.lineWidth = 4;
  g.strokeRect(14, 14, 996, 132);
  g.fillStyle = "rgba(36,22,6,.88)";
  g.textAlign = "center";
  g.font = "500 64px 'Instrument Serif', Georgia, serif";
  g.fillText("Naughty  or  Nice", 512, 92);
  g.font = "500 22px 'Geist Mono', monospace";
  g.fillText("HEDERA · EVERY SIX HOURS", 512, 130);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** A small timber workshop with warm windows, a snowy roof and a smoking chimney. */
function cottage() {
  const g = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ color: 0x5a3422, roughness: 0.8 });
  const trim = new THREE.MeshStandardMaterial({ color: 0x2b1810, roughness: 0.7 });
  const snow = new THREE.MeshStandardMaterial({ color: 0xf6f8fb, roughness: 0.95 });
  const glow = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.62, 0.28).multiplyScalar(4) });
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.5, 0.56), wood);
  body.position.y = 0.25;
  g.add(body);
  // gable roof: a triangular prism, then a thick snow cap on each slope
  const roof = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.0, 3, 1), trim);
  roof.rotation.z = Math.PI / 2;
  roof.rotation.y = Math.PI / 2;
  roof.scale.set(1, 1, 0.62);
  roof.position.y = 0.62;
  g.add(roof);
  for (const s of [-1, 1]) {
    const cap = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.07, 0.44), snow);
    cap.position.set(0, 0.66, s * 0.17);
    cap.rotation.x = s * 0.62;
    g.add(cap);
  }
  for (const x of [-0.24, 0.24]) {
    const win = new THREE.Mesh(new THREE.PlaneGeometry(0.15, 0.15), glow);
    win.position.set(x, 0.29, 0.281);
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.19, 0.01), trim);
    frame.position.set(x, 0.29, 0.276);
    g.add(frame, win);
  }
  const door = new THREE.Mesh(new THREE.PlaneGeometry(0.15, 0.28), trim);
  door.position.set(0, 0.14, 0.281);
  g.add(door);
  const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.26, 0.1), new THREE.MeshStandardMaterial({ color: 0x6b3b2c, roughness: 0.9 }));
  chimney.position.set(0.26, 0.8, -0.08);
  g.add(chimney);
  const light = new THREE.PointLight(0xffa24a, 1.6, 1.6, 2);
  light.position.set(0, 0.3, 0.45);
  g.add(light);
  g.traverse((o) => {
    if (o.isMesh) o.castShadow = o.receiveShadow = true;
  });
  g.userData.chimneyTop = new THREE.Vector3(0.26, 0.95, -0.08);
  return g;
}

/** Soft additive halos: the glow around each little light, without a post-processing pass. */
function halos(points, colors, size, twinkle = true) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(points.flatMap((v) => [v.x, v.y, v.z]), 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(colors.flatMap((c) => [c.r, c.g, c.b]), 3));
  g.setAttribute("phase", new THREE.Float32BufferAttribute(points.map(() => Math.random() * 6.28), 1));
  const m = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uPx: { value: Math.min(2, window.devicePixelRatio) }, uSize: { value: size }, uTw: { value: twinkle ? 1 : 0 }, uBoost: { value: 1 } },
    vertexShader: `attribute vec3 color; attribute float phase; uniform float uTime, uPx, uSize, uTw; varying vec3 vC; varying float vK;
      void main(){ vec4 mv = modelViewMatrix * vec4(position,1.); gl_Position = projectionMatrix * mv;
        vK = mix(1., .35 + .65 * max(0., sin(uTime * 2.1 + phase)), uTw); vC = color;
        gl_PointSize = uSize * uPx * (60. / -mv.z); }`,
    fragmentShader: `uniform float uBoost; varying vec3 vC; varying float vK;
      void main(){ float d = length(gl_PointCoord - .5) * 2.; float core = smoothstep(.22, 0., d); float glow = pow(max(0., 1. - d), 2.6) * .55;
        gl_FragColor = vec4(vC * (core + glow) * vK * uBoost, 1.); }`,
  });
  const pts = new THREE.Points(g, m);
  pts.renderOrder = 4;
  return pts;
}

/** Warm fairy lights wound round a pine, as instanced bulbs (each twinkles on its own phase). */
function fairyLights(height, baseW, count = 26) {
  const cols = [new THREE.Color(1, 0.72, 0.36), new THREE.Color(1, 0.42, 0.3), new THREE.Color(1, 0.9, 0.7)];
  const mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.022, 8, 6), new THREE.MeshBasicMaterial({ toneMapped: false }), count);
  const m = new THREE.Matrix4();
  const phase = [];
  for (let i = 0; i < count; i++) {
    const t = i / count;
    const y = 0.18 + t * height * 0.82;
    const w = baseW * (1 - t * 0.92) + 0.015;
    const a = t * Math.PI * 2 * 3.2;
    m.makeTranslation(Math.cos(a) * w, y, Math.sin(a) * w);
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, cols[i % 3].clone().multiplyScalar(5));
    phase.push(Math.random() * 6.28);
  }
  mesh.userData = { phase, base: cols.map((c) => c.clone().multiplyScalar(5)) };
  const pts = [];
  const pc = [];
  const v = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    mesh.getMatrixAt(i, m);
    pts.push(v.setFromMatrixPosition(m).clone());
    pc.push(cols[i % 3]);
  }
  mesh.userData.halo = halos(pts, pc, 1.5);
  return mesh;
}

export async function createGlobe(canvas, { elves = [], onSelect } = {}) {
  const BG = 0x08080a;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.setClearColor(BG, 1);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BG);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
  scene.environmentIntensity = 0.7;
  const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 100);

  // light: a warm key from above-left, a cold rim from behind, a lantern glow inside the globe
  const key = new THREE.SpotLight(0xfff0dc, 160, 30, Math.PI / 7, 0.7, 1.4);
  key.position.set(-4, 9, 6);
  key.target.position.copy(C);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.bias = -0.0005;
  key.shadow.radius = 5;
  scene.add(key, key.target);
  const rim = new THREE.DirectionalLight(0xbcd2ff, 2.4);
  rim.position.set(5, 6, -6);
  scene.add(rim);
  const fill = new THREE.DirectionalLight(0xffe2c4, 0.5);
  fill.position.set(5, 2, 7);
  scene.add(fill);
  const lantern = new THREE.PointLight(0xffb468, 4, 4, 2);
  lantern.position.set(0, 2.6, 0.9);
  scene.add(lantern);

  const world = new THREE.Group(); // turns with the pointer
  scene.add(world);

  // ---- the base: black lacquer turned on a lathe, with brass rings and a plaque
  const lacquer = new THREE.MeshPhysicalMaterial({ color: 0x0c0c0e, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.08, metalness: 0.1 });
  const prof = [
    [0, 0], [2.05, 0], [2.12, 0.05], [2.12, 0.16], [2.02, 0.22], [1.9, 0.3], [1.86, 0.62], [1.95, 0.7], [1.95, 0.8],
    [1.84, 0.86], [1.76, 1.2], [1.8, 1.32], [1.8, 1.46], [0, 1.46],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  const base = new THREE.Mesh(new THREE.LatheGeometry(prof, 128), lacquer);
  base.castShadow = base.receiveShadow = true;
  world.add(base);
  for (const [r, y, t] of [[2.1, 0.11, 0.035], [1.94, 0.75, 0.03], [1.79, 1.39, 0.03]]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r, t, 12, 160), brass());
    ring.rotation.x = Math.PI / 2;
    ring.position.y = y;
    world.add(ring);
  }
  const plate = new THREE.Mesh(
    new THREE.CylinderGeometry(1.885, 1.885, 0.3, 64, 1, true, -0.62, 1.24),
    new THREE.MeshPhysicalMaterial({ map: plaque(), metalness: 0.85, roughness: 0.32, clearcoat: 0.4 }),
  );
  plate.position.y = 0.47;
  world.add(plate);

  // ---- inside: a snow mound, little pines, Santa and the elves
  const snowMat = new THREE.MeshStandardMaterial({ color: 0xf1f4f8, roughness: 0.95 });
  const moundR = Math.sqrt(R * R - (FLOOR - C.y) ** 2) - 0.02;
  const mound = new THREE.CircleGeometry(moundR, 96);
  mound.rotateX(-Math.PI / 2);
  {
    const p = mound.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const z = p.getZ(i);
      const r = Math.hypot(x, z) / moundR;
      p.setY(i, FLOOR + (1 - r * r) * 0.16 + Math.sin(x * 3.1) * Math.cos(z * 2.7) * 0.025 * (1 - r));
    }
    mound.computeVertexNormals();
  }
  const moundMesh = new THREE.Mesh(mound, snowMat);
  moundMesh.receiveShadow = true;
  world.add(moundMesh);
  const groundY = (x, z) => {
    const r = Math.hypot(x, z) / moundR;
    return FLOOR + (1 - r * r) * 0.16;
  };

  const pineMat = new THREE.MeshStandardMaterial({ color: 0x1f3b2f, roughness: 0.8 });
  const capMat = new THREE.MeshStandardMaterial({ color: 0xf4f7fb, roughness: 0.9 });
  const twinklers = [];
  const haloList = [];
  for (const [x, z, hgt] of [[-1.0, -1.0, 1.15], [1.05, -0.95, 1.25], [-1.45, -0.3, 0.8], [1.5, -0.2, 0.75]]) {
    const tree = new THREE.Group();
    for (let t = 0; t < 3; t++) {
      const w = (1 - t / 3.6) * hgt * 0.34;
      const cone = new THREE.Mesh(new THREE.ConeGeometry(w, hgt * 0.42, 14), pineMat);
      cone.position.y = 0.12 + t * hgt * 0.22 + hgt * 0.2;
      cone.castShadow = true;
      const cap = new THREE.Mesh(new THREE.ConeGeometry(w * 0.8, hgt * 0.13, 14), capMat);
      cap.position.y = cone.position.y + hgt * 0.15;
      tree.add(cone, cap);
    }
    const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.05), new THREE.MeshBasicMaterial({ color: 0xffd79a }));
    star.position.y = 0.12 + hgt * 0.95;
    star.material.color.multiplyScalar(5);
    star.material.toneMapped = false;
    tree.add(star);
    const bulbs = fairyLights(hgt, hgt * 0.36);
    tree.add(bulbs, bulbs.userData.halo);
    twinklers.push(bulbs);
    haloList.push(bulbs.userData.halo);
    const starHalo = halos([star.position.clone()], [new THREE.Color(1, 0.84, 0.55)], 4.2, false);
    tree.add(starHalo);
    haloList.push(starHalo);
    tree.position.set(x, groundY(x, z) - 0.05, z);
    world.add(tree);
  }

  const house = cottage();
  {
    const wh = halos([new THREE.Vector3(-0.24, 0.29, 0.3), new THREE.Vector3(0.24, 0.29, 0.3)], [new THREE.Color(1, 0.6, 0.25), new THREE.Color(1, 0.6, 0.25)], 5.5, false);
    house.add(wh);
    haloList.push(wh);
  }
  house.position.set(0.05, groundY(0.05, -1.12) - 0.03, -1.12);
  world.add(house);
  // chimney smoke: a few soft puffs that rise, drift and fade
  const smokeTex = (() => {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d");
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, "rgba(255,255,255,.55)");
    gr.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = gr;
    g.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  })();
  const puffs = Array.from({ length: 7 }, (_, i) => {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: smokeTex, transparent: true, depthWrite: false, opacity: 0 }));
    sp.userData.t = i / 7;
    house.add(sp);
    return sp;
  });

  // a glossy studio floor that catches the key light and the globe's shadow
  const floor = new THREE.Mesh(
    new THREE.CircleGeometry(9, 96),
    new THREE.MeshPhysicalMaterial({ color: 0x060607, roughness: 0.42, metalness: 0.0, clearcoat: 0.35, clearcoatRoughness: 0.3 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.005;
  floor.receiveShadow = true;
  scene.add(floor);

  const figs = await loadFigures();
  const santa = fit(dress(figs.santa.clone(true)), 1.8);
  const santaHolder = new THREE.Group();
  santaHolder.add(santa);
  santa.rotation.y = Math.PI;
  santaHolder.position.set(0, groundY(0, 0.05) - 0.02, 0.05);
  world.add(santaHolder);

  const elfObjs = [];
  const n = Math.max(1, elves.length);
  elves.forEach((e, i) => {
    // a horseshoe around Santa, open to the front
    const a = -Math.PI * 0.78 + (i / Math.max(1, n - 1)) * Math.PI * 1.56;
    const r = 1.15 + (i % 2) * 0.14;
    const x = Math.sin(a) * r;
    const z = Math.cos(a) * r * 0.85 + 0.15;
    const hash = Number.parseInt((e.genomeHash ?? "0x00").slice(2, 10), 16) || i * 977;
    const figure = fit(dress(figs.elf.clone(true), HATS[hash % HATS.length]), 0.92);
    figure.rotation.y = Math.PI;
    const holder = new THREE.Group();
    holder.add(figure);
    holder.position.set(x, groundY(x, z) - 0.02, z);
    holder.rotation.y = Math.atan2(x, z) * 0.55;
    world.add(holder);
    if (e.verdict === "NAUGHTY") {
      const coal = new THREE.Mesh(new THREE.DodecahedronGeometry(0.07, 0), new THREE.MeshStandardMaterial({ color: 0x161616, roughness: 0.95 }));
      coal.position.set(x + 0.2, groundY(x, z) + 0.05, z + 0.1);
      world.add(coal);
    }
    holder.traverse((o) => (o.userData.elf = e.label));
    elfObjs.push({ ...e, holder, baseY: holder.position.y, phase: i * 1.3, hop: 0, lift: 0 });
  });

  // ---- the glass, and a thin fresnel shell that gives it a crisp edge
  const glass = new THREE.Mesh(
    new THREE.SphereGeometry(R, 96, 64),
    new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0, roughness: 0.03, transmission: 1, thickness: 0.15, ior: 1.42, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 0.9, transparent: true, depthWrite: false }),
  );
  glass.position.copy(C);
  glass.renderOrder = 2;
  world.add(glass);
  const rimShell = new THREE.Mesh(
    new THREE.SphereGeometry(R * 1.003, 96, 64),
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uShake: { value: 0 } },
      vertexShader: "varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix * vec4(position,1.); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }",
      fragmentShader: "uniform float uShake; varying vec3 vN; varying vec3 vV; void main(){ float f = pow(1. - abs(dot(vN, vV)), 3.2); gl_FragColor = vec4(vec3(0.86,0.9,1.) * f * (0.55 + uShake*0.6), f); }",
    }),
  );
  rimShell.position.copy(C);
  rimShell.renderOrder = 3;
  world.add(rimShell);

  // ---- snow inside the globe: real particles that fall, settle, and swirl when shaken
  const COUNT = reduced ? 260 : 700;
  const pos = new Float32Array(COUNT * 3);
  const vel = new Float32Array(COUNT * 3);
  const size = new Float32Array(COUNT);
  const rnd = () => Math.random() * 2 - 1;
  for (let i = 0; i < COUNT; i++) {
    let x, y, z;
    do {
      x = rnd() * R;
      y = rnd() * R;
      z = rnd() * R;
    } while (x * x + y * y + z * z > (R * 0.92) ** 2 || C.y + y < FLOOR + 0.1);
    pos.set([x, C.y + y, z], i * 3);
    size[i] = 0.5 + Math.random();
  }
  const flakeGeo = new THREE.BufferGeometry();
  flakeGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  flakeGeo.setAttribute("size", new THREE.BufferAttribute(size, 1));
  const flakes = new THREE.Points(
    flakeGeo,
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uPx: { value: Math.min(2, window.devicePixelRatio) } },
      vertexShader: "attribute float size; uniform float uPx; void main(){ vec4 mv = modelViewMatrix * vec4(position,1.); gl_Position = projectionMatrix * mv; gl_PointSize = size * 3.2 * uPx * (9. / -mv.z); }",
      fragmentShader: "void main(){ float d = length(gl_PointCoord - .5); float a = smoothstep(.5, .05, d); gl_FragColor = vec4(1., 1., 1., a * .92); }",
    }),
  );
  flakes.renderOrder = 1;
  world.add(flakes);
  let shake = 0;
  function swirl(power = 1) {
    shake = Math.min(1.6, shake + power);
    for (let i = 0; i < COUNT; i++) {
      const x = pos[i * 3];
      const z = pos[i * 3 + 2];
      // up and around: a vortex
      vel[i * 3] += (-z * 1.6 + rnd() * 0.8) * power;
      vel[i * 3 + 1] += (1.4 + Math.random() * 2.2) * power;
      vel[i * 3 + 2] += (x * 1.6 + rnd() * 0.8) * power;
    }
  }
  const tmp = new THREE.Vector3();
  function stepSnow(dt, t) {
    for (let i = 0; i < COUNT; i++) {
      const k = i * 3;
      // gravity in water: slow terminal fall, heavy drag, a little drift
      vel[k + 1] -= 0.9 * dt;
      const drag = Math.exp(-dt * 2.2);
      vel[k] *= drag;
      vel[k + 1] *= drag;
      vel[k + 2] *= drag;
      vel[k + 1] = Math.max(vel[k + 1], -0.16 - size[i] * 0.06);
      pos[k] += (vel[k] + Math.sin(t * 0.7 + i) * 0.03) * dt;
      pos[k + 1] += vel[k + 1] * dt;
      pos[k + 2] += (vel[k + 2] + Math.cos(t * 0.6 + i * 1.3) * 0.03) * dt;
      // keep inside the glass
      tmp.set(pos[k], pos[k + 1] - C.y, pos[k + 2]);
      const d = tmp.length();
      if (d > R * 0.94) {
        tmp.multiplyScalar((R * 0.94) / d);
        pos[k] = tmp.x;
        pos[k + 1] = tmp.y + C.y;
        pos[k + 2] = tmp.z;
        vel[k] *= -0.3;
        vel[k + 2] *= -0.3;
      }
      // settle on the snow
      const floor = groundY(pos[k], pos[k + 2]) + 0.015;
      if (pos[k + 1] < floor) {
        pos[k + 1] = floor;
        vel[k] = vel[k + 1] = vel[k + 2] = 0;
      }
    }
    flakeGeo.attributes.position.needsUpdate = true;
  }

  // a soft contact shadow under the base
  const shadowTex = (() => {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const g = c.getContext("2d");
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, "rgba(0,0,0,.75)");
    gr.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = gr;
    g.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(c);
  })();
  const contact = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 6.4), new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false }));
  contact.rotation.x = -Math.PI / 2;
  contact.position.y = 0.002;
  scene.add(contact);

  // ---- interaction: drag to turn (with inertia); a fast flick shakes the globe
  let yaw = -0.25;
  let spin = 0;
  let tilt = 0;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let lastT = 0;
  const hover = new THREE.Vector2();
  canvas.addEventListener("pointerdown", (ev) => {
    dragging = true;
    lastX = ev.clientX;
    lastY = ev.clientY;
    lastT = performance.now();
    canvas.setPointerCapture(ev.pointerId);
    canvas.classList.add("grabbing");
  });
  canvas.addEventListener("pointermove", (ev) => {
    const r = canvas.getBoundingClientRect();
    hover.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    if (!dragging) return;
    const now = performance.now();
    const dx = ev.clientX - lastX;
    const dy = ev.clientY - lastY;
    const dtm = Math.max(8, now - lastT);
    yaw += dx * 0.008;
    spin = (dx * 0.008) / (dtm / 1000);
    tilt = THREE.MathUtils.clamp(tilt + dy * 0.002, -0.18, 0.18);
    const speed = Math.hypot(dx, dy) / dtm; // px per ms
    if (speed > 1.6) swirl(Math.min(0.5, (speed - 1.6) * 0.25));
    lastX = ev.clientX;
    lastY = ev.clientY;
    lastT = now;
  });
  const up = () => {
    dragging = false;
    canvas.classList.remove("grabbing");
  };
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("pointerleave", () => hover.set(0, 0));
  canvas.addEventListener("dblclick", () => swirl(1));

  function resize() {
    const w = canvas.clientWidth;
    const hgt = canvas.clientHeight;
    if (!w || !hgt) return;
    renderer.setSize(w, hgt, false);
    camera.aspect = w / hgt;
    // keep the whole globe in frame at any aspect
    const fitH = 5.2;
    const dist = Math.max(fitH / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))), fitH / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect)) * 1.02;
    camera.userData.dist = dist;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(canvas);
  resize();

  // hover an elf for its name and books; click it to open its row in the list
  const tip = document.createElement("div");
  tip.className = "globe-tip";
  canvas.parentElement.append(tip);
  const info = new Map();
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let hovered = null;
  let downAt = null;
  const pick = (ev) => {
    const r = canvas.getBoundingClientRect();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(elfObjs.map((e) => e.holder), true)[0];
    return hit?.object.userData.elf ?? null;
  };
  let lastPick = 0;
  canvas.addEventListener("pointermove", (ev) => {
    if (dragging || ev.timeStamp - lastPick < 50) return;
    lastPick = ev.timeStamp;
    const label = pick(ev);
    hovered = label;
    canvas.classList.toggle("on-elf", !!label);
    if (!label) {
      tip.classList.remove("show");
      return;
    }
    const d = info.get(label);
    tip.innerHTML = `<b>${label}</b>${d ? `<span class="v ${d.verdict}">${d.verdict}</span><span>${d.line}</span>` : ""}<small>Click for its books</small>`;
    const r = canvas.getBoundingClientRect();
    tip.style.transform = `translate(${ev.clientX - r.left + 14}px, ${ev.clientY - r.top - 12}px)`;
    tip.classList.add("show");
  });
  canvas.addEventListener("pointerleave", () => tip.classList.remove("show"));
  canvas.addEventListener("pointerdown", (ev) => (downAt = { x: ev.clientX, y: ev.clientY }));
  canvas.addEventListener("click", (ev) => {
    if (downAt && Math.hypot(ev.clientX - downAt.x, ev.clientY - downAt.y) > 6) return; // a drag, not a click
    const label = pick(ev);
    if (!label) return;
    const el = elfObjs.find((e) => e.label === label);
    if (el) el.hop = 1;
    onSelect?.(label);
  });

  let visible = true;
  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
  }).observe(canvas);

  const look = new THREE.Vector3(0, 2.15, 0);
  const clockT = new THREE.Clock();
  // settle the snow before the first frame so the globe opens with a fresh fall
  swirl(0.6);
  function frame() {
    requestAnimationFrame(frame);
    const dt = Math.min(0.04, clockT.getDelta());
    if (!visible) return;
    const t = clockT.elapsedTime;
    if (!dragging) {
      spin *= Math.exp(-dt * 2.5);
      yaw += spin * dt + (reduced ? 0 : dt * 0.06);
      tilt *= Math.exp(-dt * 3);
    }
    world.rotation.y = yaw;
    world.rotation.x = tilt;
    // a gentle wobble while it is shaken
    world.rotation.z = Math.sin(t * 9) * shake * 0.03;
    shake = Math.max(0, shake - dt * 0.6);
    const dist = camera.userData.dist ?? 13;
    camera.position.set(hover.x * 0.6, 3.1 + hover.y * 0.4, dist);
    camera.lookAt(look);

    santa.parent.position.y = groundY(0, 0.05) - 0.02 + Math.abs(Math.sin(t * 1.1)) * 0.0;
    santa.scale.y = santa.scale.x * (1 + Math.sin(t * 1.6) * 0.006);
    for (const el of elfObjs) {
      el.hop = Math.max(0, el.hop - dt * 1.8);
      el.holder.position.y = el.baseY + Math.sin(t * 2 + el.phase) * 0.008 + (el.hop > 0 ? Math.abs(Math.sin((1 - el.hop) * Math.PI * 2)) * 0.22 * el.hop : 0);
      el.holder.rotation.z = Math.sin(t * 1.3 + el.phase) * 0.03;
    }
    lantern.intensity = 4 + shake * 6 + Math.sin(t * 3) * 0.3;
    rimShell.material.uniforms.uShake.value = shake;
    stepSnow(dt, t);
    // fairy lights twinkle, chimney smoke rises
    const col = new THREE.Color();
    for (const b of twinklers) {
      const { phase, base } = b.userData;
      for (let i = 0; i < phase.length; i++) {
        const k = 0.35 + 0.65 * Math.max(0, Math.sin(t * 2.1 + phase[i]));
        b.setColorAt(i, col.copy(base[i % 3]).multiplyScalar(k + shake * 0.6));
      }
      b.instanceColor.needsUpdate = true;
    }
    for (const sp of puffs) {
      sp.userData.t = (sp.userData.t + dt * 0.12) % 1;
      const k = sp.userData.t;
      const top = house.userData.chimneyTop;
      sp.position.set(top.x + Math.sin(k * 5 + t * 0.3) * 0.06 + k * 0.12, top.y + k * 0.9, top.z - k * 0.05);
      sp.scale.setScalar(0.12 + k * 0.32);
      sp.material.opacity = Math.sin(k * Math.PI) * 0.55;
    }
    for (const el of elfObjs) {
      el.lift += ((el.label === hovered ? 1 : 0) - el.lift) * Math.min(1, dt * 10);
      el.holder.scale.setScalar(1 + el.lift * 0.08);
    }
    for (const h of haloList) h.material.uniforms.uTime.value = t;
    for (const h of haloList) h.material.uniforms.uBoost.value = 1 + shake * 0.8;
    renderer.render(scene, camera);
  }
  requestAnimationFrame(frame);

  /** A sale (or a purchase) landed on the ledger: shake the globe and make that elf hop. */
  function payment(label, kind = "REVENUE") {
    const el = elfObjs.find((e) => e.label === label);
    if (el) el.hop = 1;
    swirl(kind === "REVENUE" ? 0.9 : 0.45);
  }

  /** Books per elf, for the hover card: { label: { verdict, line } }. */
  function setInfo(map) {
    for (const [k, v] of Object.entries(map)) info.set(k, v);
  }
  return { payment, setInfo, shake: () => swirl(1) };
}
