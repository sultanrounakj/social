import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: "com.tejoc.app",
  appName: "Tejoc",
  webDir: "dist/capacitor",
  server: {
    hostname: "tejoc.com",
    url: "https://tejoc.com",
    cleartext: false,
    allowNavigation: ["tejoc.com", "www.tejoc.com"],
  },
};

export default config;
