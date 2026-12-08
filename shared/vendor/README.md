# Vendored libraries (so the apps start instantly, with or without internet)

- `firebase-10.13.2.js`: Firebase JS SDK 10.13.2 (app + auth + firestore) bundled to one ES module.
  Rebuild: `npm i firebase@10.13.2 esbuild` then
  `npx esbuild firebase-entry.js --bundle --format=esm --minify --platform=browser --target=es2020 --legal-comments=none --outfile=firebase-10.13.2.js`
  (`firebase-entry.js` lists the exported names; add a name there if the app starts using a new Firebase function).
- `jszip-3.10.1.min.js`: JSZip 3.10.1 (used only to read WhatsApp export zips).
