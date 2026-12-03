# REENLO Invoice

Invoice & estimate maker for the REENLO team — Google sign-in, admin / moderator / staff roles,
clients, items (retail + wholesale price), payments (bKash, Nagad, cash…), reports, 4 invoice templates,
print / PDF, WhatsApp share, activity log and daily backups.

- Server: Node.js 22+ (no npm packages), SQLite database in `data/`
- Live setup: Docker + Caddy (automatic HTTPS)

## লাইভ করার ধাপ (সংক্ষেপে)

1. **DNS** — Hostinger → Domains → DNS: `A` রেকর্ড, নাম `invoice`, মান = VPS-এর IP।
2. **Google Client ID** — console.cloud.google.com → নতুন প্রজেক্ট → *Google Auth Platform / OAuth consent screen*
   (External, অ্যাপের নাম, ইমেইল) → **Publish app** → *Credentials → Create OAuth client ID → Web application* →
   *Authorized JavaScript origins*: `https://invoice.reenlobd.com` → Client ID কপি করুন।
3. **VPS** — hPanel → VPS → Browser terminal, তারপর:
   ```
   curl -fsSL https://raw.githubusercontent.com/ahmedalamin757/invoice.reenlobd.com/main/install.sh -o install.sh && bash install.sh
   ```
   ডোমেইন, আপনার Gmail আর Client ID চাইবে।
4. **CloudPanel** — Add Site → Reverse Proxy → `invoice.reenlobd.com` → `http://127.0.0.1:3700`, তারপর SSL/TLS → Let's Encrypt।
   এরপর `https://invoice.reenlobd.com` খুলে লগইন করুন।
5. **Team** পেজ থেকে স্টাফদের Gmail যোগ করুন।

আপডেট: GitHub-এ নতুন কোড এলে সার্ভার ২ মিনিটের মধ্যে নিজে থেকে আপডেট হয় (`/opt/reenlo-invoice/update.log`)। ব্যাকআপ: প্রতিদিন রাত ৩টায় `/opt/reenlo-invoice/backups`-এ।

## Roles
| | Admin | Moderator | Staff |
|---|---|---|---|
| Create invoices / estimates, add clients & items | ✓ | ✓ | ✓ |
| Edit any invoice | ✓ | ✓ | own only |
| Delete, see reports | ✓ | ✓ | – |
| Team, settings, activity log, backup | ✓ | – | – |

## Local test
```
DEV_LOGIN=1 ADMIN_EMAIL=you@gmail.com node server.js   # http://localhost:3000 — never use DEV_LOGIN on the live server
```
