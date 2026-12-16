import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
// Each automatic deploy gets its own patch number (major.minor come from package.json),
// so the version in the sidebar goes up every time a pull request is merged.
const build = process.env.ORBIT_BUILD_NUMBER;
const version = build && /^\d+$/.test(build) ? pkg.version.replace(/^(\d+\.\d+)\.\d+.*$/, `$1.${build}`) : pkg.version;
let commit = '';
try { commit = execSync('git rev-parse --short HEAD').toString().trim(); } catch { /* not a git checkout */ }

/**
 * The built stylesheet would hold up the first paint until it downloads. The splash has its own
 * inline styles, so load the stylesheet in the background (main.tsx keeps the splash up until it is in).
 */
function nonBlockingCss(): Plugin {
  return {
    name: 'orbit-non-blocking-css',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: (html) =>
        html.replace(/<link rel="stylesheet"([^>]*?)href="([^"]+\.css)"([^>]*)>/g, '<link rel="stylesheet"$1href="$2"$3 data-orbit-css media="print" onload="this.media=\'all\'">'),
    },
  };
}

// A first visit can finish loading JS before the worker controls the page. Include lazy views
// too: a note, Settings and backup export must open even if they weren't visited online.
function offlineBundle(): Plugin {
  return {
    name: 'orbit-offline-bundle',
    apply: 'build',
    writeBundle(options, bundle) {
      const assets = Object.keys(bundle).filter((path) => /\.(js|css)$/.test(path)).sort();
      const source = readFileSync(new URL('./public/sw.js', import.meta.url), 'utf8');
      writeFileSync(join(options.dir ?? 'dist', 'sw.js'), source.replace('/* build assets */ []', JSON.stringify(assets)));
    },
  };
}

export default defineConfig({
  // GitHub Pages serves the app under /orbit-notes/
  base: process.env.GITHUB_PAGES ? '/orbit-notes/' : '/',
  plugins: [react(), nonBlockingCss(), offlineBundle()],
  server: { port: 5175 },
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __APP_COMMIT__: JSON.stringify(commit),
    __APP_BUILT__: JSON.stringify(new Date().toISOString().slice(0, 10)),
  },
});
