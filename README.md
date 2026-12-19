# Pulsewatch — Website Monitoring

ระบบติดตามเว็บไซต์และ HTTP API ของลูกค้าหลายรายในหน้าเดียว สร้างด้วย Next.js App Router และ TypeScript

**Draft 2** รองรับ PostgreSQL สำหรับจัดเก็บข้อมูลและประสานการตรวจสอบระหว่างหลาย Node.js process พร้อมโหมด JSON เดิมสำหรับใช้งานบนเครื่อง เซิร์ฟเวอร์ตรวจสอบเว็บไซต์ตามรอบเวลาและบันทึกผลไว้แม้ปิดหน้า Dashboard

## เริ่มใช้งาน

ต้องการ Node.js 22 ขึ้นไป และ npm

```bash
npm ci
npm run dev
```

เปิด [http://127.0.0.1:3000](http://127.0.0.1:3000) จากนั้นกด Add monitor และกรอกชื่อเว็บไซต์, ชื่อลูกค้า (ถ้ามี) และ URL เช่น `https://example.com/health`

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

หากต้องเปลี่ยนพอร์ตหรือรหัสผ่านของ local database ก่อนเริ่มครั้งแรก ให้กำหนด environment variables `POSTGRES_PORT` หรือ `POSTGRES_PASSWORD` ใน shell และปรับ `DATABASE_URL` ให้ตรงกัน ฐานข้อมูลที่สร้างแล้วจะเก็บรหัสผ่านเดิมจนกว่าจะเปลี่ยนใน PostgreSQL

หากไม่ได้กำหนด `DATABASE_URL` ระบบจะใช้ JSON ตามเดิม หากกำหนดแล้วแต่เชื่อมต่อไม่ได้ ระบบจะแจ้งข้อผิดพลาดโดยไม่สลับไปเขียน JSON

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

เมื่อ import สำเร็จ ให้เริ่ม Next.js ด้วย `npm run dev` หรือ `npm run build` และ `npm start` แล้วตรวจดู Dashboard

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

Webhook มีคิวแบบ persistent ทั้งใน PostgreSQL และ JSON สำหรับส่งสูงสุด 3 attempts พร้อม retry เมื่อเกิด network error, HTTP 429 หรือ 5xx และ header `Idempotency-Key` ให้ receiver ใช้ deduplicate event ด้วย ID เดิม หาก process หยุดระหว่างส่ง webhook ระบบอาจส่ง event เดิมอีกครั้งเมื่อทำงานต่อ

ใช้ webhook receiver ของตนเอง หรือ adapter สำหรับช่องทางแจ้งเตือนที่ต้องการ เช่น LINE, Discord, Slack หรือ email API ซึ่งแต่ละบริการมีรูปแบบ payload และการยืนยันตัวตนต่างกัน

## สถาปัตยกรรม

```mermaid
flowchart LR
  UI["Dashboard"] --> API["Next.js Route Handlers"]
  API --> Store["MonitorStore"]
  Worker["Scheduler / Probe"] --> Store
  Worker --> Target["HTTP(S) websites / APIs"]
  Store --> PG["PostgreSQL"]
  Store --> JSON["data/state.json"]
  Worker --> Webhook["Notification webhook"]
```

- `src/app/` — Dashboard และ HTTP API
- `src/lib/types.ts` — สัญญาข้อมูลของ monitor, check, incident และ notification
- `src/lib/store.ts` — เลือก storage backend
- `src/lib/json-store.ts` — JSON persistence
- `src/lib/postgres-store.ts` — PostgreSQL persistence และ transaction สำหรับการตรวจและส่ง webhook
- `db/migrations/` — PostgreSQL schema migrations
- `scripts/import-json.ts` — นำเข้าข้อมูล Draft 1
- `src/lib/probe.ts` — HTTP(S) probe
- `src/instrumentation.ts` — เริ่ม background monitoring ใน Node.js runtime
- `scripts/worker.ts` — รัน scheduler เป็น process แยก

### API

| Method | Endpoint | หน้าที่ |
| --- | --- | --- |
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

โหมด JSON รองรับ process เดียว ให้เก็บโฟลเดอร์ข้อมูลไว้บน persistent disk สำหรับโหมด PostgreSQL ให้เก็บข้อมูลฐานข้อมูลบน persistent storage และสำรองข้อมูลตามรอบที่เหมาะสม

Dashboard และ API รับการเชื่อมต่อบน loopback โดยค่าเริ่มต้น ในดราฟนี้ยังไม่มีการยืนยันตัวตน หากเปิดให้ทีมใช้งานผ่านเครือข่าย ควรเพิ่ม authentication และ authorization ก่อน

Uptime 24 ชั่วโมงเป็นสัดส่วนของผลตรวจที่เกิดขึ้นจริง หากยังไม่มีผลตรวจจะแสดงว่ายังไม่มีข้อมูล ระบบบันทึกประวัติผลตรวจย้อนหลังสูงสุด 7 วัน (สูงสุด 60,480 ผลต่อ monitor) รวมถึง incident ที่ปิดและ notifications ย้อนหลัง 7 วัน ส่วน incident ที่ยังเปิดอยู่จะเก็บไว้จนกว่าจะปิด

## Draft 2 — PostgreSQL

- PostgreSQL schema สำหรับ `monitors`, `checks`, `incidents`, `notifications` และ `notification_outbox` พร้อม indexes สำหรับการค้นตาม monitor และเวลา
- PostgreSQL storage adapter พร้อม migration และตัวนำเข้าข้อมูล JSON
- ประสาน scheduler หลาย process ผ่าน transaction และ database leases
- รองรับ Worker แยกจาก web server

งานใน draft ถัดไป ได้แก่ ระบบบัญชี การแบ่งทีม/ลูกค้าและสิทธิ์เข้าถึง, รายงาน SLA, latency percentiles และช่องทางแจ้งเตือนที่ตั้งค่าได้รายลูกค้า

## ตรวจสอบโค้ด

```bash
npm run typecheck
npm run build
```
