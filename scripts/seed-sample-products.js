'use strict';
/**
 * Adds sample products that match the existing catalogue (framed automotive 3D wall art
 * and framed automotive prints). Safe to re-run: it only INSERTs, never updates or deletes,
 * and skips anything whose slug or SKU already exists.
 *
 *   node scripts/seed-sample-products.js            -> dry run (prints what would be added)
 *   node scripts/seed-sample-products.js --apply    -> writes to DATABASE_URL
 *
 * Run it against a Neon branch first. Prices are PKR placeholders - edit them in the admin panel.
 * Images are original illustrations in frontend/assets/images/products/; replace them with real
 * product photos from Admin > Products whenever you like.
 */

const IMG = '/assets/images/products/';
const CATEGORIES = [
  { name: 'Automotive 3D Wall Art', slug: 'automotive-3d-wall-art',
    description: 'Framed 3D scale-model car displays with a performance panel, made for the wall.',
    image: '/assets/images/categories/automotive-3d-wall-art.svg' },
  { name: 'Framed Automotive Art', slug: 'framed-automotive-art',
    description: 'Framed blueprint and line-art prints for car lovers.',
    image: '/assets/images/categories/framed-automotive-art.svg' }
];
const COLLECTION = { name: "The Collector's Edit", slug: 'the-collectors-edit',
  description: 'Hand-picked pieces for the serious automotive collector.',
  image: '/assets/images/collections/the-collectors-edit.svg' };

const wall = (slug, name, brandNote, price, disc, stock, flags) => ({
  slug, name: name + ' 3D Wall Art', category: 'automotive-3d-wall-art', image: IMG + slug + '.svg',
  short: `Framed 3D ${name} display with a performance panel.`,
  desc: `A scale ${name} mounted in a black frame over a two-tone backdrop, finished with a ` +
        `performance panel (top speed, RPM, horsepower and torque). ${brandNote} Ready to hang.`,
  price, disc, stock, ...flags
});
const print = (slug, name, short, desc, price, disc, stock, flags) => ({
  slug, name, category: 'framed-automotive-art', image: IMG + slug + '.svg', short, desc, price, disc, stock, ...flags
});

const PRODUCTS = [
  wall('lamborghini-huracan-3d-wall-art', 'Lamborghini Huracán', 'A bold green-and-black colourway for a statement wall.', 9500, null, 12, { featured: true, newArrival: true }),
  wall('nissan-gtr-r35-3d-wall-art', 'Nissan GT-R R35', 'A tribute to the "Godzilla" in a cool silver-and-graphite finish.', 8900, 7900, 15, { bestSeller: true }),
  wall('mclaren-720s-3d-wall-art', 'McLaren 720S', 'Papaya-orange accents on a dark backdrop.', 9900, null, 10, { featured: true, newArrival: true }),
  wall('bmw-m3-e46-3d-wall-art', 'BMW M3 E46', 'A modern-classic favourite in deep blue.', 8500, null, 14, { bestSeller: true }),
  wall('mercedes-amg-gt-3d-wall-art', 'Mercedes-AMG GT', 'A clean, understated white-and-charcoal layout.', 9500, 8500, 10, { newArrival: true }),
  wall('ford-mustang-gt-3d-wall-art', 'Ford Mustang GT', 'American muscle in racing red.', 8500, null, 16, {}),
  print('supra-mk4-engine-blueprint-framed-print', 'Supra MK4 2JZ Engine Blueprint Framed Print',
    'Framed technical line drawing of the legendary 2JZ inline-six.',
    'A blueprint-style engine drawing on cream technical paper in a black frame. A natural companion to the Supra MK4 3D wall art.',
    4500, null, 25, { bestSeller: true }),
  print('porsche-911-blueprint-framed-print', 'Porsche 911 Blueprint Framed Print',
    'Framed side-profile blueprint of a rear-engine sports coupe.',
    'A side-profile blueprint illustration with dimension lines, framed in black. Pairs well with the Porsche 3D wall art.',
    4500, 3900, 25, { featured: true }),
  print('race-circuit-line-art-framed-print', 'Race Circuit Line Art Framed Print',
    'Framed line-art track layout with start/finish marker.',
    'A minimalist race-circuit layout in fine line art, framed in black. A subtle piece for a garage, study or living room.',
    3900, null, 30, { newArrival: true })
];

async function main() {
  require('dotenv').config();
  const { Pool } = require('pg');
  const apply = process.argv.includes('--apply');
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: true }, max: 1, connectionTimeoutMillis: 15000 });
  const client = await pool.connect();
  const now = new Date().toISOString();
  const added = [], skipped = [];
  try {
    await client.query('BEGIN');

    const categoryIds = {};
    for (const c of CATEGORIES) {
      const found = await client.query('SELECT id, name FROM categories WHERE slug = $1 OR LOWER(name) = LOWER($2) LIMIT 1', [c.slug, c.name]);
      if (found.rowCount) { categoryIds[c.slug] = found.rows[0]; continue; }
      const ins = await client.query(
        'INSERT INTO categories (name, slug, description, image_path, active, created_at, updated_at) VALUES ($1,$2,$3,$4,TRUE,$5,$5) RETURNING id, name',
        [c.name, c.slug, c.description, c.image || '', now]);
      categoryIds[c.slug] = ins.rows[0];
      added.push('category: ' + c.name);
    }

    let collectionId;
    const col = await client.query('SELECT id FROM collections WHERE slug = $1 OR LOWER(name) = LOWER($2) LIMIT 1', [COLLECTION.slug, COLLECTION.name]);
    if (col.rowCount) collectionId = col.rows[0].id;
    else {
      const ins = await client.query(
        'INSERT INTO collections (name, slug, description, image_path, active, created_at, updated_at) VALUES ($1,$2,$3,$4,TRUE,$5,$5) RETURNING id',
        [COLLECTION.name, COLLECTION.slug, COLLECTION.description, COLLECTION.image, now]);
      collectionId = ins.rows[0].id;
      added.push('collection: ' + COLLECTION.name);
    }

    let n = 0;
    for (const p of PRODUCTS) {
      n += 1;
      const sku = 'TAG-' + String(n).padStart(3, '0') + '-' + p.slug.split('-')[0].toUpperCase().slice(0, 4);
      const exists = await client.query('SELECT 1 FROM products WHERE slug = $1 OR sku = $2', [p.slug, sku]);
      if (exists.rowCount) { skipped.push(p.name); continue; }
      const cat = categoryIds[p.category];
      const ins = await client.query(
        `INSERT INTO products (name, slug, category, category_id, description, short_description, sku, price, discount_price, stock,
           image_path, active, featured, best_seller, new_arrival, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,TRUE,$12,$13,$14,$15,$15) RETURNING id`,
        [p.name, p.slug, cat.name, cat.id, p.desc, p.short, sku, p.price, p.disc, p.stock, p.image,
         !!p.featured, !!p.bestSeller, !!p.newArrival, now]);
      const id = ins.rows[0].id;
      await client.query('INSERT INTO product_images (product_id, image_path, display_order) VALUES ($1,$2,0)', [id, p.image]);
      await client.query('INSERT INTO product_collections (product_id, collection_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, collectionId]);
      await client.query(
        "INSERT INTO inventory_adjustments (product_id, admin_id, previous_stock, new_stock, delta, reason, created_at) VALUES ($1, NULL, 0, $2, $2, 'Initial stock (sample seed)', $3)",
        [id, p.stock, now]);
      added.push('product: ' + p.name);
    }

    if (apply) { await client.query('COMMIT'); console.log('APPLIED.'); }
    else { await client.query('ROLLBACK'); console.log('DRY RUN - nothing was written. Re-run with --apply to save.'); }
    console.log('Would add / added (' + added.length + '):\n  ' + (added.join('\n  ') || '(nothing)'));
    console.log('Skipped, already present (' + skipped.length + '):\n  ' + (skipped.join('\n  ') || '(none)'));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

module.exports = { CATEGORIES, COLLECTION, PRODUCTS };

if (require.main === module) {
  main().catch(error => { console.error('Seed failed:', error.message); process.exitCode = 1; });
}
