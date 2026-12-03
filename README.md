# REENLO Website — Demo

This repository now serves the REENLO e-commerce **demo** at https://invoice.reenlobd.com
(the earlier invoice-maker app is in this repo's Git history — commit 59c858d — if it is ever needed again).

- `/` — storefront demo (announcement bar, menu, hero, categories, products, product page, checkout)
- `/admin` — admin panel demo (orders, fraud check, Steadfast, inventory, marketing, ads, accounting, staff)

Demo only: data is sample data stored in each visitor's own browser; payments and courier calls are simulated.

Deploy: the VPS checks GitHub every 2 minutes and rebuilds the Docker container automatically
(`/opt/reenlo-invoice/update.log`). The server is `server.js` (Node.js 22+, no npm packages) on port 3700 behind CloudPanel.
