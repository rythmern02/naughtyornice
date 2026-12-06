// Santa's two outcomes, as objects: a wrapped gift for a NICE elf, a lump of coal for a NAUGHTY one.
// Each sits in its own small canvas, turns slowly and leans toward the pointer.
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function gift() {
  const g = new THREE.Group();
  const paper = new THREE.MeshPhysicalMaterial({ color: 0x8e1b1e, roughness: 0.42, clearcoat: 0.5, clearcoatRoughness: 0.3, sheen: 0.6, sheenColor: new THREE.Color(0xff8a7a) });
  const ribbon = new THREE.MeshPhysicalMaterial({ color: 0xd9b26a, metalness: 0.9, roughness: 0.22, clearcoat: 0.6 });
  const box = new THREE.Mesh(new RoundedBoxGeometry(1.6, 1.25, 1.6, 4, 0.06), paper);
  box.position.y = 0.625;
  const lid = new THREE.Mesh(new RoundedBoxGeometry(1.72, 0.3, 1.72, 4, 0.06), paper);
  lid.position.y = 1.38;
  g.add(box, lid);
  for (const rot of [0, Math.PI / 2]) {
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.22, 1.56, 1.76), ribbon);
    band.position.y = 0.78;
    band.rotation.y = rot;
    g.add(band);
  }
  // a bow: two loops and two tails
  const loopGeo = new THREE.TorusGeometry(0.3, 0.07, 16, 48);
  loopGeo.scale(1, 0.62, 1.6);
  for (const s of [-1, 1]) {
    const loop = new THREE.Mesh(loopGeo, ribbon);
    loop.position.set(s * 0.3, 1.66, 0);
    loop.rotation.set(0, 0, s * 0.5);
    g.add(loop);
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.02, 0.6), ribbon);
    tail.position.set(s * 0.18, 1.56, 0.32);
    tail.rotation.set(0.3, s * 0.5, 0);
    g.add(tail);
  }
  const knot = new THREE.Mesh(new THREE.SphereGeometry(0.13, 24, 16), ribbon);
  knot.position.y = 1.62;
  g.add(knot);
  g.traverse((o) => {
    if (o.isMesh) o.castShadow = o.receiveShadow = true;
  });
  return g;
}

function coal() {
  const g = new THREE.Group();
  const geo = new THREE.IcosahedronGeometry(0.9, 5);
  const p = geo.attributes.position;
  const v = new THREE.Vector3();
  // lumpy, faceted, flattened: a noise of a few octaves of sines, then flat-shaded
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = Math.sin(v.x * 3.1 + 1) * Math.sin(v.y * 2.7 + 2) * Math.sin(v.z * 3.3) * 0.18 + Math.sin(v.x * 7.3) * Math.sin(v.y * 6.1) * Math.sin(v.z * 7.9) * 0.06;
    v.multiplyScalar(1 + n);
    v.y *= 0.78;
    p.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  const flat = geo.toNonIndexed();
  flat.computeVertexNormals();
  const mat = new THREE.MeshPhysicalMaterial({ color: 0x1a1a1a, roughness: 0.82, metalness: 0.15, clearcoat: 0.12, clearcoatRoughness: 0.6, flatShading: true, emissive: 0xff4a12, emissiveIntensity: 0 });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uT = { value: 0 };
    mat.userData.sh = sh;
    sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vObj;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvObj = position;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vObj; uniform float uT;")
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
         float cr = sin(vObj.x*11.+uT*.7)*sin(vObj.y*13.-uT*.5)*sin(vObj.z*12.);
         float ember = smoothstep(.55,.95,cr) * (0.65 + 0.35*sin(uT*2.3 + vObj.x*4.));
         totalEmissiveRadiance = vec3(1.,.32,.08) * ember * 2.2;`,
      );
  };
  const m = new THREE.Mesh(flat, mat);
  m.position.y = 0.72;
  m.castShadow = m.receiveShadow = true;
  g.add(m);
  g.userData.mat = mat;
  return g;
}

export function createProp(canvas, kind) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = kind === "coal" ? 0.35 : 0.65;
  const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 50);
  camera.position.set(0, 2.7, 7.2);
  camera.lookAt(0, 0.9, 0);

  const key = new THREE.SpotLight(kind === "coal" ? 0xffd2b0 : 0xfff2e0, 70, 20, Math.PI / 6, 0.7, 1.5);
  key.position.set(-3, 6, 4);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.radius = 6;
  key.shadow.bias = -0.0005;
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xc4d6ff, 2);
  rim.position.set(3, 3, -4);
  scene.add(rim);
  if (kind === "coal") {
    const glow = new THREE.PointLight(0xff5a1a, 2, 3, 2);
    glow.position.set(0, 0.2, 0.6);
    scene.add(glow);
  }

  const floor = new THREE.Mesh(new THREE.CircleGeometry(3, 64), new THREE.ShadowMaterial({ opacity: 0.55 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  const obj = kind === "coal" ? coal() : gift();
  scene.add(obj);

  const pointer = new THREE.Vector2();
  canvas.addEventListener("pointermove", (ev) => {
    const r = canvas.getBoundingClientRect();
    pointer.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  });
  canvas.addEventListener("pointerleave", () => pointer.set(0, 0));
  let bump = 0;
  canvas.addEventListener("click", () => (bump = 1));

  function resize() {
    const w = canvas.clientWidth;
    const hgt = canvas.clientHeight;
    if (!w || !hgt) return;
    renderer.setSize(w, hgt, false);
    camera.aspect = w / hgt;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(canvas);
  resize();
  let visible = false;
  new IntersectionObserver(([e]) => (visible = e.isIntersecting)).observe(canvas);

  const clock = new THREE.Clock();
  let rot = 0;
  function frame() {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, clock.getDelta());
    if (!visible) return;
    const t = clock.elapsedTime;
    rot += dt * (reduced ? 0 : 0.35);
    bump = Math.max(0, bump - dt * 1.6);
    obj.rotation.y = rot + pointer.x * 0.5;
    obj.rotation.x = -pointer.y * 0.12;
    obj.position.y = Math.sin((1 - bump) * Math.PI) * bump * 0.5;
    const sh = obj.userData.mat?.userData.sh;
    if (sh) sh.uniforms.uT.value = t;
    renderer.render(scene, camera);
  }
  requestAnimationFrame(frame);
}
