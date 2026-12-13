/**
 * Stages the Node.js binary sidecar and minimal production backend files for Tauri 2.
 *
 * Output:
 *   - src-tauri/binaries/emargy-node-<target-triple>[.exe]
 *   - src-tauri/resources/backend/  (electron/*.cjs minus Electron-only files + prod node_modules only)
 */
const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function detectTargetTriple() {
  if (process.env.TAURI_TARGET_TRIPLE) return process.env.TAURI_TARGET_TRIPLE;
  try {
    const out = execSync('rustc -vV', { encoding: 'utf8' });
    const match = out.match(/^host:\s*(\S+)/m);
    if (match) return match[1];
  } catch {
    // fallback below
  }
  if (process.platform === 'win32') return 'x86_64-pc-windows-msvc';
  if (process.platform === 'linux') return process.arch === 'arm64' ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu';
  throw new Error(`Unsupported platform: ${process.platform}`);
}

const triple = detectTargetTriple();
const ext = process.platform === 'win32' ? '.exe' : '';
const binDir = path.join(root, 'src-tauri', 'binaries');
const sidecarDest = path.join(binDir, `emargy-node-${triple}${ext}`);

fs.mkdirSync(binDir, { recursive: true });
fs.copyFileSync(process.execPath, sidecarDest);
if (process.platform !== 'win32') fs.chmodSync(sidecarDest, 0o755);
console.log(`Staged Node sidecar: ${path.relative(root, sidecarDest)} (${(fs.statSync(sidecarDest).size / 1048576).toFixed(1)} MB)`);

// Stage minimal backend JS files (excluding Electron-only host files)
const backendDir = path.join(root, 'src-tauri', 'resources', 'backend');
fs.rmSync(backendDir, { recursive: true, force: true });
fs.mkdirSync(path.join(backendDir, 'electron'), { recursive: true });

const SKIP_BACKEND = new Set(['main.cjs', 'preload.cjs', 'print.cjs']);
for (const entry of fs.readdirSync(path.join(root, 'electron'), { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.cjs') && !SKIP_BACKEND.has(entry.name)) {
    fs.copyFileSync(path.join(root, 'electron', entry.name), path.join(backendDir, 'electron', entry.name));
  }
}

// Collect ONLY production dependencies and their transitive dependencies from node_modules
const rootModules = path.join(root, 'node_modules');
const destModules = path.join(backendDir, 'node_modules');
const visited = new Set();

function resolvePkgDir(name, fromDir) {
  let dir = fromDir;
  while (true) {
    const candidate = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function copyFiltered(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const name = entry.name;
    if (/^(test|tests|__tests__|docs|doc|example|examples|\.github|coverage|benchmark|benchmarks)$/i.test(name)) continue;
    const srcPath = path.join(src, name);
    const dstPath = path.join(dst, name);
    if (entry.isDirectory()) {
      copyFiltered(srcPath, dstPath);
    } else if (entry.isFile()) {
      if (/\.(md|markdown|ts|mts|cts|map|flow|tsbuildinfo)$/i.test(name)) continue;
      if (/^(README|CHANGELOG|HISTORY|AUTHORS|CONTRIBUTING|SECURITY|LICENSE)/i.test(name)) continue;
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function collect(name, fromDir) {
  const pkgDir = resolvePkgDir(name, fromDir);
  if (!pkgDir) return;
  const rel = path.relative(rootModules, pkgDir);
  if (visited.has(rel)) return;
  visited.add(rel);
  copyFiltered(pkgDir, path.join(destModules, rel));
  const meta = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  const deps = { ...(meta.dependencies || {}), ...(meta.optionalDependencies || {}) };
  for (const dep of Object.keys(deps)) collect(dep, pkgDir);
}

for (const dep of Object.keys(pkg.dependencies || {})) {
  collect(dep, root);
}

function dirSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    total += entry.isDirectory() ? dirSize(p) : fs.statSync(p).size;
  }
  return total;
}

console.log(`Staged production backend (${visited.size} packages): ${(dirSize(backendDir) / 1048576).toFixed(1)} MB uncompressed`);
