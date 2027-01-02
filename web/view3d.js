// The 3D view beside a chat. It only draws when something changes, to spare the battery.
import * as THREE from './three/three.module.js';
import {OrbitControls} from './three/OrbitControls.js';
import {STLLoader} from './three/STLLoader.js';
import {ThreeMFLoader} from './three/3MFLoader.js';

const COLORS = ['#c98b52', '#7f9168', '#b5593c', '#64839a', '#d9b36a', '#8d6a8f'];
const SIDES = {fit: [1, -1.3, .9], top: [0, -.0001, 1], front: [0, -1, 0], right: [1, 0, 0]};

export function create(box, onError) {
  const gl = new THREE.WebGLRenderer({antialias: true});
  gl.setPixelRatio(Math.min(devicePixelRatio, 2));
  box.append(gl.domElement);
  gl.domElement.setAttribute('role', 'img');
  gl.domElement.setAttribute('aria-label', '3D view of the design');
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(35, 1, .1, 1e4);
  const dark = () => document.documentElement.dataset.theme === 'dark';
  const backdrop = () => { scene.background = new THREE.Color(dark() ? '#262320' : '#fffdf9'); };
  backdrop();
  cam.up.set(0, 0, 1);
  const lamp = new THREE.DirectionalLight('#ffffff', 2.2);
  scene.add(new THREE.HemisphereLight('#ffffff', '#b59b80', 1.7), cam); cam.add(lamp); lamp.position.set(-.5, .8, 1);
  const parts = new Map();  // name -> {v, shown, object}
  let grid = null, waiting = false, framed = false;
  const paint = () => { waiting = false; gl.render(scene, cam); };
  const draw = () => { if (!waiting) { waiting = true; requestAnimationFrame(paint); } };
  const hands = new OrbitControls(cam, gl.domElement);
  hands.addEventListener('change', draw);
  new ResizeObserver(() => {
    const w = box.clientWidth, h = box.clientHeight; if (!w || !h) return;
    gl.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix();
    if (!framed) look('fit'); draw();
  }).observe(box);

  function bounds() {
    const b = new THREE.Box3();
    for (const p of parts.values()) if (p.object && p.shown) b.expandByObject(p.object);
    return b;
  }
  function look(side) {
    const b = bounds(); if (b.isEmpty() || !box.clientWidth) return;
    const ball = b.getBoundingSphere(new THREE.Sphere()), r = Math.max(ball.radius, .5);
    const half = Math.atan(Math.tan(cam.fov * Math.PI / 360) * Math.min(1, cam.aspect)), far = r / Math.sin(half) * 1.03;
    hands.target.copy(ball.center);
    cam.position.set(...SIDES[side]).normalize().multiplyScalar(far).add(ball.center);
    cam.near = far / 200; cam.far = far * 40; cam.updateProjectionMatrix();
    hands.update(); framed = true; draw();
  }
  function floor() {
    if (grid) { scene.remove(grid); grid.geometry.dispose(); grid.material.dispose(); grid = null; }
    const b = bounds(); if (b.isEmpty()) return;
    const s = b.getSize(new THREE.Vector3()), c = b.getCenter(new THREE.Vector3()), most = Math.max(s.x, s.y);
    const step = most > 1500 ? 100 : 10, n = Math.ceil(most * 1.5 / step / 2) * 2 + 2;
    grid = new THREE.GridHelper(n * step, n, ...(dark() ? ['#5d554c', '#3a3530'] : ['#c9bca8', '#e5dccc']));
    grid.rotation.x = Math.PI / 2;
    grid.position.set(Math.round(c.x / step) * step, Math.round(c.y / step) * step, b.min.z - .02);
    scene.add(grid);
  }
  addEventListener('theme', () => { backdrop(); floor(); draw(); });
  function drop(o) {
    scene.remove(o);
    o.traverse(x => { if (x.geometry) x.geometry.dispose(); if (x.material) [].concat(x.material).forEach(m => m.dispose()); });
  }
  function build(name, data, color) {
    const g = new THREE.Group();
    if (/\.3mf$/i.test(name)) g.add(new ThreeMFLoader().parse(data));
    else {
      const geo = new STLLoader().parse(data);
      if (!geo.attributes.position || !geo.attributes.position.count) throw new Error('empty');
      g.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({color, roughness: .75, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1})));
      if (geo.attributes.position.count < 450000) g.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 28), new THREE.LineBasicMaterial({color: '#3b302a', transparent: true, opacity: .55})));
    }
    return g;
  }
  return {
    // list: [{name, v, url, shown}]. Unchanged parts stay; the camera only moves for the first design shown.
    async set(list) {
      const first = ![...parts.values()].some(p => p.object);
      for (const [n, p] of parts) if (!list.some(x => x.name === n)) { if (p.object) drop(p.object); parts.delete(n); }
      await Promise.all(list.map(async (x, i) => {
        const p = parts.get(x.name) || {}; parts.set(x.name, p);
        p.shown = x.shown;
        if (p.object) p.object.visible = x.shown;
        if (p.v === x.v) return;
        p.v = x.v;
        try {
          const r = await fetch(x.url); if (!r.ok) throw new Error('HTTP ' + r.status);
          const o = build(x.name, await r.arrayBuffer(), COLORS[i % COLORS.length]);
          if (parts.get(x.name) !== p || p.v !== x.v) return drop(o);  // replaced while loading
          if (p.object) drop(p.object);
          p.object = o; o.visible = p.shown; scene.add(o); p.bad = false;
        } catch (e) { if (p.v === x.v) { p.v = null; p.bad = true; } }  // half-saved: the next change tries again
      }));
      onError([...parts].filter(([, p]) => p.bad).map(([n]) => n));
      floor(); if (first || !framed) look('fit'); draw();
    },
    look,
    clear() { for (const p of parts.values()) if (p.object) drop(p.object); parts.clear(); framed = false; floor(); draw(); },
    size() { const b = bounds(); return b.isEmpty() ? null : b.getSize(new THREE.Vector3()).toArray(); },
    color: i => COLORS[i % COLORS.length],
    picture() { paint(); return new Promise(ok => gl.domElement.toBlob(ok, 'image/png')); },
  };
}
