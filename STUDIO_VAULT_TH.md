# เชื่อม Image Vault กับ AI-CODE-CHAT

เปิดคลังผ่านเซสชันแอดมินของ AI-CODE-CHAT ได้โดยไม่ต้องเปิด RunPod เบราว์เซอร์เรียก API ต้นทางเดียวกับแอป เซิร์ฟเวอร์ตรวจสิทธิ์และเลือกเจ้าของให้ทุกครั้ง ใช้บัคเก็ต R2 ส่วนตัวและ Durable Objects เดิม ห้ามเปิด Public Access

## การตั้งค่าและลำดับเผยแพร่

1. ตรวจว่าบัญชี Cloudflare ของทั้งสอง Worker ตรงกัน ตรวจชื่อบริการ `image-save` และ binding `IMAGE_BUCKET`, `VAULT_QUOTA`, `VAULT_AUTH` และ `ASSETS` ใน `wrangler.toml` คงค่าเดิมของระบบที่ใช้งานอยู่
2. เก็บ `VAULT_SERVICE_TOKEN`, `VAULT_VIEW_PASSWORD` และ `VAULT_SESSION_SECRET` เป็น Worker Secrets แยกกันและคงค่าเดิม ห้ามส่งค่าจริงไปให้หน้าเว็บหรือใส่ใน Git
3. ใช้ `VAULT_DEFAULT_LOGIN` ตามเจ้าของเดิม ค่าเริ่มต้น `shared` ตรงกับแอดมิน AI-CODE-CHAT การเปลี่ยนค่านี้ทำให้มองเห็นคลังคนละชุด หากรองรับแค่เจ้าของเดียวสามารถตั้ง `VAULT_SERVICE_OWNER_ONLY=true` เพื่อจำกัด API แบบ Bearer ด้วย ส่วน Service Binding ตรวจเจ้าของเสมอ คง `VAULT_STORAGE_LIMIT_BYTES` เดิม
4. ใช้ Node.js 22 ขึ้นไป รัน `npm install`, `npm test` และ `npx wrangler deploy --dry-run` ตรวจชุดไฟล์ก่อนเผยแพร่ด้วย `npm run deploy` ขั้นสร้างเว็บจะอัปเดตเลขรุ่นไฟล์สาธารณะและชุด UI สำหรับ Android อัตโนมัติ
5. เผยแพร่ Worker นี้ก่อนเพื่อให้มี entrypoint `StudioVault` แล้วจึงเผยแพร่ AI-CODE-CHAT ที่ผูก `IMAGE_VAULT` กับบริการนี้ สำหรับเซิร์ฟเวอร์ Node.js ให้ตั้ง `IMAGE_VAULT_URL` เป็น HTTPS origin ของ Vault และ `IMAGE_VAULT_TOKEN` ให้ตรงกับ `VAULT_SERVICE_TOKEN` ฝั่งเซิร์ฟเวอร์
6. ตรวจด้วยชุดข้อมูลทดลองแยกจากข้อมูลส่วนตัว ทดสอบเปิดรายการ เลื่อนวิดีโอ บันทึกเข้าอัลบั้ม และยืนยันว่าบัญชีสาธารณะเข้าถึงไม่ได้ หากต้องย้อนรุ่น ให้ย้อน AI-CODE-CHAT ก่อน แล้วค่อยย้อน Worker คงข้อมูล R2 และ Durable Objects ไว้

## สัญญา API และข้อจำกัด

- `src/worker.js` เพิ่ม entrypoint เฉพาะ Service Binding ที่ระบุไว้ในบัญชีเดียวกัน คง HTTP handler และ Durable Objects เดิมไว้ คำขอผ่าน HTTP ไปยัง `/internal/v1/` ยังต้องมี Bearer เสมอ Studio ไม่มีเมธอดลบผ่าน binding
- `src/index.js` เปิดให้ขอ `images?media=all` ทีละหน้าในขอบเขตของเจ้าของ ดึง `images/{id}/info` พร้อม ETag เพื่อเช็กไฟล์ที่เคยเลือก และขอ `images/{id}/file` พร้อม Range ได้ สร้างและอ่าน `albums` ดู `albums/{id}/images` และเพิ่มสมาชิกด้วย PUT โดยใช้รหัสของเจ้าของเดียวกัน
- `src/thumbnail.js` อ่านปก WebP ที่บันทึกไว้ก่อน ถ้าไม่มีปกวิดีโอจะแสดงไอคอน รูปภาพใช้ IMAGES เมื่อผูกไว้แล้ว หรือใช้ WebAssembly จาก `@cf-wasm/photon` ที่ระบุใน `package.json` สำหรับภาพไม่เกิน 6 MiB และ 4 ล้านพิกเซลที่อ่านขนาดได้ ไฟล์ที่เกินขอบเขตหรือสร้างรูปย่อไม่ได้ยังเปิดต้นฉบับตามสิทธิ์ได้ ไม่มีการเขียนทับต้นฉบับหรือเปิดบริการเพิ่ม
- Studio ใช้ PUT เดิมถึง 50 MiB สำหรับวิดีโอที่ใหญ่กว่าใช้ `images/{id}/multipart` ผ่านระบบโควตาเดิม ส่งทีละ 16 MiB ถึง 300 MiB ตามพื้นที่คงเหลือ ใช้ status ก่อนเริ่มหรือหลังการเชื่อมต่อขาด แล้วส่ง part จากลำดับที่ได้รับและเรียก finish การจองมีอายุ 6 ชั่วโมง การยกเลิกหยุดส่งฝั่งไคลเอนต์ งานค้างจะถูกเก็บกวาดตามกำหนดเดิม
- จำนวนไบต์ที่แสดงเป็นโควตาของแอป การอ่าน R2 และ CPU ของ Worker ยังขึ้นกับโควตาของบัญชีจริง

## ทดสอบ

`test/worker.test.js` ครอบคลุมขอบเขตเจ้าของ การปฏิเสธผู้ไม่มีสิทธิ์ อัลบั้ม ปก WebP การอ่านบางช่วง และการคงไบต์ต้นฉบับ ใช้ข้อมูลทดสอบและ R2 จำลอง สามารถรันชุด UI ด้วย Playwright ตามขั้นตอนใน `.github/workflows/android-build.yml` การทดสอบข้ามระบบและวิธีทดสอบวิดีโอขนาดใหญ่อยู่ในคู่มือของ AI-CODE-CHAT
