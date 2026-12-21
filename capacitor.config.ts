import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: "com.tejoc.app",
  appName: "Tejoc",
  webDir: "dist/capacitor",
  server: {
    hostname: "tejoc.com",
    url: "https://tejoc.com",
    androidScheme: "https",
    cleartext: false,
    allowNavigation: ["tejoc.com", "www.tejoc.com"],
  },
  plugins: {
    CapacitorCookies: {
      enabled: true,
    },
  },
};

export default config;
