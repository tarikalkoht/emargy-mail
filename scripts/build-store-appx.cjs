/**
 * Packages the built Tauri 2 Windows release into:
 *   1. release/Emargy-Mail-Setup-<version>.exe      (copied from Tauri NSIS bundle)
 *   2. release/Emargy-Mail-Store-<version>.appx     (Microsoft Store MSIX/APPX package with exact Store identity)
 *
 * Uses makeappx.exe from Windows Kits or electron-builder's winCodeSign cache.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version;
const releaseDir = path.join(root, 'release');
fs.mkdirSync(releaseDir, { recursive: true });

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function findMakeAppx() {
  const candidates = [];
  const kits = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin';
  if (fs.existsSync(kits)) {
    for (const ver of fs.readdirSync(kits).sort().reverse()) {
      candidates.push(path.join(kits, ver, 'x64', 'makeappx.exe'));
    }
  }
  const ebCache = path.join(process.env.LOCALAPPDATA || '', 'electron-builder', 'Cache');
  if (fs.existsSync(ebCache)) {
    const walk = (dir, depth = 0) => {
      if (depth > 4) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full, depth + 1);
        else if (entry.name.toLowerCase() === 'makeappx.exe' && full.toLowerCase().includes('x64')) candidates.push(full);
      }
    };
    walk(ebCache);
  }
  return candidates.find((p) => fs.existsSync(p)) || null;
}

// 1. Copy Tauri NSIS installer to release/Emargy-Mail-Setup-<version>.exe
const nsisDir = path.join(root, 'src-tauri', 'target', 'release', 'bundle', 'nsis');
if (fs.existsSync(nsisDir)) {
  const exes = fs.readdirSync(nsisDir).filter((f) => f.endsWith('.exe'));
  const exe = exes.find((f) => f.includes(`_${version}_`)) || exes.find((f) => f.includes(version)) || exes[exes.length - 1];
  if (exe) {
    const dest = path.join(releaseDir, `Emargy-Mail-Setup-${version}.exe`);
    fs.copyFileSync(path.join(nsisDir, exe), dest);
    console.log(`Copied NSIS installer: ${path.relative(root, dest)} (${(fs.statSync(dest).size / 1048576).toFixed(1)} MB)`);
  }
}

// 2. Build Microsoft Store .appx package with exact Partner Center identity
const appExe = path.join(root, 'src-tauri', 'target', 'release', 'emargy-mail.exe');
const sidecarExe = path.join(root, 'src-tauri', 'binaries', 'emargy-node-x86_64-pc-windows-msvc.exe');
const backendSrc = path.join(root, 'src-tauri', 'resources', 'backend');

if (!fs.existsSync(appExe)) throw new Error(`Missing Tauri release binary: ${appExe}`);
if (!fs.existsSync(sidecarExe)) throw new Error(`Missing staged Node sidecar: ${sidecarExe}`);
if (!fs.existsSync(backendSrc)) throw new Error(`Missing staged backend: ${backendSrc}`);

const makeAppx = findMakeAppx();
if (!makeAppx) throw new Error('makeappx.exe not found. Install Windows 10/11 SDK or ensure winCodeSign cache exists.');

const stage = path.join(root, 'src-tauri', 'target', 'release', 'appx-stage');
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(path.join(stage, 'assets'), { recursive: true });

fs.copyFileSync(appExe, path.join(stage, 'emargy-mail.exe'));
fs.copyFileSync(sidecarExe, path.join(stage, 'emargy-node.exe'));
copyDir(backendSrc, path.join(stage, 'resources', 'backend'));
fs.writeFileSync(path.join(stage, 'store-build.flag'), 'store\n', 'utf8');

// Copy WebView2Loader.dll if emitted alongside release binary
const wv2 = path.join(root, 'src-tauri', 'target', 'release', 'WebView2Loader.dll');
if (fs.existsSync(wv2)) fs.copyFileSync(wv2, path.join(stage, 'WebView2Loader.dll'));

// Copy Store tiles from build/appx
const tilesSrc = path.join(root, 'build', 'appx');
for (const file of fs.readdirSync(tilesSrc)) {
  fs.copyFileSync(path.join(tilesSrc, file), path.join(stage, 'assets', file));
}

const appxCfg = pkg.build?.appx || {};
const identityName = appxCfg.identityName || 'Emargy.EmargyMail';
const publisher = appxCfg.publisher || 'CN=112B294A-54AE-4C96-B3E6-995BF12817D1';
const publisherDisplayName = appxCfg.publisherDisplayName || 'Emargy';
const applicationId = appxCfg.applicationId || 'EmargyMail';
const displayName = appxCfg.displayName || 'Emargy Mail';
const minVersion = appxCfg.minVersion || '10.0.17763.0';
const maxVersionTested = appxCfg.maxVersionTested || '10.0.26100.0';
const manifestVersion = `${version.split('-')[0]}.0`;

const manifest = `<?xml version="1.0" encoding="utf-8"?>
<Package
  xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:desktop2="http://schemas.microsoft.com/appx/manifest/desktop/windows10/2"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  IgnorableNamespaces="uap desktop2 rescap">
  <Identity
    Name="${identityName}"
    Publisher="${publisher}"
    Version="${manifestVersion}"
    ProcessorArchitecture="x64" />
  <Properties>
    <DisplayName>${displayName}</DisplayName>
    <PublisherDisplayName>${publisherDisplayName}</PublisherDisplayName>
    <Logo>assets\\StoreLogo.png</Logo>
  </Properties>
  <Resources>
    <Resource Language="en-US" />
    <Resource Language="ar" />
  </Resources>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="${minVersion}" MaxVersionTested="${maxVersionTested}" />
  </Dependencies>
  <Capabilities>
    <Capability Name="internetClient" />
    <rescap:Capability Name="runFullTrust" />
  </Capabilities>
  <Applications>
    <Application Id="${applicationId}" Executable="emargy-mail.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements
        DisplayName="${displayName}"
        Description="${pkg.description}"
        BackgroundColor="transparent"
        Square150x150Logo="assets\\Square150x150Logo.png"
        Square44x44Logo="assets\\Square44x44Logo.png">
        <uap:DefaultTile
          Wide310x150Logo="assets\\Wide310x150Logo.png"
          Square310x310Logo="assets\\LargeTile.png"
          Square71x71Logo="assets\\SmallTile.png">
          <uap:ShowNameOnTiles>
            <uap:ShowOn Tile="square150x150Logo" />
            <uap:ShowOn Tile="wide310x150Logo" />
            <uap:ShowOn Tile="square310x310Logo" />
          </uap:ShowNameOnTiles>
        </uap:DefaultTile>
      </uap:VisualElements>
    </Application>
  </Applications>
  <!-- Pairing a phone (electron/phones.cjs). Declared here because the package folder changes with
       every update, and Windows would ask again each time. All profiles: Windows calls most home
       Wi-Fi "public". The app itself listens only while pairing or paired, to local addresses only. -->
  <Extensions>
    <desktop2:Extension Category="windows.firewallRules">
      <desktop2:FirewallRules Executable="emargy-node.exe">
        <desktop2:Rule Direction="in" IPProtocol="TCP" LocalPortMin="47814" LocalPortMax="47814" Profile="all" />
        <desktop2:Rule Direction="in" IPProtocol="UDP" LocalPortMin="47814" LocalPortMax="47814" Profile="all" />
      </desktop2:FirewallRules>
    </desktop2:Extension>
  </Extensions>
</Package>
`;

fs.writeFileSync(path.join(stage, 'AppxManifest.xml'), manifest, 'utf8');

const appxOut = path.join(releaseDir, `Emargy-Mail-Store-${version}.appx`);
fs.rmSync(appxOut, { force: true });
execFileSync(makeAppx, ['pack', '/d', stage, '/p', appxOut, '/o'], { stdio: 'inherit' });
console.log(`Built Microsoft Store package: ${path.relative(root, appxOut)} (${(fs.statSync(appxOut).size / 1048576).toFixed(1)} MB)`);
