# REENLO Shop — reenlobd.com

Custom e-commerce site for REENLO: storefront at `/`, admin panel at `/admin`.

- Server: `server.js` — Node.js 22.13+, no npm packages, SQLite database `data/reenlo-shop.db`
- Orders placed on the website are saved on the server and appear instantly in the admin panel
- Admin login: email + password, roles Admin / Manager / Call Center / Inventory / Accountant
- Steadfast courier API (book parcels, sync status, webhook `/api/steadfast/webhook`) and SSLCommerz online payment — keys are entered in Admin → Settings
- (The earlier invoice-maker app is in this repo's Git history, commit 59c858d.)

## First-time admin account
After the first start the server writes a one-time setup code. In the VPS Web console:
```
cat /opt/reenlo-invoice/data/shop-setup-code.txt
```
Open https://reenlobd.com/admin, enter the code and create the admin account.

## Update the live site
```
cd /opt/reenlo-invoice && git fetch origin main && git reset --hard origin/main && docker compose up -d --build app
```
Data lives in `/opt/reenlo-invoice/data` and is not touched by updates.
