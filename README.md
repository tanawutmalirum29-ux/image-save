# Image Vault

Private image archive for the AI-CODE-CHAT Studio. GitHub stores this application's source code; image bytes are stored in a private Cloudflare R2 bucket.

[คู่มือเชื่อม AI-CODE-CHAT และลำดับการ Deploy](STUDIO_VAULT_TH.md)

## Architecture

- `public/` is the private gallery UI served by this Worker.
- `src/index.js` exposes a browser session-protected gallery API and a separate service-token-protected API used by the AI application.
- `IMAGE_BUCKET` is a private R2 binding. Do not enable public bucket access.
- Studio copies selected outputs into R2 on request or when automatic saving is enabled. The Worker verifies the uploaded object before acknowledging it. Saving preserves the Studio copy.
- Archived images can still be previewed, downloaded, and loaded back into Studio as references through the AI application's authenticated media endpoint.

## Deploy

1. Create a Cloudflare account and enable R2 Object Storage.
2. From this repository, install Wrangler and authenticate:

   ```bash
   npm install --save-dev wrangler
   npx wrangler login
   ```

3. Create the bucket (the name must match `bucket_name` in `wrangler.toml`):

   ```bash
   npx wrangler r2 bucket create image-save
   ```

4. Generate three independent secrets and store them in the Worker. Use a long random `VAULT_SERVICE_TOKEN`; set `VAULT_VIEW_PASSWORD` to the private password you intend to use for the gallery; set `VAULT_SESSION_SECRET` to another long random value.

   ```bash
   npx wrangler secret put VAULT_SERVICE_TOKEN
   npx wrangler secret put VAULT_VIEW_PASSWORD
   npx wrangler secret put VAULT_SESSION_SECRET
   ```

5. Deploy:

   ```bash
   npx wrangler deploy
   ```

6. Open the deployed `https://image-save.<your-subdomain>.workers.dev` URL and sign in with `VAULT_VIEW_PASSWORD`.

## Connect AI-CODE-CHAT

Set these environment variables in the AI application's server environment:

```env
IMAGE_VAULT_URL=https://image-save.<your-subdomain>.workers.dev
IMAGE_VAULT_TOKEN=<same value as VAULT_SERVICE_TOKEN>
IMAGE_VAULT_PUBLIC_URL=https://image-save.<your-subdomain>.workers.dev
IMAGE_ARCHIVE_AFTER_DAYS=7
IMAGE_ARCHIVE_INTERVAL_MINUTES=60
```

The service token is server-only. Never put it in browser JavaScript, a public repository, or a `VITE_`/`NEXT_PUBLIC_` variable. Do not commit `.dev.vars` or production secrets.

The gallery is password-protected and the R2 bucket remains private. Do not turn on the public `r2.dev` endpoint for this deployment.

## Local development

Copy `.dev.vars.example` to `.dev.vars`, fill in secrets, create a local R2 bucket with Wrangler, and run:

```bash
npx wrangler dev
```

The local R2 bucket is separate from production. Never test destructive delete operations against the production bucket.

## Browser uploads and albums

Sign in to the existing private gallery. Use **＋ อัปโหลดภาพ** to select one or more PNG, JPEG or WebP images (50 MiB per file). Files are sent individually to the Worker and verified in R2; the browser never receives the service token. Basic file signatures are checked, not a full image decode.

Use **＋ สร้างอัลบั้ม** to create an album, optionally select it before uploading, and use **＋ อัลบั้ม** on existing photos to add them to one or more albums. **นำออก** removes only the selected album membership. Deleting an album preserves originals; albums with over 1,000 membership entries must be reduced before deletion. **ลบถาวร** deletes the underlying image. Stale membership records for deleted images are ignored on listing. Albums and membership records are scoped to the same configured viewer owner (VAULT_DEFAULT_LOGIN) as existing images; no public R2 access or new secrets are needed. Album list pagination uses R2 cursors and gallery search/counts cover loaded items only.

Existing internal AI service endpoints and image object keys are retained. Redeploy the Worker to make the new interface available. Run `npm test` before deploying.

## Gallery interface

The gallery uses a responsive photo-first grid. Tap a photo to open its full-frame viewer, with download and album actions; permanent deletion and removal are in the photo's overflow menu. The album overflow menu holds rename/delete, and the top overflow menu holds refresh/logout. The upload dialog accepts multi-select and desktop drag/drop. Dialogs are styled in `public/style.css` rather than using browser alert, confirm or prompt. The operating-system file picker remains necessary for local file selection. The existing authentication, storage and service APIs are unchanged.

## Videos and free storage guard

Browser uploads support MP4, WebM and MOV (50 MiB per file), with basic container signature checks. Playback depends on browser codec support; R2 stores originals without transcoding. Video tiles use a play icon instead of downloading videos as thumbnails. Authenticated byte-range requests support seeking. The service API defaults to images. Studio requests media=all for images and videos. The same R2 object namespace and album memberships are retained.

The global `VaultQuota` SQLite-backed Durable Object serializes all app write requests. It scans all R2 object sizes (all owners, indexes and album records) before the first write in each request and fails closed if quota cannot be checked. The maximum is 9,990,000,000 bytes, reserving 10,000,000 of the 10 GB standard storage free allowance. Replacements are conservatively charged in full within a request. Uploads reserve both media and index bytes. No automatic deletion occurs. `/api/storage` returns authenticated actual bucket usage; this is not a Cloudflare account billing meter. Direct R2/S3/dashboard writes, other buckets, historical monthly storage and operation counts are outside the guard. Use Standard storage only and avoid direct writes. R2 listing operations and Durable Object requests have separate free limits. Deploy with Wrangler to apply the new binding/migration; writes deliberately fail if the binding is absent. Run npm test before production deployment.

## Android install and offline vault

Open the HTTPS vault in Chrome on Android and choose Install app / Add to Home screen. The service worker caches only public app-shell files, never private API responses. Every page launch requires a password; installed standalone mode also locks when backgrounded, except a temporary native file-picker window (up to two minutes). The first offline setup requires successful online login. Offline files and metadata are encrypted in IndexedDB using AES-256-GCM with PBKDF2-SHA256 (600,000 iterations, random salt), with a 1 GB device cap and 50 MiB per file. No password or decryption key is persisted. Choose a strong vault password. Save a file from its viewer menu or save the currently loaded list from the app menu. The In-device tab shows encrypted copies; no internet is needed to view them after unlocking. The app is read-only offline, and requires online login after reconnecting; new files appear after online refresh; while the unlocked app is visible in the all-files collection it checks the first page every 60 seconds. No background push or unattended downloads. Browser storage may be evicted, and deleting a cloud file on another device does not revoke a local offline copy. If the vault password changes, old offline copies require the old password or can be cleared from the login page without affecting cloud files. Do not rely on browser storage as the only backup. Local downloads are ordinary unencrypted files outside the app. Codec support varies by Android device.

## Android APK (Phase 1 / developer preview)

The initial APK is a small native Android WebView shell, not a Capacitor bridge. It uses the exact HTTPS vault origin entered at first launch, with the existing web login and encrypted offline IndexedDB. There is no hardcoded password, service token, native JS bridge or unrestricted web navigation. Android FLAG_SECURE protects normal screenshots and recent-task previews. Leaving the app locks/reloads the web UI; the system picker is a temporary exception. Never enter a vault password into an untrusted domain.

**Build and install:** GitHub Actions → Android APK → select a successful run → download the `image-vault-android` artifact → extract `ImageVault-debug.apk`. This is a debug preview, not a stable release. The debug application ID is `com.tanawut.imagevault.debug`. Local builds require JDK 17, Gradle 8.9 and SDK 35: `gradle -p android assembleDebug`. The first online launch must finish caching the web app before offline use. WebView offline behavior, file chooser, video, lifecycle and native download need real-device QA; do not treat this preview as a production security audit.

**Web updates:** the APK loads the same trusted HTTPS origin as the PWA. UI and backend changes require no new APK. `npm run deploy` stamps the service worker cache version from actual web asset contents; in Cloudflare Workers Builds set the Build command to `npm run prepare:web` and Deploy command to `npx wrangler deploy`. The new shell is cached before activation and applied when the app is locked/reopened. Keep API changes backward compatible. This uses HTTPS deployment trust rather than a custom signed OTA bundle, and does not download native executable code.

**Signed releases:** keep package ID `com.tanawut.imagevault` and the same private signing key for all future releases. Configure GitHub Actions repository secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_STORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. Keep the private keystore backup outside GitHub. Increase VERSION_CODE in android/version.properties for every release; set VERSION_NAME and create a matching tag `android-v<VERSION_NAME>`. The workflow verifies the APK signature and publishes the APK with SHA256SUMS.txt on GitHub Releases. Android requires user approval to install an APK update; debug APKs have different app IDs and may have ephemeral signing keys. No in-app release downloader yet.

Phase 2+ still requires a native encrypted file store, Android Keystore, share intents, background sync, offline export and automated device tests. Current offline data lives inside WebView and is subject to WebView storage limitations. Online export is a normal Downloads file and is not encrypted. Cloud R2 data and the original PWA are unchanged.

### Alpha.2 security and build hardening
SDK setup is explicit and lint remains enabled; API 27-only navigation-bar styling is removed for Android 8.0. Native origin rules have JVM regression tests. On normal backgrounding the WebView is destroyed; a fresh view expires the viewer session cookie before loading the gallery. Cross-origin WebView requests are denied. The picker is covered while external and a result older than two minutes requires a new login. The service worker uses its own versioned shell cache. Offline media still uses encrypted WebView IndexedDB; no Keystore-backed media store, background sync or native share integration yet. Real-device testing remains required.

### Alpha.3 gallery export
Android 10+ with a compatible Android System WebView: tap the viewer's save button to export an original image or video (online or already saved offline) into the system gallery. Images are stored in Pictures/Image Vault, videos in Movies/Image Vault. MediaStore pending rows are published only after the full file has been written; failures delete the pending row. The origin-scoped main-frame web message channel transfers at most 128 KiB per chunk, supports only the six approved MIME types and a 50 MiB file limit, and aborts on backgrounding. No broad read-storage permission is requested. Exported files are not encrypted by Vault and may be visible to other apps or gallery backup. The encrypted offline copy is unchanged. Android 8/9 and WebViews without WEB_MESSAGE_LISTENER do not support this export in alpha.3. Browsers keep their normal download behavior. APK and web deployment must both be current. Real-device testing is required.

### Alpha.4 security hardening
Viewer sessions expire after 2 hours and are checked against a SQLite-backed VaultAuth Durable Object; online logout revokes the server session and changing the viewer password invalidates earlier signed tokens. Existing viewer cookies need a new login after deployment. Per-IP login throttling permits five failed attempts per 15 minutes; distributed guessing and denial-of-service are not eliminated. A new Wrangler migration auth-v2 creates the binding. All media remains in the original R2 bucket. Service API remains backward compatible, with optional VAULT_SERVICE_OWNER_ONLY=true to restrict the service to VAULT_DEFAULT_LOGIN's hashed owner; verify AI-CODE-CHAT uses exactly that login before enabling. Service token and session secret must be independent long random server-only secrets. HTTPS and strict Bearer are required; never enable R2 public access. No private media is cached in plaintext by the worker or app shell. Android release minification is only a reverse-engineering deterrent. Offline copies cannot be remotely revoked while disconnected. Online logout is best effort during sudden app backgrounding; the local WebView is destroyed and cookies cleared on next launch, but a stolen server token can remain valid until expiration or explicit logout/password rotation. No device attestation, certificate pinning or end-to-end encryption against the server is claimed. Exported gallery media is intentionally unencrypted. Confirm deployment, secret settings and real-device behavior before storing sensitive files.

### Android alpha.5
- Rename cloud media from the viewer menu; original object ID and album membership stay unchanged. Download names use UTF-8. Existing offline copies retain their original name until replaced.
- Video cards decode a visible frame on demand (one at a time), including offline videos; unsupported codecs keep the play icon. No public poster URLs or permanent poster cache.
- Select files using the Android picker, then tap the background upload button. A native data-sync foreground service streams the selected files and reports progress via notifications; the UI still locks. Tickets authorize one object each for up to two hours; they cannot read the vault. Logout cancels the local service. Password rotation invalidates tickets. Maximum 30 files per batch, 50 MB each. Force stop, OS termination, revoked URI permission or lost network can interrupt a batch; there is no persistent resume or auto-retry. Deploy the Worker before using the new web/native features.

### Android alpha.6
Background upload uses 1 MiB confirmed chunks. On connection failure the service checks the server offset and retries only unconfirmed chunks. Open Upload → Manage upload queue to pause, resume or remove an individual item. Completed media is never deleted by queue cancellation. Cancelled staging data may need connectivity for immediate server cleanup; expired objects are removed by an hourly Worker cron. The in-memory queue does not survive OS process death, force stop or reboot; tickets expire after two hours. Finalization temporarily requires room for staged and final bytes; the existing 50 MB limit remains. Deploy Worker and APK together. The browser upload button remains a non-resumable foreground path.

### Android alpha.7 — large files
New Android builds negotiate multipart protocol 2. Maximum per-file size is 9,989,000,000 bytes (9.989 decimal GB), subject to available space and 128 KiB per active reservation. R2 assembles 16 MiB parts directly; the Worker never buffers the whole object. The legacy 50 MiB buffered API and alpha.6 client remain compatible. Web uploads above 50 MiB use multipart while the page remains unlocked; use Android background upload for longer jobs. Tickets last six hours and the Android service stops before the Android 15 data-sync foreground-service time budget; process death/force stop is not resumable yet. Expired multipart sessions are aborted by hourly cleanup. Native gallery export downloads 8 MiB ranges and writes chunks to MediaStore; encrypted offline copies remain capped at 50 MiB. Large-file rename updates the index metadata, not the bytes. Actual maximum depends on remaining space; no paid quota increase. Cloudflare deployment is required before testing on a device.

### Android alpha.8 — server-controlled storage quota

The old 9.989 GB hardcoded per-file ceiling is removed for web uploads and the alpha.8 native client. The server calculates the admissible multipart size using the configured total storage budget and reservation overhead, then atomically checks available space when the upload starts. The authenticated storage APIs expose `limitBytes`, `remainingBytes`, `multipartMaxBytes` and `maxUploadBytes` (the current available budget for a new multipart file). The web UI uses these values rather than fixed storage labels. The default is still 9,990,000,000 bytes, with 10 MB reserved from the nominal 10 GB free storage allowance.

To opt in to a larger paid capacity without editing source or rebuilding the APK, run `npx wrangler secret put VAULT_STORAGE_LIMIT_BYTES` and enter a positive integer in decimal bytes, e.g. `50000000000` for 50 GB. Invalid nonempty settings fail closed. Remove the optional secret to restore the default. The configured quota is an application guard, not a guarantee of free Cloudflare usage; operations and actual billed storage may incur charges. Do not write directly to the bucket outside the quota guard.

The current transport retains 16 MiB parts and R2's 10,000-part maximum (167,772,160,000 bytes per object, before available-storage checks). This keeps memory usage bounded and preserves protocol-2 compatibility. Alpha.7 APKs retain their original native size limit; update to alpha.8 for larger background uploads and gallery export. Legacy buffered API and encrypted offline storage still have 50 MiB per-file safety limits. Six-hour upload tickets, native service lifetime and process-death resume limitations remain unchanged. Deploy the Worker and web shell before testing the updated APK.

### ป้องกันการอัปโหลดชื่อไฟล์ซ้ำ

การอัปโหลดผ่านเว็บและ Android จะตรวจชื่อไฟล์ปัจจุบันในคลังทั้งหมด (ไม่แยกอัลบั้ม, ไม่สนตัวพิมพ์เล็กใหญ่) ก่อนส่งข้อมูล โดยข้ามไฟล์ซ้ำ ไม่เขียนทับ และไม่เปลี่ยนอัลบั้มของไฟล์เดิม แม้ขนาดหรือเนื้อหาต่างกัน ระบบตรวจซ้ำที่เซิร์ฟเวอร์และตอนเริ่ม/จบการอัปโหลดแบบแบ่งส่วนด้วย หากต้องการเก็บไฟล์อีกชุดให้เปลี่ยนชื่อก่อนอัปโหลด แอป Android alpha.9 แสดงจำนวนที่ข้ามแยกจากจำนวนที่บันทึกสำเร็จ ส่วน API ภายในที่อ้างอิง ID ยังคงพฤติกรรมเดิม

## คลังไฟล์โปรเจกต์ (Project Vault)

เปิด **คลังไฟล์โปรเจกต์** จากหน้าหลักหลังล็อกอิน สร้างโปรเจกต์และอัปโหลดไฟล์ทุกชนิดทีละไฟล์ (ZIP, HTML, เอกสาร ฯลฯ) โดยแต่ละการอัปโหลดเป็นเวอร์ชันใหม่ แม้ชื่อซ้ำ ต่างจากคลังภาพ ระบบเก็บเวอร์ชันล่าสุดเสมอและลบประวัติเก่าที่สุดหลังบันทึกเวอร์ชันใหม่สำเร็จจนเหลือรวมไม่เกิน 100,000,000 ไบต์ หากไฟล์ล่าสุดใหญ่กว่า 100 MB จะเก็บไฟล์นั้นเพียงไฟล์เดียว กดดาวน์โหลดล่าสุดหรือเวอร์ชันเก่าได้ ลบรายไฟล์ได้ ลบทั้งโปรเจกต์ต้องยืนยันรหัสผ่านคลังที่เซิร์ฟเวอร์และใช้การจำกัดการลองรหัสเดิม ทุกไฟล์อยู่ใน R2 เดิมและนับโควตารวม; ต้องมีพื้นที่พอบันทึกไฟล์ใหม่ก่อนลบเก่า ไม่มีการเปิดไฟล์ HTML/โปรแกรมในโดเมนคลัง: ส่งเป็น attachment เท่านั้น การอัปโหลดแบบแบ่งส่วนใช้พื้นที่สำรองและล้างงานหมดอายุผ่าน cron เดิม ต้องเปิดหน้าไว้ระหว่างอัปโหลดโปรเจกต์ (ไม่ใช่คิวภาพเบื้องหลัง) Android alpha.10 รองรับตัวเลือกไฟล์ทุกชนิดและดาวน์โหลดโปรเจกต์ลง Downloads บน Android 10+.

### Gallery cache และการเรียงไฟล์ (alpha.11)

รายการ metadata ของคลังถูกดึงครบทุกหน้าและใช้ร่วมกันระหว่างอัลบั้ม โดยอัลบั้มเรียกเฉพาะ ID สมาชิก ไม่ดาวน์โหลดไฟล์ภาพซ้ำเมื่อสลับแท็บ ภาพย่อและปกวิดีโอที่สร้างสำเร็จเก็บใน RAM แบบ LRU สูงสุด 400 รายการหรือ 24 MiB ของสตริง ไม่มี persistent private cache และล้างเมื่อแอปล็อก การค้นหา/เรียงชื่อ วันที่ ขนาด MIME หรือวันที่อัปโหลด และตัวกรองภาพ/วิดีโอใช้กับรายการทั้งอัลบั้มก่อนแสดงครั้งละ 60 รายการ การรีเฟรชและการเปลี่ยนข้อมูลจะ invalidate metadata แต่เก็บปกที่ยังใช้ได้; การตรวจเบื้องหลังตรวจ 40 รายการล่าสุดทุก 60 วินาที อัลบั้มที่เคยเปิดอาจต้องรีเฟรชเพื่อเห็นการเปลี่ยนแปลงจากเครื่องอื่นที่ไม่ใช่รายการล่าสุด การโหลด metadata ครั้งแรกอาจช้าในคลังขนาดใหญ่มาก และไฟล์ที่หลุด LRU ต้องสร้างปกใหม่

### Android background offline downloads (alpha.13)
Enable automatic offline files and background downloads, choose mobile/Wi-Fi policy, then wait for the queue to be handed to Android. The foreground dataSync service is independent of the WebView and continues through ordinary screen lock and switching apps. Download-only capabilities are scoped to a single object and expire in eight hours; password rotation invalidates them. Per-file random AES keys are wrapped in the password-encrypted IndexedDB, and only authenticated ciphertext is persisted in private native staging. After unlocking (including offline unlock), completed staging is imported into the encrypted library. Interrupted native writes resume at the last complete 256 KiB checkpoint. The app does not keep a vault password or reusable viewer session in the service. Native jobs use the selected rate and network profile, and pause while uploading unless simultaneous transfer is enabled. A batch holds up to 100 items. The OS may stop dataSync services (Android 15 shares a six-hour allowance per 24 hours), or force-stop/kill the app; in those cases unlock again to renew the limited tickets and resume. This is not an unrestricted background daemon. Native staging and import can temporarily require additional disk space. The Worker and APK must both be updated; real-device lifecycle and throughput checks are still required.


### Android alpha.14 — visible settings and UI shipped in the APK

The earlier APKs loaded `/` from the configured Worker. An APK update alone therefore did not deliver UI changes that remained on an undeployed branch. Alpha.14 packages the exact HTML, JavaScript, styles and icons into the APK and loads them from `/__vault_app__/14/index.html` on the same configured HTTPS origin. Native request interception serves only this versioned, explicit asset list; `/api/` continues to the server. Existing root service workers do not intercept the new namespace, and the bundled page does not register a web service worker. The origin and encrypted IndexedDB database name remain unchanged. Gradle packaging fails if a required UI dependency is missing. APK users now receive UI updates with an APK update; browser/PWA users continue to receive deployed web updates.

The labeled **ตั้งค่า** button is directly visible in the sticky main header. Settings open immediately with a loading/error state, so a storage read failure cannot make the button silently do nothing. The dialog keeps Close and Save visible while its content scrolls. It shows the UI version and checks server support instead of assuming an APK update deployed the Worker. The authenticated `/api/capabilities` endpoint reports feature support; existing alpha.13 Workers are recognized by their side-effect-free invalid-ticket-batch response. Older servers display a clear update notice and use foreground offline downloads while the vault remains open. Native background downloads still require the updated Worker and device/network policy; bundling UI does not add server endpoints.

Validation includes web/Worker behavior tests, APK asset packaging and namespace checks, JVM origin/asset policy checks, Android compile/lint, and a browser UI harness (`test/ui-smoke.mjs`) with real IndexedDB/encryption and mocked server/native responses. The harness checks mobile settings accessibility, persistence and read failures, paginated sorting, upload error visibility and server capability states. Browser/native mocks are not physical-device background lifecycle verification.

Debug previews may use a different signing certificate from an earlier APK, because the existing CI debug signing key is not persisted. Do not uninstall an existing app solely to resolve an update conflict without preserving its offline data. A production update chain requires the original private signing key.

The alpha.14 build also provides `ImageVault-alpha14.apk`, an independent preview with application ID `com.tanawut.imagevault.alpha14` and launcher label **Image Vault 14**. This can be installed alongside an earlier differently signed debug APK without uninstalling it. Enter the same vault URL and sign in again. Cloud files remain available through that server; old offline copies remain in the old app's sandbox and are not automatically migrated. The existing `.debug` artifact is still produced for certificate-compatible development updates. No private signing key is committed or published.

### Android alpha.15 — compact gallery and video interface

- Compact fixed-size sort and type controls, direct project library navigation, and a single settings button.
- Full-file offline check mark only, clean video covers, app-owned selections and confirmations, and an app-styled native upload queue.
- HTML5 decoding with app controls and immersive Android fullscreen; secure locking and encrypted offline storage are preserved.
- CI builds a separately installable Image Vault 15 preview; it does not migrate the private storage of earlier previews. Keep previous installations and offline copies until verified. Production updates still require the original release signing key.


### Android alpha.16 — stable signed release and cached server UI

The stable install is **ImageVault.apk**, package com.tanawut.imagevault, signed on main and android-v tags with the repository's existing four ANDROID_* signing secrets. Keep the original key and certificate permanently; increment VERSION_CODE for native releases. Main builds provide the signed APK as an Actions artifact; version tags publish it. The debug and alpha preview are separate installations, not an update path. Existing preview offline data stays in the old app; do not uninstall it until you have backed up important files.

Release signing is checked before SDK installation and emulator tests. The preparation script accepts Base64 copied with line wrapping, CRLF or surrounding quotes, validates the decoded JKS/PKCS12 file, and verifies the configured alias and passwords with `keytool` before exposing its path to Gradle. It does not change the private key or print secret values. Invalid or incomplete data fails with a specific diagnostic and the temporary signing file is removed. If the secret itself is damaged, re-encode the original backed-up keystore and update `ANDROID_KEYSTORE_BASE64`; do not generate a replacement key. Repository secrets are only read on `main` and release tags, never on pull-request builds.

On Cloudflare use npm run prepare:web before deployment (npm run deploy includes this step). The build generates a public, native-version-scoped UI manifest and SHA-256-addressed HTML/CSS/JS/icon files under /__vault_update__/16/. The APK starts from its bundled or last verified cached UI immediately. It checks on Wi-Fi at launch (at most once every 30 minutes); the settings button can check using mobile data with the configured download rate. It only requests changed assets and stages a complete verified snapshot atomically. It switches snapshots on the next app reopen, never while viewing or transferring files. No cookies, secrets, APK, dex or native code are downloaded by the UI updater. HTTPS redirects and other origins are rejected. This is trust in the configured HTTPS server, not independent cryptographic signing of UI manifests. A failed check leaves the current UI unchanged; settings can reset the cached UI to the bundled copy. If necessary use Android's Clear cache (not Clear storage/data) to remove the public UI cache. Encrypted media stays in IndexedDB. Keep native versionCode unchanged for compatible UI-only updates; a native compatibility change requires a new APK and a new scoped bundle. Previous native versions retain their last cached or bundled UI.

Cloudflare: Wrangler's `[build]` command now runs `npm run prepare:web` automatically during deploy (including direct `npx wrangler deploy`). CI dry-runs the Worker and verifies the native UI manifest without using Cloudflare credentials. This validates the repository's deployment bundle, not live Cloudflare account configuration.

### Alpha.16 UI update — recover offline copies from existing device files

With **เก็บสำเนาไฟล์ที่อัปโหลด** enabled, select a local original again after reinstalling. The existing filename collision is still skipped on the cloud; before importing into the encrypted offline library the updated UI verifies size, MIME and SHA-256 of every 8 MiB range against the authenticated existing media ID and its stable R2 revision. Old multipart objects work without stored whole-file checksums. Only small digest/metadata responses travel to the device; the Worker reads the existing R2 ranges, so verification still requires a connection and R2 operations. Names alone never prove content identity. Mismatched, unavailable, oversized or quota-exceeding files are not marked ready; keep originals until the full green check appears. The existing 1 GiB per-file offline limit and configured local quota remain. Background batches preserve native picker order with signed no-op tickets for known duplicates, without provisional IDs for them; all-duplicate batches avoid launching the service. A collision arising after a new upload ticket was issued can still leave a pending local original rather than a confirmed remote copy; reselect the original to adopt it. No Android native change or signing change is needed: deploy the Worker and its version-16 UI bundle together and check for UI updates in settings. The project-file vault is unchanged.

### Android alpha.17 — automatic public UI updates on any internet connection

APK and running UI versions are shown separately at login and in Settings, with a short content-derived UI revision. The version-17 APK automatically checks on any validated network (including mobile data), using configured download rates and a 30-minute successful-check / 1-minute failed-check cooldown. The UI retries while open or after reconnecting; a verified update is staged for the next app reopen and the staged revision is distinct from the running one. It does not change media-download Wi-Fi-only or automatic-offline preferences. The build continues publishing the same compatible UI for alpha.16 at /__vault_update__/16/; alpha.16 users on the original bundled UI may need to press Check update once using mobile data, after which the updated UI uses the existing bridge for automatic checks. The alpha.17 APK is only needed for native changes / automatic checking from the first launch. It retains the Production application ID, signing key, origin and IndexedDB data; do not uninstall alpha.16. Each new UI release should update the human-readable UI version marker; the deterministic revision changes automatically whenever a shell asset changes. Failed verification retains the previous snapshot. Cloudflare must deploy the server and both public bundles together.

### Image Vault 1.0.1 / ImageVaultUI 19 — device-managed offline storage

Remove the app's 1/5/10 GB offline budget and 128 MiB persistent-cover budget, and the 1 GiB per-file restriction in the web vault, signed download tickets, and native spool. Existing encrypted IndexedDB records, spool checkpoints and preferences are retained. Usage is displayed without a fixed maximum; the browser's storage estimate and actual OS storage availability still apply. The native service keeps bounded 256 KiB chunks, a 100-job batch, authenticated ciphertext and its Android foreground-service time limit. Older Alpha 16/17 APKs receive the new compatible UI but their compiled native per-file and batch limits remain; use the new signed APK for large background downloads, or foreground downloads on the older APK. The cloud R2 quota, thumbnail memory-cache bounds and per-thumbnail validation are unchanged. Public update manifests are still published for 16 and 17. UI updates activate after the Activity/WebView is reopened, not during transfers. Full-size media playback and large Blob operations remain subject to WebView/device limits.

Production version names are numeric (major.minor.patch); the first production update is **1.0.1**, with Android versionCode 18 retained for in-place upgrades. The interface uses an independently increasing integer, **ImageVaultUI 19**. UI-only changes increment that integer, not the APK version. Technical hashes remain in update metadata but not the normal version label. Older installed APKs continue to report their actual legacy version until upgraded. Production uses ImageVault.apk and the original signing key; debug and preview artifacts are separate builds.

### Image Vault 1.0.2 / ImageVaultUI 20 — MPEG-TS imports

Android inspects selected media bytes regardless of file name/MIME. MPEG-TS input (.ts, .mp4.ts or renamed .mp4) is remuxed locally to MP4 using MediaExtractor/MediaMuxer before the same prepared file reaches WebView and the background uploader. H.264/H.265 and AAC tracks are copied without re-encoding; unsupported tracks or malformed streams fail visibly instead of silently dropping audio/video. Keep the source; the private temporary MP4 is deleted when the selection is discarded, after background upload, or on the next process start. Conversion runs before upload while the app is open and requires temporary device space. Web-only and older APK clients normalize supported media by bytes and explain that actual TS requires 1.0.2. The server still requires valid MP4/WebM/image signatures. Existing signed APK identities, encrypted offline data and UI compatibility are preserved.

### Image Vault 1.0.3 / ImageVaultUI 26 — Android picker recovery and bounded upload memory

The APK saves the original Android document URI references and selected album to app-private preferences immediately after a media picker returns. It takes persisted read-only document grants (no broad storage permission), before opening or converting the selected media in WebView. Up to 30 media originals can be recovered after an Activity recreation, renderer death, or process termination once the Android picker result has been delivered. After signing in, open Upload, tap the file selector and choose **กู้คืน**. A selected album that no longer exists must be chosen again. **ล้างรายการที่บันทึกไว้** removes the local references and their app-owned grants, not original or cloud files. No vault password, decryption key, session cookie, upload ticket, or media bytes are stored in the draft; the app's existing private preference storage and backup prohibition apply. The stored document identifiers themselves are not separately encrypted by this feature.

The native picker grace is 15 minutes rather than two minutes; returning later preserves delivered originals but still locks the vault. Ordinary backgrounding, app reopen, and renderer death still require the existing password; the UI no longer independently locks a supported native picker after two minutes. File providers that do not supply persistent grants, revoked permissions, deleted originals and picker results never delivered by Android cannot be recovered automatically. Project file inputs, old APKs and browser-only file pickers do not use this new native draft. TS conversion is restarted from the original if interrupted. One recoverable media batch is retained at a time; a running native upload must finish or stop before selecting another batch.

Completed foreground uploads and fully completed native batches clear the matching saved draft. A failed or interrupted batch can be selected again; already committed cloud files are skipped by the existing filename duplicate policy. The current native upload service does **not** persist multipart tickets across process death; a restarted interrupted upload can require a fresh ticket and restart the incomplete file. Cancelled/failed batches remain available until explicitly discarded. No automatic upload starts on unlocking.

While the upload dialog or another app is visible, the UI stops starting gallery photo/video preview work and cancels an active video cover wait; devices reporting 4 GiB RAM or less use one concurrent photo load. Native upload preserves the server's 16 MiB multipart protocol but streams the request from the source using an 8 KiB read buffer instead of allocating a full 16 MiB array. Network retries still seek to the server-confirmed part. This reduces peak upload buffering, not all system memory usage or heating.

Device QA: install the matching signed APK without uninstalling; choose media with a real Android DocumentsProvider, enable Developer options → Don't keep activities, and return from the picker. Sign in, restore the same files and album, then test cancel, grant revocation, a TS file, and an interrupted background upload. Also check normal app switching still locks and WebView renderer termination reopens the locked shell. Browser and Android regression tests exercise the UI recovery controls and local draft scope; real-device OS termination and provider behavior still require verification.
