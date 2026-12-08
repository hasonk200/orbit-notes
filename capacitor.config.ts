import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'io.github.hasonk200.orbit',
  appName: 'Orbit',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    hostname: 'localhost',
  },
  ios: {
    contentInset: 'automatic',
  },
  plugins: {
    // Native Google sign-in only (src/sync/firebase.ts); the other providers stay out of the app.
    SocialLogin: {
      providers: { google: true, facebook: false, apple: false, twitter: false },
      logLevel: 1,
    },
  },
};

export default config;
