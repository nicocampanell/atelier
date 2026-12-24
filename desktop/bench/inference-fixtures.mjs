// Deterministic fixture library for the search worker: tiny generated media, no real content.
//   node desktop/bench/inference-fixtures.mjs     (needs npm ci in desktop/ai)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const sharp = createRequire(path.join(here, '../ai/package.json'))('sharp');
export const out = path.join(here, '../src-tauri/tests/fixtures');
fs.mkdirSync(out, { recursive: true });

const svg = (w, h, body) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}</svg>`));
const rect = (x, y, w, h, fill) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`;
const circle = (x, y, r, fill) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
const text = (x, y, size, fill, s) => `<text x="${x}" y="${y}" font-family="Helvetica" font-size="${size}" fill="${fill}">${s}</text>`;
const sea = rect(0, 0, 360, 130, '#8ecbf5') + rect(0, 130, 360, 50, '#1565a8') + rect(0, 180, 360, 60, '#e8cf94') + circle(290, 55, 28, '#ffd23f');
const forest = rect(0, 0, 320, 240, '#bfe3c0') + [20, 80, 140, 200, 260].map(x => `<polygon points="${x},200 ${x + 30},60 ${x + 60},200" fill="#1f6b3a"/>`).join('') + rect(0, 200, 320, 40, '#5b3d23');
const poster = rect(0, 0, 240, 340, '#f2efe6') + rect(20, 20, 200, 120, '#d7261e') + text(20, 200, 44, '#111', 'SWISS') + text(20, 250, 44, '#111', 'GRID') + text(20, 300, 16, '#111', 'Helvetica Neue 1961');
const night = rect(0, 0, 360, 240, '#0b1026') + [30, 90, 150, 220, 290].map((x, i) => rect(x, 90 + i % 3 * 30, 45, 160, '#232a4d') + [0, 1, 2, 3].map(k => rect(x + 8, 105 + i % 3 * 30 + k * 26, 9, 12, '#ffd866')).join('')).join('') + circle(310, 40, 18, '#f4f1de');
const chart = rect(0, 0, 320, 220, '#fff') + [60, 110, 80, 160, 140].map((v, i) => rect(30 + i * 55, 200 - v, 35, v, '#3b6fd8')).join('') + rect(20, 200, 290, 2, '#000') + text(30, 24, 16, '#000', 'Quarterly revenue');
const chair = rect(0, 0, 300, 300, '#ede7df') + rect(90, 60, 18, 180, '#8a5a2b') + rect(90, 150, 130, 18, '#8a5a2b') + rect(202, 150, 18, 90, '#8a5a2b') + rect(90, 70, 70, 14, '#a9743f');
const coffee = rect(0, 0, 300, 220, '#c9b8a6') + circle(150, 110, 80, '#fff') + circle(150, 110, 62, '#4a2c17') + circle(150, 110, 24, '#c8a27a');

export async function make() {
  const save = (name, data) => fs.writeFileSync(path.join(out, name), data);
  save('beach.jpg', await svg(360, 240, sea).jpeg({ quality: 82 }).toBuffer());
  save('forest.png', await svg(320, 240, forest).png().toBuffer());
  save('poster.webp', await svg(240, 340, poster).webp({ quality: 82 }).toBuffer());
  // Stored sideways with EXIF orientation 6, so it displays upright only if the tag is honoured.
  const upright = await svg(360, 240, night).png().toBuffer();
  const sideways = await sharp(upright).rotate(270).png().toBuffer();
  save('night-exif6.jpg', await sharp(sideways).jpeg({ quality: 85 }).withMetadata({ orientation: 6 }).toBuffer());
  save('chart-gray.png', await svg(320, 220, chart).flatten().grayscale().toColourspace('b-w').png().toBuffer());
  save('chair-alpha.png', await svg(300, 300, chair.replace(/<rect x="0"[^>]*>/, '')).ensureAlpha().png().toBuffer());
  save('banner-odd.webp', await svg(720, 80, rect(0, 0, 720, 80, '#222') + text(20, 54, 40, '#fff', 'ATELIER — spring exhibition opening night')).webp().toBuffer());
  save('coffee.png', await svg(300, 220, coffee).png().toBuffer());
  save('beach-p3.jpg', await svg(360, 240, sea).jpeg({ quality: 85 }).withIccProfile('p3').toBuffer());
  save('palette.png', await svg(280, 120, ['#d7261e', '#f49d37', '#ffd23f', '#3bb273', '#3b6fd8', '#6a4c93', '#111'].map((c, i) => rect(i * 40, 0, 40, 120, c)).join('')).png({ palette: true }).toBuffer());
  for (let i = 0; i < 4; i++) save(`frame-${i}.jpg`, await svg(320, 180, rect(0, 0, 320, 180, '#8ecbf5') + rect(0, 120, 320, 60, '#3f7d3a') + circle(50 + i * 70, 108, 22, '#c0392b')).jpeg({ quality: 80 }).toBuffer());
  // 1.6 s of a rising tone with seeded noise, as 16 kHz mono float32.
  let seed = 7;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
  const audio = Float32Array.from({ length: 25600 }, (_, i) => 0.5 * Math.sin(2 * Math.PI * (220 + 300 * i / 25600) * i / 16000) + 0.05 * noise());
  save('audio.f32', Buffer.from(audio.buffer));

  const notes = [
    'Golden retriever puppy playing in the park', 'Grocery list: oat milk, eggs, sourdough bread, spinach',
    'Meeting notes: ship the desktop pilot before the end of the quarter', 'Sourdough starter needs feeding every morning',
    'Ideas for the living room: walnut shelving and warm lamps', 'Flight to Tokyo departs Friday, hotel near Shibuya',
    'Typography study: Swiss grid, Helvetica Neue, generous margins', 'Book to read: The Design of Everyday Things by Don Norman',
    'Running plan: three easy runs and one long run on Sunday', 'Rust ownership rules explained with borrowing examples',
    'Watercolor techniques for painting skies and clouds', 'Invoice 4411 is overdue, email the accounting team',
    'Recipe: tomato basil soup with roasted garlic', 'The mitochondria is the powerhouse of the cell',
    'Color palette inspiration from 1970s travel posters', 'Call the dentist about the appointment next week',
    '東京の夜 café ☕️ naïve résumé', 'Bicycle maintenance: clean the chain and check brake pads',
    'Interview questions for a product designer candidate', 'Plant care: water the monstera once a week, bright indirect light',
  ];
  const images = [
    ['beach.jpg', 'Holiday photo'], ['forest.png', 'Trail'], ['poster.webp', 'Poster reference'], ['night-exif6.jpg', 'City'],
    ['chart-gray.png', 'Finance slide'], ['chair-alpha.png', 'Furniture'], ['banner-odd.webp', 'Event banner'], ['coffee.png', 'Morning'],
    ['beach-p3.jpg', 'Wide gamut seaside'], ['palette.png', 'Swatches'],
  ];
  const library = [
    ...notes.map((body, i) => ({ id: `u-note-${i}`, kind: 'note', text: body })),
    ...images.map(([file, title], i) => ({ id: `u-image-${i}`, kind: 'image', text: title, file })),
    { id: 'u-video-0', kind: 'video', text: 'Clip of a ball rolling across grass', duration: 4, frames: [0, 1, 2, 3].map(i => ({ file: `frame-${i}.jpg`, timestamp: i + 0.5 })), audio: 'audio.f32' },
  ];
  const queries = [
    'young dog outdoors', 'retriever', 'what should I buy at the supermarket', 'project deadline', 'bread baking', 'interior decoration',
    'trip to Japan', 'fonts and layout', 'ocean and sand', 'trees in the woods', 'skyline at night', 'bar graph', 'wooden seat',
    'cup of coffee', 'art show opening', 'red ball moving', 'exercise schedule', 'programming language memory safety', 'how to paint',
    'unpaid bill', 'soup', 'biology', 'retro posters', 'teeth', 'bike repair', 'hiring', 'houseplants', 'rainbow colors', 'café', 'whistling sound',
  ];
  fs.writeFileSync(path.join(out, 'library.json'), JSON.stringify({ library, queries }, null, 1) + '\n');
  return { library, queries };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await make();
