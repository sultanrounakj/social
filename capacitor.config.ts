import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: "in.iconi.app",
  appName: "iConi",
  webDir: "dist/capacitor",
  server: {
    url: "https://iconi.in",
    cleartext: false,
    allowNavigation: ["iconi.in", "www.iconi.in"],
  },
};

export default config;
