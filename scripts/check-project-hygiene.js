'use strict';
/**
 * Offline project hygiene check (no network, no database). Reports:
 *  - broken local links / missing assets referenced by HTML, CSS and frontend JS
 *  - frontend JS files and assets that nothing references (reported, never deleted)
 *  - package.json dependencies that no source file requires
 *  - every external (https) host referenced by the frontend, to compare against the CSP
 * Exit code 1 only for broken references and unused dependencies.
 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const front = path.join(root, 'frontend');
const walk = (dir, out = []) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (['node_modules', '.git'].includes(e.name)) continue; const p = path.join(dir, e.name); e.isDirectory() ? walk(p, out) : out.push(p); } return out; };
const read = f => fs.readFileSync(f, 'utf8');
const frontFiles = walk(front);
const html = frontFiles.filter(f => f.endsWith('.html')), css = frontFiles.filter(f => f.endsWith('.css')), js = frontFiles.filter(f => f.endsWith('.js'));
const problems = [], notes = [];

// routes served dynamically by the Express app / Netlify rewrites rather than by a file
const DYNAMIC = [/^\/api\//, /^\/products\//, /^\/category\//, /^\/collections\//, /^\/robots\.txt$/, /^\/sitemap\.xml$/, /^\/$/];
// Pages the Express app serves itself (Netlify's catch-all rewrite sends them to the function), read from the server source.
const serverSrc = read(path.join(root, 'backend/server-postgres.js'));
for (const m of serverSrc.matchAll(/app\.get\(\[([^\]]+)\]/g)) for (const route of m[1].matchAll(/'(\/[^']+)'/g)) DYNAMIC.push(new RegExp('^' + route[1].replace(/[.]/g, '\\.') + '$'));
const exists = ref => {
  const clean = ref.split('#')[0].split('?')[0];
  if (!clean || DYNAMIC.some(re => re.test(clean))) return true;
  const target = path.join(front, clean);
  return fs.existsSync(target) || fs.existsSync(target + '.html');
};
const refs = (text, patterns) => patterns.flatMap(re => [...text.matchAll(re)].map(m => m[1]));
const rel = f => path.relative(root, f);

for (const f of html) for (const ref of refs(read(f), [/(?:href|src)="(\/[^"\s]*)"/g, /srcset="(\/[^"\s,]*)/g])) if (!exists(ref)) problems.push(`${rel(f)}: missing ${ref}`);
for (const f of css) for (const ref of refs(read(f), [/url\(["']?(\/[^"')\s]+)["']?\)/g])) if (!exists(ref)) problems.push(`${rel(f)}: missing ${ref}`);
for (const f of js) for (const ref of refs(read(f), [/['"`](\/(?:assets|js|css)\/[^'"`\s$]+)['"`]/g])) if (!exists(ref)) problems.push(`${rel(f)}: missing ${ref}`);
// local image paths stored by the seed script
const seed = path.join(root, 'scripts/seed-sample-products.js');
if (fs.existsSync(seed)) for (const ref of refs(read(seed), [/['"`](\/assets\/[^'"`\s]+)['"`]/g, /IMG \+ slug \+ '(\.svg)'/g].slice(0, 1))) if (!exists(ref)) problems.push(`seed: missing ${ref}`);

// unused frontend JS / assets
const corpus = [...html, ...css, ...js, ...walk(path.join(root, 'backend')).filter(f => f.endsWith('.js')), ...walk(path.join(root, 'scripts')), path.join(root, 'netlify.toml')].filter(f => fs.existsSync(f)).map(read).join('\n');
const unusedJs = js.filter(f => !corpus.includes(path.basename(f)) || (corpus.split(path.basename(f)).length - 1) < 1);
for (const f of js) { const name = path.basename(f); const hits = [...html, ...js].filter(o => o !== f && read(o).includes(name)).length; if (!hits) notes.push(`unreferenced frontend script: ${rel(f)}`); }
// (product images are referenced from the database / seed script, not from code, so they are excluded)
for (const f of frontFiles.filter(f => /assets/.test(f) && !/assets[\\/]images[\\/]products[\\/]/.test(f))) { const name = path.basename(f); const used = corpus.includes(name) || /^(favicon|apple-touch)/.test(name); if (!used) notes.push(`unreferenced asset: ${rel(f)}`); }

// dependencies
const pkg = JSON.parse(read(path.join(root, 'package.json')));
const sources = [...walk(path.join(root, 'backend')), ...walk(path.join(root, 'scripts')), ...walk(path.join(root, 'netlify')), ...walk(path.join(root, 'tests'))].filter(f => f.endsWith('.js')).map(read).join('\n');
for (const dep of Object.keys(pkg.dependencies || {})) if (!new RegExp(`require\\(['"]${dep.replace(/[/.]/g, '\\$&')}['"]\\)|from ['"]${dep}['"]`).test(sources)) problems.push(`unused dependency: ${dep}`);
for (const dep of Object.keys(pkg.devDependencies || {})) if (!sources.includes(dep) && !JSON.stringify(pkg.scripts).includes(dep)) notes.push(`devDependency not referenced by code or scripts: ${dep}`);

// external hosts
const hosts = new Set();
for (const f of [...html, ...css, ...js]) for (const m of read(f).matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) if (!/^(www\.w3\.org|example\.(com|test))$/i.test(m[1])) hosts.add(m[1].toLowerCase() + '  <- ' + rel(f));
notes.push('external hosts referenced by frontend files:\n    ' + ([...hosts].sort().join('\n    ') || '(none)'));

console.log(problems.length ? 'PROBLEMS:\n  ' + problems.join('\n  ') : 'No broken local references or unused dependencies.');
console.log('NOTES:\n  ' + (notes.join('\n  ') || '(none)'));
process.exit(problems.length ? 1 : 0);
