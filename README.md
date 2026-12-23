# Pulsewatch — Website Monitoring

ระบบติดตามเว็บไซต์และ HTTP API ของลูกค้าหลายรายในหน้าเดียว สร้างด้วย Next.js App Router และ TypeScript

**Draft 4** รองรับช่องทางแจ้งเตือนแยกตามลูกค้า บัญชีผู้ใช้และสิทธิ์ตามลูกค้า รายงาน SLA แบบ sampled จากผลตรวจ และ PostgreSQL สำหรับจัดเก็บข้อมูลและประสานการตรวจสอบระหว่างหลาย Node.js process เซิร์ฟเวอร์ตรวจสอบเว็บไซต์ตามรอบเวลาและบันทึกผลไว้แม้ปิดหน้า Dashboard

## เริ่มใช้งาน

ต้องการ Node.js 22 ขึ้นไป และ npm

```bash
npm ci
```

ตั้งค่า PostgreSQL และสร้างบัญชี admin ตามขั้นตอนด้านล่าง เปิด [http://127.0.0.1:3000](http://127.0.0.1:3000) แล้วเข้าสู่ระบบเพื่อเพิ่มลูกค้าและ monitor โดยเลือกเจ้าของ monitor และกรอก URL เช่น `https://example.com/health`

สำหรับการเปิดใช้งานต่อเนื่อง

```bash
npm run build
npm start
```

หากพอร์ต 3000 ถูกใช้งานอยู่ ให้เพิ่ม `-- --port 3100` หลังคำสั่ง `npm run dev` หรือ `npm start`

## ความสามารถ

- เพิ่ม แก้ไข ลบ พัก และเปิดการตรวจสอบ URL อีกครั้ง หรือสั่ง Check now
- ตรวจด้วย HTTP GET ตามช่วงเวลาที่กำหนด ค่าเริ่มต้นทุก 60 วินาที พร้อมกำหนด timeout และจำนวนครั้งที่ล้มเหลวติดต่อกันก่อนแจ้งเตือน
- แสดงสถานะ Unknown, Up, Down และ Paused พร้อม HTTP status code, เวลาในการตอบสนอง, error และเวลาตรวจสอบล่าสุด
- คำนวณ uptime 24 ชั่วโมงจากสัดส่วนผลตรวจที่สำเร็จ และแสดงประวัติผลตรวจ
- บันทึก incident เมื่อเว็บไซต์เข้าสู่สถานะ Down และปิด incident เมื่อเว็บไซต์กลับมา Up
- แจ้งเตือนด้วย event ใน Dashboard และ Browser Notifications เมื่อผู้ใช้อนุญาตและเปิดหน้าเว็บไว้
- รองรับ Webhook สำหรับส่ง event Down และ Recovered จากเซิร์ฟเวอร์
- แสดงวันหมดอายุของ TLS certificate เมื่อได้รับข้อมูลจากการตรวจ HTTPS

การตรวจ HTTP ใช้สถานะ 2xx เป็นผลสำเร็จหลังติดตาม redirect สูงสุด 5 ครั้ง รวมถึงการวัด latency จนได้รับ response headers ถ้าต้องตรวจสอบการทำงานระดับธุรกิจ เช่น ระบบชำระเงินหรือ login ควรเลือก health endpoint ที่เหมาะสม

## ใช้งาน PostgreSQL

เลือกวิธีเริ่มฐานข้อมูลในเครื่องอย่างใดอย่างหนึ่ง ฐานข้อมูลทั้งสองแบบใช้ค่าการเชื่อมต่อสำหรับ development ชุดเดียวกัน

**PostgreSQL ผ่าน Node.js** สำหรับเครื่องที่รองรับ native binary ของ Embedded Postgres และไม่ต้องติดตั้ง Docker

```bash
npm ci
npm run db:local
```

เปิด terminal นี้ไว้เพื่อให้ PostgreSQL ทำงานต่อเนื่อง ไฟล์ฐานข้อมูลอยู่ที่ `data/postgres` เมื่อหยุดด้วย Ctrl+C แล้วเริ่มอีกครั้ง ข้อมูลเดิมจะยังอยู่

**PostgreSQL ผ่าน Docker Compose**

```bash
docker compose up -d postgres
docker compose ps
```

รอให้ service มีสถานะ healthy ฐานข้อมูลใช้ persistent volume `pulsewatch-postgres` และรับการเชื่อมต่อจาก localhost

จากนั้นในอีก terminal ให้สร้างไฟล์ตั้งค่า (หากมี `.env.local` อยู่แล้ว ให้แก้ไขไฟล์เดิม) และเปิดบรรทัด `DATABASE_URL` ตามตัวอย่าง

```bash
cp .env.example .env.local
```

```dotenv
DATABASE_URL=postgresql://pulsewatch:pulsewatch-local@127.0.0.1:5432/pulsewatch
```

```bash
npm run db:migrate
npm run dev
```

คำสั่ง `db:migrate` สามารถเรียกซ้ำได้ โดยฐานข้อมูลบันทึก migration ที่ทำสำเร็จไว้แล้ว ระบบจะตรวจ migration เมื่อเริ่มต้นใช้งาน PostgreSQL ด้วย หากใช้ PostgreSQL ที่มีอยู่แล้ว ให้กำหนด `DATABASE_URL` ของฐานข้อมูลนั้นและใช้บัญชีที่มีสิทธิ์สร้าง schema และใช้งานตาราง ค่ารหัสผ่านตัวอย่างมีไว้สำหรับ development เท่านั้น

เมื่ออัปเกรดฐานข้อมูลเดิมเป็น migration `004_daily_uptime.sql` ให้หยุดรับงานตรวจใหม่ รอให้งานตรวจที่กำลังทำอยู่บันทึกผลเสร็จ และหยุด web และ Worker รุ่นเดิมทุก process ให้เรียบร้อยก่อนรัน `npm run db:migrate` เมื่อ migration สำเร็จแล้วจึงเริ่ม web และ Worker รุ่นใหม่ เพื่อให้ยอดสรุปรายวันรวมผลตรวจเดิมครบถ้วน

หากต้องเปลี่ยนพอร์ตหรือรหัสผ่านของ local database ก่อนเริ่มครั้งแรก ให้กำหนด environment variables `POSTGRES_PORT` หรือ `POSTGRES_PASSWORD` ใน shell และปรับ `DATABASE_URL` ให้ตรงกัน ฐานข้อมูลที่สร้างแล้วจะเก็บรหัสผ่านเดิมจนกว่าจะเปลี่ยนใน PostgreSQL

Draft 4 ต้องกำหนด `DATABASE_URL` เพื่อใช้บัญชีและ Dashboard ที่มีการควบคุมสิทธิ์ หากไม่ได้กำหนดหรือเชื่อมต่อไม่ได้ API ที่ต้องเข้าสู่ระบบจะใช้งานไม่ได้ ให้เก็บ snapshot JSON เดิมไว้และนำเข้าฐานข้อมูลตามขั้นตอนด้านล่าง

### ตั้งค่าบัญชีแรกและสิทธิ์การเข้าถึง

ไม่มีบัญชีหรือรหัสผ่านเริ่มต้น หลังจากเริ่ม PostgreSQL ให้เปิดการตั้งค่าบัญชีแรกบนเครื่องที่เชื่อถือได้ โดยเพิ่ม `PULSEWATCH_ALLOW_LOCAL_SETUP=true` ใน `.env.local` แล้วเริ่ม Next.js เปิด Dashboard ผ่าน localhost และเลือกอีเมลกับรหัสผ่านของ Admin (12–128 ตัวอักษร) เมื่อตั้งค่าเสร็จแล้วให้ลบตัวแปรดังกล่าวและ restart เว็บ การตั้งค่าบัญชีแรกจะทำได้เฉพาะเมื่อยังไม่มีบัญชีในฐานข้อมูล

| Role | สิทธิ์ |
| --- | --- |
| Admin | ดูและจัดการทุกลูกค้า Monitor และบัญชีผู้ใช้ |
| Operator | ดูและจัดการ Monitor ของลูกค้าที่ได้รับมอบหมาย รวมถึง Check now |
| Viewer | อ่าน Dashboard ประวัติ และรายงานของลูกค้าที่ได้รับมอบหมาย |

Admin สามารถสร้างบัญชี ปรับสิทธิ์ หรือปิดบัญชี Operator และ Viewer ที่ยังไม่ได้รับมอบหมายลูกค้าจะมีขอบเขตการเข้าถึงว่างเปล่า ระบบจะรักษา Admin ที่เปิดใช้งานอย่างน้อยหนึ่งบัญชี การเปลี่ยนบัญชีหรือสิทธิ์ลูกค้าจะยกเลิก session ของบัญชีนั้น ให้เข้าสู่ระบบใหม่ รหัสผ่านจัดเก็บเป็น salted scrypt hash และ session ที่มีอายุ 12 ชั่วโมงใช้ cookie HttpOnly, SameSite=Lax พร้อมจำกัดการลองเข้าสู่ระบบผิดซ้ำ

Monitor ต้องมีลูกค้าเจ้าของหนึ่งรายและไม่สามารถเปลี่ยนเจ้าของหลังสร้างได้ ชื่อ Client เปลี่ยนได้โดย ID คงเดิม ลูกค้าที่มี Monitor, ประวัติ incident/notification หรือผู้ใช้ที่ได้รับมอบหมายจะลบไม่ได้

หากเปิดเว็บผ่าน reverse proxy ให้ใช้ HTTPS และกำหนด `PULSEWATCH_SECURE_COOKIES=true` ปิด local setup หลังสร้าง Admin และจำกัดการเข้าถึงฐานข้อมูล

### แยก process สำหรับ Worker

โดยปกติ Next.js จะตรวจสอบเว็บไซต์และส่ง webhook โดยอัตโนมัติ หากต้องการให้ระบบตรวจสอบต่อได้แม้หยุด web server ให้แยก Worker เป็นอีก process โดยใช้ PostgreSQL และการตั้งค่าเดียวกัน

```bash
npm run worker
```

เปิด Worker นี้ไว้ แล้วเริ่ม web server ในอีก terminal พร้อมปิด scheduler ของฝั่งเว็บ

```bash
MONITOR_SCHEDULER_ENABLED=false npm run dev
```

สำหรับ production ใช้ `MONITOR_SCHEDULER_ENABLED=false npm start` หลังจาก build แล้ว ฝั่งเว็บยังแสดง Dashboard และสั่ง Check now ได้ตามเดิม ส่วน Worker จะตรวจตามรอบเวลาและส่ง webhook ต่อเนื่องเมื่อเว็บหยุด โดยไม่ต้องเปิด Dashboard

### ย้ายข้อมูลจาก Draft 1

1. หยุด Next.js และ process ทั้งหมดที่ใช้ไฟล์ JSON เดิม เพื่อให้ snapshot คงที่
2. สำรองไฟล์ `data/state.json` (หรือไฟล์จาก `MONITOR_DATA_DIR` ที่ตั้งค่าไว้)
3. เริ่ม PostgreSQL และกำหนด `DATABASE_URL` ตามขั้นตอนด้านบน โดยใช้ฐานข้อมูลใหม่ที่ยังไม่มีข้อมูล monitor
4. รัน migration และ import

```bash
npm run db:migrate
npm run db:import
```

สามารถระบุไฟล์สำรองโดยตรงได้ด้วย `npm run db:import -- /path/to/state.json`

ตัวนำเข้าจะตรวจสอบข้อมูลก่อนบันทึกใน transaction เดียว รักษา ID, เวลา, สถานะ monitor, ประวัติ check, incident, notification, revision ที่มีอยู่ และคิว webhook ที่ยังรอส่งพร้อมจำนวนครั้งที่เคยพยายามส่ง ถ้าข้อมูลรุ่นเดิมไม่มี revision ระบบจะสร้างให้ใหม่ การ import ไฟล์เดิมทุกไบต์ซ้ำจะไม่มีผลต่อข้อมูลในฐานข้อมูล แม้ monitor ถูกลบหรือ webhook ถูกส่งไปแล้ว หากเป็นไฟล์ที่ต่างจากเดิมหรือฐานข้อมูลมีข้อมูลอยู่ ระบบจะปฏิเสธการ import เพื่อป้องกันการเขียนทับข้อมูล ไฟล์ต้นทางจะยังคงอยู่โดยไม่ถูกแก้ไข

เมื่อ import สำเร็จ ให้เริ่ม Next.js ด้วย `npm run dev` หรือ `npm run build` และ `npm start` แล้วตั้งค่าบัญชีแรกเพื่อตรวจดู Dashboard ชื่อลูกค้าเดิมจะถูกนำมาใช้เป็น Client และ Monitor ที่ไม่มีชื่อจะอยู่ในกลุ่ม Unassigned ส่วน incidents/notifications ของ Monitor ที่ถูกลบไปแล้วและไม่ทราบเจ้าของจะเห็นได้เฉพาะ Admin

## การตั้งค่า

คัดลอกไฟล์ตัวอย่างแล้วปรับค่าได้ตามต้องการ

```bash
cp .env.example .env.local
```

| Environment variable | ความหมาย |
| --- | --- |
| `DATABASE_URL` | Connection string ของ PostgreSQL หากไม่ได้กำหนดจะใช้ JSON |
| `MONITOR_DATA_DIR` | โฟลเดอร์สำหรับไฟล์ `state.json` และนำเข้าข้อมูล ค่าเริ่มต้น `data` |
| `MONITOR_WEBHOOK_URL` | URL ของระบบรับ webhook ที่ผู้ใช้ตั้งค่าไว้ (ไม่บังคับ) |
| `PULSEWATCH_ALLOW_LOCAL_SETUP` | ตั้งเป็น `true` ชั่วคราวสำหรับสร้าง Admin คนแรกบน localhost |
| `MONITOR_CHANNEL_KEY` | Key เข้ารหัส configuration ช่องทางแจ้งเตือน 32 bytes แบบ base64 |
| `MONITOR_ALLOW_PRIVATE_WEBHOOKS` | ตั้งเป็น `true` เพื่ออนุญาต generic webhook ภายในที่เชื่อถือได้ |
| `PULSEWATCH_SECURE_COOKIES` | ตั้งเป็น `true` หากใช้ HTTPS ผ่าน reverse proxy |
| `MONITOR_SCHEDULER_ENABLED` | ตั้งเป็น `false` ใน web process เพื่อใช้ Worker แยก ค่าเริ่มต้นคือเปิด scheduler ใน web process |
| `MONITOR_ALLOW_PRIVATE` | ตั้งเป็น `true` เพื่ออนุญาตการตรวจ URL ใน private network หรือ localhost |

ระบบ webhook ส่ง HTTP POST พร้อม JSON event เช่น

```json
{
  "id": "event-id",
  "monitorId": "monitor-id",
  "monitorName": "Client website",
  "type": "down",
  "createdAt": "2026-12-19T00:00:00.000Z",
  "message": "Client website is down."
}
```

Global webhook มีคิวแบบ persistent ใน PostgreSQL สำหรับส่งสูงสุด 3 attempts พร้อม retry เมื่อเกิด network error, HTTP 429 หรือ 5xx และ header `Idempotency-Key` ให้ receiver ใช้ deduplicate event ด้วย ID เดิม หาก process หยุดระหว่างส่ง webhook ระบบอาจส่ง event เดิมอีกครั้งเมื่อทำงานต่อ

Global webhook เหมาะกับระบบรับ event กลางหรือ adapter สำหรับบริการแจ้งเตือนที่มีอยู่ ช่องทางรายลูกค้าตั้งค่าได้ตามหัวข้อถัดไป

## ช่องทางแจ้งเตือนรายลูกค้า (Draft 4)

Admin สามารถสร้างช่องทางแจ้งเตือนแยกตาม Client เลือกเหตุการณ์ Down/Recovered และเปิดหรือปิดช่องทางได้ Operator และ Viewer ดูช่องทางและประวัติการส่งของ Client ที่ได้รับมอบหมายได้

สร้าง key เข้ารหัสครั้งเดียวแล้วบันทึกค่าที่ได้เป็น `MONITOR_CHANNEL_KEY` ในไฟล์ `.env.local` หรือ secret manager โดยให้ web และ worker ใช้ค่าเดียวกัน

```bash
openssl rand -base64 32
```

ระบบเก็บ URL ของ webhook และ access token แบบเข้ารหัส AES-256-GCM ใน PostgreSQL และไม่ส่งค่าเดิมกลับมาใน API ควรสำรอง key แยกจากฐานข้อมูลพร้อมจำกัดสิทธิ์การเข้าถึง หาก key หายหรือเปลี่ยน จะไม่สามารถถอดรหัส configuration เดิมได้ หากไม่มี key คิวแจ้งเตือนรายลูกค้าจะพักรอจนกว่าจะกำหนด key ที่ถูกต้อง

- **Webhook** ส่ง JSON ของ AlertMessage ผ่าน HTTPS POST และ Idempotency-Key ซึ่ง receiver สามารถใช้ deduplicate ได้
- **Slack** สร้าง Incoming Webhook ของ Slack App และใส่ URL สำหรับ channel ที่ต้องการ [Slack Incoming Webhooks](https://api.slack.com/messaging/webhooks)
- **Discord** สร้าง Webhook ของ Discord channel และใส่ URL จาก Discord ระบบปิดการ mention อัตโนมัติ [Discord Webhook Resource](https://docs.discord.com/developers/resources/webhook)
- **LINE Messaging API** ใช้ Channel access token และ recipient ID ของ user, group หรือ room ที่ Bot สามารถส่งข้อความถึงได้ [LINE Push Message](https://developers.line.biz/en/reference/messaging-api/#send-push-message), [LINE API retries](https://developers.line.biz/en/docs/messaging-api/retrying-api-request/)

สำหรับ generic webhook ภายในที่ได้รับอนุญาตเท่านั้น สามารถตั้ง MONITOR_ALLOW_PRIVATE_WEBHOOKS=true ซึ่งจะอนุญาต HTTP และ private/reserved addresses แยกจาก MONITOR_ALLOW_PRIVATE ของระบบตรวจสอบ URL ผู้ให้บริการ Slack, Discord และ LINE ยังคงใช้ HTTPS บน public addresses เท่านั้น การส่งทั้งหมดตรวจ DNS ก่อนเชื่อมต่อ ไม่มี redirect

ปุ่ม Test จะเข้าคิวส่งข้อความทดสอบจริงไปยังปลายทางของช่องทางที่บันทึกไว้ สถานะ Accepted หมายถึง HTTP API ของปลายทางตอบรับคำขอ ซึ่งไม่ยืนยันว่าข้อความไปถึงผู้รับปลายทาง ระบบพยายามส่งซ้ำเมื่อเกิด network error, HTTP 408, 429 หรือ 5xx โดยใช้คิวและ lease ใน PostgreSQL การส่งเป็นแบบ at-least-once จึงอาจซ้ำได้เมื่อ process หยุดกะทันหัน โดย LINE มี retry key และ generic webhook มี Idempotency-Key เดิมสำหรับแต่ละ delivery การปิด แก้ไข หรือลบ channel จะยกเลิกงานที่ยังไม่ส่งสำหรับ configuration เดิม แต่ไม่สามารถเรียกคืนคำขอที่ส่งออกไปแล้วได้

`MONITOR_WEBHOOK_URL` เดิมรองรับการส่งรวมทุกลูกค้า หากกำหนดทั้ง global webhook และช่องทางรายลูกค้า ระบบจะส่งแยกกันตามการตั้งค่า ประวัติการส่งรายลูกค้าเก็บย้อนหลัง 7 วัน

## สถาปัตยกรรม

```mermaid
flowchart LR
  UI["Dashboard"] --> API["Next.js Route Handlers"]
  API --> Store["MonitorStore"]
  Worker["Scheduler / Probe"] --> Store
  Worker --> Target["HTTP(S) websites / APIs"]
  Store --> PG["PostgreSQL"]
  JSON["Legacy JSON snapshot"] --> Import["JSON import"] --> PG
  Worker --> Webhook["Global webhook / Client channels"]
```

- `src/app/` — Dashboard และ HTTP API
- `src/lib/types.ts` — สัญญาข้อมูลของ monitor, check, incident และ notification
- `src/lib/store.ts` — เลือก storage backend
- `src/lib/json-store.ts` — JSON storage adapter ของดราฟเดิม
- `src/lib/postgres-store.ts` — PostgreSQL persistence และ transaction สำหรับการตรวจและส่ง webhook
- `db/migrations/` — PostgreSQL schema migrations
- `scripts/import-json.ts` — นำเข้าข้อมูล Draft 1
- `src/lib/auth.ts` — การเข้าสู่ระบบ, session และการตรวจสิทธิ์
- `src/lib/admin.ts` — จัดการบัญชีและลูกค้า
- `src/lib/reports.ts` — รายงาน SLA ตามสิทธิ์
- `src/lib/notification-store.ts` — จัดการช่องทางและคิวส่งรายลูกค้า
- `src/lib/notification-security.ts` — การเข้ารหัส credentials และตรวจสอบปลายทาง
- `src/lib/notification-transport.ts` — รูปแบบข้อความและการส่งต่อแต่ละ provider
- `src/lib/probe.ts` — HTTP(S) probe
- `src/instrumentation.ts` — เริ่ม background monitoring ใน Node.js runtime
- `scripts/worker.ts` — รัน scheduler เป็น process แยก

### API

| Method | Endpoint | หน้าที่ |
| --- | --- | --- |
| GET | `/api/auth/me` | สถานะ session และลูกค้าที่มีสิทธิ์ |
| POST | `/api/auth/setup` | ตั้งค่าบัญชี Admin ครั้งแรกบน localhost |
| POST | `/api/auth/login` | เข้าสู่ระบบ |
| POST | `/api/auth/logout` | ออกจากระบบและยกเลิก session |
| GET | `/api/clients` | ดูลูกค้าที่มีสิทธิ์ |
| POST | `/api/clients` | เพิ่ม Client (Admin) |
| PATCH/DELETE | `/api/clients/[id]` | แก้ไขหรือลบ Client (Admin) |
| GET/POST | `/api/users` | ดูหรือเพิ่มบัญชี (Admin) |
| PATCH | `/api/users/[id]` | แก้ไขสิทธิ์หรือปิดบัญชี (Admin) |
| GET | `/api/reports?from=<ISO>&to=<ISO>&clientId=<id>` | รายงาน SLA ตามสิทธิ์และช่วงเวลา |
| GET/POST | `/api/channels` | ดูช่องทางตามสิทธิ์หรือเพิ่มช่องทาง (Admin) |
| PATCH/DELETE | `/api/channels/[id]` | แก้ไขหรือลบช่องทาง (Admin) |
| POST | `/api/channels/[id]/test` | เข้าคิวส่งข้อความทดสอบ (Admin) |
| GET | `/api/channel-deliveries` | ดูประวัติการส่งตามสิทธิ์ |
| GET | `/api/dashboard` | สรุป monitor, ผลตรวจ 24 ชั่วโมง, incidents และ notifications |
| GET | `/api/monitors` | ดูรายการ monitor |
| POST | `/api/monitors` | เพิ่ม monitor |
| GET | `/api/monitors/[id]` | ดูรายละเอียด monitor |
| PATCH | `/api/monitors/[id]` | แก้ไขการตั้งค่า |
| DELETE | `/api/monitors/[id]` | ลบ monitor |
| POST | `/api/monitors/[id]/check` | สั่งตรวจสอบทันที |
| GET | `/api/monitors/[id]/history?hours=24` | อ่านประวัติการตรวจ |

## ขอบเขตการใช้งาน

ระบบออกแบบสำหรับ Next.js แบบ long-running Node.js process โดย scheduler ทำงานเบื้องหลังและประสานงานผ่าน storage ในโหมด PostgreSQL สามารถเปิดหลาย instance ที่เชื่อมต่อฐานข้อมูลเดียวกันได้ โดยใช้ transaction, lease ที่มีวันหมดอายุ และ revision เพื่อป้องกันการบันทึกผลซ้ำ การบันทึกผลตรวจจากการตั้งค่าเก่า และการเปิด incident ซ้ำ หาก process หยุดกะทันหัน instance อื่นจะรับงานต่อได้เมื่อ lease หมดอายุ การตรวจและการส่ง webhook จะหยุดลงเมื่อไม่มี process ทำงานอยู่

Draft 4 ใช้ PostgreSQL สำหรับ Dashboard, API และ Worker ให้เก็บฐานข้อมูลบน persistent storage และสำรองข้อมูลตามรอบที่เหมาะสม ไฟล์ JSON ของ Draft 1 สามารถนำเข้าผ่านคำสั่ง db:import

Dashboard และ API รับการเชื่อมต่อบน loopback โดยค่าเริ่มต้น และต้องมีบัญชีกับสิทธิ์ที่เหมาะสม หากเปิดให้ทีมใช้งานผ่านเครือข่าย ให้กำหนด HTTPS และเปิด Secure cookie

Uptime 24 ชั่วโมงเป็นสัดส่วนของผลตรวจที่เกิดขึ้นจริง หากยังไม่มีผลตรวจจะแสดงว่ายังไม่มีข้อมูล ระบบบันทึกประวัติผลตรวจย้อนหลังสูงสุด 7 วัน (สูงสุด 60,480 ผลต่อ monitor) รวมถึง incident ที่ปิดและ notifications ย้อนหลัง 7 วัน ส่วน incident ที่ยังเปิดอยู่จะเก็บไว้จนกว่าจะปิด

## รายงาน SLA

รายงานต่อ Client เลือกช่วงเวลาได้ย้อนหลังสูงสุด 7 วัน ค่าเริ่มต้น 24 ชั่วโมง ช่วงเวลาเป็นแบบรวมเวลาเริ่มต้นแต่ไม่รวมเวลาสิ้นสุด รายงานแสดงจำนวน check, จำนวนสำเร็จ, uptime (%), latency เฉลี่ยและ p95 ของ check ที่สำเร็จและมีค่า latency, จำนวน incident ที่ทับซ้อนช่วงเวลานั้น และสถานะเทียบ SLA target โดยใช้ค่าที่ยังไม่ปัดเศษ

Uptime เป็นจำนวน check ที่สำเร็จหารด้วยจำนวน check ทั้งหมด คิดเป็นเปอร์เซ็นต์ เมื่อไม่มีตัวอย่าง ค่า uptime และการเทียบ target ว่างไว้ ภาพรวมทุก Client ถ่วงน้ำหนักด้วยจำนวน check จริง รวมผลจาก Check now เป็น sampled uptime ที่คำนวณจากผลตรวจ ณ เวลาที่เกิดขึ้น ประวัติ check จะถูกลบเมื่อ Monitor ถูกลบหรือเปลี่ยน URL ส่วน incident ที่ยังมี snapshot จะถูกนับตามช่วงเวลาที่ทับซ้อน Admin สามารถดูจำนวน incident เก่าที่ไม่ทราบเจ้าของได้เมื่อเลือกทุก Client

## Draft 2 — PostgreSQL

- PostgreSQL schema สำหรับ `monitors`, `checks`, `incidents`, `notifications` และ `notification_outbox` พร้อม indexes สำหรับการค้นตาม monitor และเวลา
- PostgreSQL storage adapter พร้อม migration และตัวนำเข้าข้อมูล JSON
- ประสาน scheduler หลาย process ผ่าน transaction และ database leases
- รองรับ Worker แยกจาก web server

## Draft 3 — Accounts & SLA

- บัญชีผู้ใช้และการควบคุมสิทธิ์ตาม Client (Admin, Operator, Viewer)
- รายงาน sampled uptime, SLA target, latency เฉลี่ยและ p95

## Draft 4 — Notification Channels

- Webhook, Slack, Discord และ LINE Messaging API แยกตามลูกค้า
- เข้ารหัส credential, persistent delivery queue, retries และ delivery history

## ตรวจสอบโค้ด

```bash
npm run typecheck
npm run build
```

## ดู uptime ย้อนหลังและ error budget

ผลตรวจรายครั้งเก็บไว้ 7 วัน แต่ยอดสรุปรายวันของแต่ละ monitor เก็บไว้ 400 วัน จึงดู SLO ระยะยาวได้

```bash
npm run slo -- 90
```

คำสั่งนี้พิมพ์ตาราง Markdown ของ uptime, error budget ที่ใช้ไป และจำนวน incident วันนับตาม UTC และถ้าเปลี่ยน URL ของ monitor ยอดสรุปจะเริ่มนับใหม่

## ทดสอบ

```bash
npm test
```

ชุดทดสอบเปิด PostgreSQL ของตัวเองในโฟลเดอร์ชั่วคราวที่พอร์ต 54391 ไม่แตะข้อมูลใน `data/postgres` เปลี่ยนพอร์ตได้ด้วย `TEST_POSTGRES_PORT`
