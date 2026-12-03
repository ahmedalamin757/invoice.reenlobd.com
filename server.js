// REENLO website demo — tiny static server (Node.js 22+, no npm packages).
// "/" = storefront demo, "/admin" = admin panel demo.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const PORT = +process.env.PORT || 3000;
const PUB = path.join(__dirname, 'public');
const ROUTES = { '/': 'index.html', '/index.html': 'index.html', '/admin': 'admin.html', '/admin/': 'admin.html', '/admin.html': 'admin.html' };
http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/api/config' || url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
  const file = ROUTES[url];
  if (!file) { res.writeHead(302, { location: '/' }); return res.end(); }
  fs.readFile(path.join(PUB, file), (err, buf) => {
    if (err) { res.writeHead(500); return res.end('Error'); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
    res.end(buf);
  });
}).listen(PORT, () => console.log(`REENLO website demo running on :${PORT}`));
