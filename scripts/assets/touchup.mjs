// Retouches finales des sprites détourés (zones de décor impossibles à séparer automatiquement).
// Usage : node scripts/assets/touchup.mjs entree.png sortie.png [--clear-top-right]
import sharp from 'sharp';
const [, , input, output, ...flags] = process.argv;
const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const { width: w, height: h } = info;
for (let y = 0; y < h; y++) {
  for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    // arc de décor à droite des cheveux
    if (flags.includes('--clear-top-right') && y < h * 0.3 && x > w * 0.74) data[i + 3] = 0;
    // sol brun visible entre les pieds (bas du sprite)
    if (y > h * 0.86 && r > 90 && r < 215 && g < r * 0.8 && b < r * 0.62) data[i + 3] = 0;
  }
}
await sharp(data, { raw: { width: w, height: h, channels: 4 } }).trim().png().toFile(output);
console.log('ok', output);
