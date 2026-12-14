// Who looks like what in The Commons, the team rooms and story scenes.
// The list lives in data/people.json so Billy can edit it without touching code:
// each brawler's id → { name, model }. A model of null means that brawler isn't shown.
import * as THREE from 'three';
let PEOPLE = null;

export async function loadPeople() {
  if (!PEOPLE) PEOPLE = (await (await fetch('data/people.json')).json()).people;
  return PEOPLE;
}

// the model file for one brawler, or null (not in the list, or set to null)
export async function modelFor(id) {
  return (await loadPeople())[id]?.model || null;
}

// restArms(model): if a model stands in a T-pose (arms straight out), lower its arms to the sides.
// Call it right after loading, before measuring the model. The model files are never changed; this happens in memory.
// Two kinds of models:
//  - with a skeleton (our own characters, Bip01 bones): turn each upper-arm bone so the arm points down.
//  - one solid mesh (the stand-ins): find the arms by shape and bend those points down around the shoulder.
const DOWN = 80 * Math.PI / 180;   // how far to lower a straight-out arm (90 would be flat against the side; 80 leaves a little gap)
export function restArms(g, id) {
  g.updateMatrixWorld(true);
  let skel = false;
  g.traverse(o => { if (o.isSkinnedMesh) skel = true; });
  const hint = PEOPLE?.[id]?.arms;   // hand-set measurements from people.json, for models the code can't read (Marucho)
  if (skel) armsByBones(g); else armsByShape(g, hint);
  g.updateMatrixWorld(true);
  g.traverse(o => { if (o.isSkinnedMesh) o.skeleton.update(); });
}

function armsByBones(g) {
  const done = new Set();
  g.traverse(o => {
    if (!o.isSkinnedMesh) return;
    for (const bone of o.skeleton.bones) {
      if (done.has(bone) || !/upper.?arm/i.test(bone.name)) continue;
      done.add(bone);
      const elbow = bone.children.find(c => c.isBone); if (!elbow) continue;
      const a = bone.getWorldPosition(new THREE.Vector3()), b = elbow.getWorldPosition(new THREE.Vector3());
      const dir = b.sub(a).normalize();
      if (dir.y < -0.6) continue;                                   // already pointing down: leave it
      const out = new THREE.Vector3(dir.x, 0, dir.z).normalize();   // which way this arm sticks out
      const want = out.multiplyScalar(Math.sin(Math.PI / 2 - DOWN)).add(new THREE.Vector3(0, -Math.cos(Math.PI / 2 - DOWN), 0)).normalize();
      const turn = new THREE.Quaternion().setFromUnitVectors(dir, want);   // the turn, in world space
      // turn the bone in world space, then convert back to its own (local) rotation
      const pw = bone.parent.getWorldQuaternion(new THREE.Quaternion()), bw = bone.getWorldQuaternion(new THREE.Quaternion());
      bone.quaternion.copy(pw.invert().multiply(turn.multiply(bw)));
      bone.updateMatrixWorld(true);
    }
  });
}

function armsByShape(g, hint) {
  // gather every point of the model in one shared space
  const meshes = []; g.traverse(o => { if (o.isMesh) meshes.push(o); });
  const box = new THREE.Box3().setFromObject(g), size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
  const H = size.y, wideX = size.x >= size.z;                  // arms run along the wider side
  const across = p => wideX ? p.x - c.x : p.z - c.z;           // sideways distance from the middle (+ one side, - the other)
  const depth = p => wideX ? p.z - c.z : p.x - c.x;            // front-to-back
  const pts = [], v = new THREE.Vector3();
  meshes.forEach((m, mi) => { const P = m.geometry.attributes.position; for (let i = 0; i < P.count; i++) { const q = v.fromBufferAttribute(P, i).applyMatrix4(m.matrixWorld).clone(); q.mi = mi; pts.push(q); } });   // mi: which piece the point belongs to
  const y0 = box.min.y;
  // body width: at each of several belly heights take the widest point, then use the middle value of those.
  // (One wide spot, like a jacket hem or a flared coat, can't fool the middle value.)
  const bands = [];
  for (let k = 0; k < 5; k++) {
    let m = 0, cnt = 0; const lo = 0.40 + k * 0.05;
    for (const p of pts) { const h = (p.y - y0) / H; if (h >= lo && h < lo + 0.05) { m = Math.max(m, Math.abs(across(p))); cnt++; } }
    if (cnt >= 3 && m > 0.02 * H) bands.push(m);
  }
  if (!bands.length && !hint?.body) return;
  bands.sort((a, b) => a - b); const half = hint?.body ? hint.body * H : bands[Math.floor((bands.length - 1) / 2)];   // the middle one (with two, the narrower)
  // the arms: points far out past the body in its upper half, in a flat band around the farthest-out point (the fingertips).
  let sy;
  if (hint?.shoulder) sy = y0 + hint.shoulder * H;   // hand-set: trust it
  else {
    let far = pts.filter(p => Math.abs(across(p)) > half * 2 && p.y > y0 + H * 0.5);
    if (!far.length) far = pts.filter(p => Math.abs(across(p)) > half * 1.7 && p.y > y0 + H * 0.5);   // a broad body (Shuji): arms reach a bit less far past it
    if (!far.length) return;
    const tip = far.reduce((a, p) => Math.abs(across(p)) > Math.abs(across(a)) ? p : a);
    const arm = far.filter(p => Math.abs(p.y - tip.y) < H * 0.1);
    if (arm.length < far.length * 0.6) return;   // most far-out points aren't in a flat band: a cape or wings, not arms
    { const ys = arm.map(p => p.y).sort((a, b) => a - b); if (ys[Math.floor(ys.length * 0.9)] - ys[Math.floor(ys.length * 0.1)] > H * 0.1) return; }   // a sloping arm (already relaxed): leave it
    sy = arm.reduce((t, p) => t + p.y, 0) / arm.length;   // shoulder height: the middle of the arms
  }
  const px = half * 0.9, ramp = half * 0.35, low = sy - H * 0.07, high = sy + H * 0.06;   // shoulder joint just inside the body edge; only bend the arm's height band
  // pieces to ignore when measuring the elbow: hair and heads (mostly above the shoulders), so a side ponytail (Jenny) isn't taken for an arm
  const above = meshes.map(() => 0), all = meshes.map(() => 0);
  for (const p of pts) { all[p.mi]++; if (p.y > high) above[p.mi]++; }
  const headPiece = meshes.map((m, i) => above[i] > all[i] * 0.5);
  const keepPiece = meshes.map(m => (hint?.keep || []).includes(m.name));   // hand-set: pieces to leave exactly as they are (Jenny's ponytail)
  const onArm = p => !headPiece[p.mi];
  // bent elbows (upper arm out, forearm pointing forward or back): measure each side so step 1 can straighten it
  const elbows = [1, -1].map(side => {
    const A = pts.filter(p => Math.sign(across(p)) === side && Math.abs(across(p)) > half * 1.2 && p.y >= low && p.y <= high && onArm(p));
    if (A.length < 6) return null;
    const reach = Math.max(...A.map(p => Math.abs(across(p))));
    const tz = A.filter(p => Math.abs(across(p)) > reach - H * 0.03).map(depth), tmin = Math.min(...tz), tmax = Math.max(...tz);   // the arm's outer end, front to back
    const innerMax = hint?.body ? half * 1.3 : half * 1.2 + (reach - half * 1.2) * 0.5;   // hand-set short arms: sample right at the shoulder
    let inner = (hint?.body ? pts.filter(p => Math.sign(across(p)) === side && Math.abs(across(p)) > half && p.y >= low && p.y <= high && onArm(p)) : A).filter(p => Math.abs(across(p)) < innerMax && depth(p) > tmin - H * 0.02 && depth(p) < tmax + H * 0.02).map(depth).sort((a, b) => a - b);   // upper arm only (not hair hanging behind it)
    if (!inner.length) inner.push(...pts.filter(p => Math.sign(across(p)) === side && Math.abs(across(p)) > px && Math.abs(across(p)) < innerMax && p.y >= low && p.y <= high && onArm(p)).map(depth).sort((a, b) => a - b));   // a very simple arm (Jenny) has no points mid-way: sample at the shoulder end
    if (!inner.length) return { side, missing: true, reach };   // couldn't read this side: borrow the other side's numbers below
    const zc = inner[Math.floor(inner.length / 2)];                     // the upper arm's front-to-back middle
    const zs = A.map(depth), zmax = Math.max(...zs), zmin = Math.min(...zs);
    const fwd = zmax - zc > zc - zmin ? 1 : -1, ext = Math.max(zmax - zc, zc - zmin);
    if (ext < (reach - half) * 0.5) return null;                       // forearm isn't sticking out: the arm is already straight
    const r = Math.max(H * 0.02, Math.min(H * 0.06, fwd > 0 ? zc - zmin : zmax - zc));   // capped: a thick arm (Marucho) mustn't make the elbow zone reach the shoulder     // arm thickness (half)
    return { side, e: reach - r, zc, fwd, r };
  });
  // a side that couldn't be read borrows the other side's front-to-back numbers (the models are mirror images)
  for (const k of [0, 1]) { const E = elbows[k], O = elbows[1 - k];
    if (E?.missing) elbows[k] = O && !O.missing ? { side: E.side, e: E.reach - O.r, zc: O.zc, fwd: O.fwd, r: O.r } : null; }
  const minE = hint?.body ? half * 1.05 : -Infinity;
  const straighten = (p, nrm) => {
    const s = across(p), E = elbows[s > 0 ? 0 : 1];
    if (!E || p.y < low || p.y > high || Math.abs(s) < half) return;
    const dz = (depth(p) - E.zc) * E.fwd, w = sstep(0, E.r, dz) * sstep(Math.max(E.e - 2 * E.r - Math.max(0, dz - E.r), minE), Math.max(E.e - E.r - Math.max(0, dz - E.r), minE + H * 0.01), Math.abs(s));   // points far out front are forearm for sure, so the zone reaches further in for them   // with hand-set short arms, the elbow zone never reaches back to the shoulder   // only the forearm, easing in at the elbow
    if (!w) return;
    const phi = Math.PI / 2 * E.side * E.fwd * w, cs = Math.cos(phi), sn = Math.sin(phi);
    const a0 = s - E.side * E.e, d0 = depth(p) - E.zc;                 // relative to the elbow
    const a1 = a0 * cs + d0 * sn, d1 = -a0 * sn + d0 * cs;
    setAD(p, c, wideX, E.side * E.e + a1, E.zc + d1);
    if (nrm) { const na = wideX ? nrm.x : nrm.z, nd = wideX ? nrm.z : nrm.x; const ra = na * cs + nd * sn, rd = -na * sn + nd * cs; if (wideX) { nrm.x = ra; nrm.z = rd; } else { nrm.z = ra; nrm.x = rd; } }
  };
  const bend = (p, nrm) => {
    const s = across(p), side = Math.sign(s), d = Math.abs(s);
    if (d <= px || p.y < low || p.y > high) return;
    const t = Math.min(1, (d - px) / ramp), w = t * t * (3 - 2 * t);   // eases in from the armpit so the seam doesn't tear
    const ang = -side * DOWN * w;                                      // swing down toward that side
    const cs = Math.cos(ang), sn = Math.sin(ang);
    const rx = s - side * px, ry = p.y - sy;                           // relative to the shoulder joint
    const nx = rx * cs - ry * sn, ny = rx * sn + ry * cs;
    if (wideX) p.x = c.x + side * px + nx; else p.z = c.z + side * px + nx;
    p.y = sy + ny;
    if (nrm) { const a = wideX ? nrm.x : nrm.z, b = nrm.y; const na = a * cs - b * sn, nb = a * sn + b * cs; if (wideX) nrm.x = na; else nrm.z = na; nrm.y = nb; }
  };
  // sleeves hanging under a straight-out arm (Ace): move each sleeve point along with the spot on the arm right above it
  const hangMove = p => {
    const s = across(p), side = Math.sign(s);
    if (elbows[side > 0 ? 0 : 1] || p.y >= low || p.y < sy - H * 0.3 || Math.abs(s) < half * 1.5) return;
    const a = new THREE.Vector3(); setAD(a, c, wideX, s, depth(p)); a.y = sy;   // the arm spot above it
    const b = a.clone(); bend(b, null);
    p.add(b.sub(a));
  };
  meshes.forEach((m, mi) => {
    m.geometry = m.geometry.clone();   // two pieces can share one shape (a left and right copy): give each its own before bending
    const P = m.geometry.attributes.position, N = m.geometry.attributes.normal, inv = m.matrixWorld.clone().invert();
    const nm = new THREE.Matrix3().getNormalMatrix(m.matrixWorld), ninv = new THREE.Matrix3().getNormalMatrix(inv);
    const p = new THREE.Vector3(), q = new THREE.Vector3();
    for (let i = 0; i < P.count; i++) {
      p.fromBufferAttribute(P, i).applyMatrix4(m.matrixWorld);
      if (N) q.fromBufferAttribute(N, i).applyMatrix3(nm);
      if (!keepPiece[mi]) {            // a hand-set piece (Jenny's ponytail) stays as it is
        straighten(p, N ? q : null);   // step 1: straighten a bent elbow into a plain T
        hangMove(p);                   // a hanging sleeve follows the arm above it
        bend(p, N ? q : null);         // step 2: lower the arm at the shoulder
      }
      p.applyMatrix4(inv); P.setXYZ(i, p.x, p.y, p.z);
      if (N) { q.applyMatrix3(ninv).normalize(); N.setXYZ(i, q.x, q.y, q.z); }
    }
    P.needsUpdate = true; if (N) N.needsUpdate = true;
    m.geometry.computeBoundingBox(); m.geometry.computeBoundingSphere();
  });
}

const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };   // 0 below a, 1 above b, smooth between
// set a point's sideways and front-to-back position (measured from the middle c)
function setAD(p, c, wideX, a, d) { if (wideX) { p.x = c.x + a; p.z = c.z + d; } else { p.z = c.z + a; p.x = c.x + d; } }
