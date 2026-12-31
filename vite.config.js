import { defineConfig } from 'vite';
import { gameCubeBridge } from './gamecube-bridge.js';
import { settingsStore } from './settings-store.js';

export default defineConfig({
  plugins: [gameCubeBridge(), settingsStore()],
  // Blender sources, downloads and binary assets are not watched: Windows file locks crash the watcher.
  server: { watch: { ignored: ['**/art/**', '**/public/assets/**', '**/settings.local.json'] } },
});
