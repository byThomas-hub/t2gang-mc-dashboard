// Détoure un sprite : supprime le fond relié aux bords (remplissage par tolérance de couleur).
// Usage : node scripts/assets/cutout.mjs entree.png sortie.png [tolerance]
import sharp from 'sharp';
const [, , input, output, tolArg] = process.argv;
const tol = Number(tolArg ?? 38);
const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const { width: w, height: h } = info;
const idx = (x, y) => (y * w + x) * 4;
const seen = new Uint8Array(w * h);
const dist = (i, c) => Math.hypot(data[i] - c[0], data[i + 1] - c[1], data[i + 2] - c[2]);
const stack = [];
for (let x = 0; x < w; x++) stack.push([x, 0], [x, h - 1]);
for (let y = 0; y < h; y++) stack.push([0, y], [w - 1, y]);
// la couleur de référence est celle du pixel de bord d'où part le remplissage (suit les dégradés)
const ref = new Map();
for (const [x, y] of stack) ref.set(y * w + x, [data[idx(x, y)], data[idx(x, y) + 1], data[idx(x, y) + 2]]);
while (stack.length) {
  const [x, y] = stack.pop();
  const p = y * w + x;
  if (seen[p]) continue;
  seen[p] = 1;
  const c = ref.get(p);
  const i = idx(x, y);
  if (dist(i, c) > tol) continue;
  data[i + 3] = 0;
  const own = [data[i], data[i + 1], data[i + 2]];
  for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
    if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
    const q = ny * w + nx;
    if (!seen[q]) { ref.set(q, own); stack.push([nx, ny]); }
  }
}
// Supprimer les traits horizontaux fins (bordures de mur, lignes de sol) collés à la silhouette :
// pixels dont l'épaisseur verticale est ≤ 3, alignés sur au moins 6 pixels.
const opaque = (x, y) => data[idx(x, y) + 3] !== 0;
const thin = new Uint8Array(w * h);
for (let x = 0; x < w; x++) {
  let y = 0;
  while (y < h) {
    if (!opaque(x, y)) { y++; continue; }
    let y2 = y;
    while (y2 < h && opaque(x, y2)) y2++;
    if (y2 - y <= 3) for (let k = y; k < y2; k++) thin[k * w + x] = 1;
    y = y2;
  }
}
for (let y = 0; y < h; y++) {
  let x = 0;
  while (x < w) {
    if (!thin[y * w + x]) { x++; continue; }
    let x2 = x;
    while (x2 < w && thin[y * w + x2]) x2++;
    if (x2 - x >= 6) for (let k = x; k < x2; k++) data[idx(k, y) + 3] = 0;
    x = x2;
  }
}

// Ne garder que la plus grande silhouette opaque (supprime les restes de décor isolés).
const comp = new Int32Array(w * h).fill(-1);
let best = -1, bestSize = 0, n = 0;
for (let p0 = 0; p0 < w * h; p0++) {
  if (comp[p0] !== -1 || data[p0 * 4 + 3] === 0) continue;
  let size = 0;
  const st = [p0];
  comp[p0] = n;
  while (st.length) {
    const p = st.pop();
    size++;
    const x = p % w, y = (p / w) | 0;
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const q = ny * w + nx;
      if (comp[q] === -1 && data[q * 4 + 3] !== 0) { comp[q] = n; st.push(q); }
    }
  }
  if (size > bestSize) { bestSize = size; best = n; }
  n++;
}
for (let p = 0; p < w * h; p++) if (comp[p] !== best) data[p * 4 + 3] = 0;

await sharp(data, { raw: { width: w, height: h, channels: 4 } }).trim().png().toFile(output);
console.log('ok', output);
