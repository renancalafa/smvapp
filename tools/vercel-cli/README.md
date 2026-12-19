# Locked Vercel CLI

This standalone package pins Vercel CLI 69.2.0. Use Node.js 24 and npm 11. Prepare it in a clean location without credentials or Vercel project linkage. Keep npm optional dependencies enabled. npm verifies package downloads against the lockfile and the verifier checks the installed launcher and native executable against recorded SHA-256 digests.

## Windows x64 (Command Prompt)

Run from the checkout root in a credential-free CMD session.

```bat
cd tools\vercel-cli
set VERCEL_TELEMETRY_DISABLED=1
npm ci --ignore-scripts --no-audit --no-fund && node verify.mjs && node node_modules\vercel\dist\vc.js --version && node_modules\@vercel\vc-native-win32-x64\bin\vercel.exe --version
```

## Ubuntu x64 (glibc)

```sh
cd tools/vercel-cli
export VERCEL_TELEMETRY_DISABLED=1
npm ci --ignore-scripts --no-audit --no-fund &&
  node verify.mjs &&
  node node_modules/vercel/dist/vc.js --version &&
  ./node_modules/@vercel/vc-native-linux-x64/bin/vercel --version
```

Both version commands must return 69.2.0. To avoid the JavaScript launcher's download fallback, execute the verified native binary by its explicit path. Keep install and verification credential-free.

No lifecycle scripts are required for the native CLI version checks on Windows. The Linux glibc x64 package cross-installed without scripts and its bytes were verified on Windows. Native execution on Ubuntu remains to be checked.
