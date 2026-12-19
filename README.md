# Pulsewatch — Website Monitoring

ระบบติดตามเว็บไซต์และ HTTP API ของลูกค้าหลายรายในหน้าเดียว สร้างด้วย Next.js App Router และ TypeScript

**Draft 1** ใช้ไฟล์ JSON เป็นที่เก็บข้อมูลบนเครื่อง เซิร์ฟเวอร์ตรวจสอบเว็บไซต์ตามรอบเวลาและบันทึกผลไว้แม้ปิดหน้า Dashboard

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

## ความสามารถใน Draft 1

- เพิ่ม แก้ไข ลบ พัก และเปิดการตรวจสอบ URL อีกครั้ง หรือสั่ง Check now
- ตรวจด้วย HTTP GET ตามช่วงเวลาที่กำหนด ค่าเริ่มต้นทุก 60 วินาที พร้อมกำหนด timeout และจำนวนครั้งที่ล้มเหลวติดต่อกันก่อนแจ้งเตือน
- แสดงสถานะ Unknown, Up, Down และ Paused พร้อม HTTP status code, เวลาในการตอบสนอง, error และเวลาตรวจสอบล่าสุด
- คำนวณ uptime 24 ชั่วโมงจากสัดส่วนผลตรวจที่สำเร็จ และแสดงประวัติผลตรวจ
- บันทึก incident เมื่อเว็บไซต์เข้าสู่สถานะ Down และปิด incident เมื่อเว็บไซต์กลับมา Up
- แจ้งเตือนด้วย event ใน Dashboard และ Browser Notifications เมื่อผู้ใช้อนุญาตและเปิดหน้าเว็บไว้
- รองรับ Webhook สำหรับส่ง event Down และ Recovered จากเซิร์ฟเวอร์
- แสดงวันหมดอายุของ TLS certificate เมื่อได้รับข้อมูลจากการตรวจ HTTPS

การตรวจ HTTP ใช้สถานะ 2xx เป็นผลสำเร็จหลังติดตาม redirect สูงสุด 5 ครั้ง รวมถึงการวัด latency จนได้รับ response headers ถ้าต้องตรวจสอบการทำงานระดับธุรกิจ เช่น ระบบชำระเงินหรือ login ควรเลือก health endpoint ที่เหมาะสม

## การตั้งค่า

คัดลอกไฟล์ตัวอย่างแล้วปรับค่าได้ตามต้องการ

```bash
cp .env.example .env.local
```

| Environment variable | ความหมาย |
| --- | --- |
| `MONITOR_DATA_DIR` | โฟลเดอร์สำหรับไฟล์ `state.json` ค่าเริ่มต้น `data` |
| `MONITOR_WEBHOOK_URL` | URL ของระบบรับ webhook ที่ผู้ใช้ตั้งค่าไว้ (ไม่บังคับ) |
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

Webhook มีคิวจัดเก็บในไฟล์สำหรับ retry สูงสุด 3 ครั้ง พร้อม header `Idempotency-Key` ให้ receiver ใช้ deduplicate event ด้วย ID เดิม

ใช้ webhook receiver ของตนเอง หรือ adapter สำหรับช่องทางแจ้งเตือนที่ต้องการ เช่น LINE, Discord, Slack หรือ email API ซึ่งแต่ละบริการมีรูปแบบ payload และการยืนยันตัวตนต่างกัน

## สถาปัตยกรรม

```mermaid
flowchart LR
  UI["Dashboard"] --> API["Next.js Route Handlers"]
  API --> Store["MonitorStore"]
  Worker["Scheduler / Probe"] --> Store
  Worker --> Target["HTTP(S) websites / APIs"]
  Store --> JSON["data/state.json"]
  Worker --> Webhook["Notification webhook"]
```

- `src/app/` — Dashboard และ HTTP API
- `src/lib/types.ts` — สัญญาข้อมูลของ monitor, check, incident และ notification
- `src/lib/store.ts` — Storage abstraction และ JSON persistence
- `src/lib/probe.ts` — HTTP(S) probe
- `src/instrumentation.ts` — เริ่ม background monitoring ใน Node.js runtime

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

Draft 1 ออกแบบสำหรับ Next.js แบบ long-running Node.js process 1 instance บนเครื่องของผู้ใช้งาน ให้เก็บโฟลเดอร์ข้อมูลไว้บน persistent disk และเปิด process ไว้ตลอดเวลาที่ต้องการตรวจสอบ เมื่อปิด process การตรวจและส่ง webhook จะหยุดลง

Dashboard และ API รับการเชื่อมต่อบน loopback โดยค่าเริ่มต้น ในดราฟนี้ยังไม่มีการยืนยันตัวตน หากเปิดให้ทีมใช้งานผ่านเครือข่าย ควรเพิ่ม authentication และ authorization ก่อน

Uptime 24 ชั่วโมงเป็นสัดส่วนของผลตรวจที่เกิดขึ้นจริง หากยังไม่มีผลตรวจจะแสดงว่ายังไม่มีข้อมูล ระบบบันทึกประวัติผลตรวจย้อนหลังสูงสุด 7 วัน (สูงสุด 60,480 ผลต่อ monitor) รวมถึง incident ที่ปิดและ notifications ย้อนหลัง 7 วัน ส่วน incident ที่ยังเปิดอยู่จะเก็บไว้จนกว่าจะปิด

## Draft 2 — PostgreSQL

1. เพิ่ม PostgreSQL schema สำหรับ `monitors`, `checks`, `incidents` และ `notification_outbox` พร้อม indexes สำหรับการค้นตาม monitor และเวลา
2. ใช้ PostgreSQL แทน JSON store ผ่าน storage abstraction และสร้างตัวนำเข้าข้อมูลโดยรักษา ID และเวลาเดิม
3. แยก scheduler เป็น worker พร้อม transaction และ locking เพื่อให้รองรับหลาย instance โดยไม่ตรวจหรือเปิด incident ซ้ำ
4. เพิ่มระบบบัญชี การแบ่งทีม/ลูกค้า และสิทธิ์เข้าถึง
5. เพิ่ม retention policy, รายงาน SLA, latency percentiles และช่องทางแจ้งเตือนที่ตั้งค่าได้รายลูกค้า

## ตรวจสอบโค้ด

```bash
npm run typecheck
npm run build
```
