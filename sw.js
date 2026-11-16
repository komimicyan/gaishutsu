// 外出・帰宅受付：オフラインでも画面を開けるようにするための仕組み
const CACHE = 'gk-v1';
const SHELL = ['./', './index.html', './manifest.json', './icon-180.png', './icon-192.png', './icon-512.png'];
const LIBS = [
  'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js',
  'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js',
  'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js',
];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL).then(() => Promise.all(LIBS.map(u => c.add(u).catch(() => {}))))));
  self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;                 // スプレッドシートへの送信はそのまま通す
  const u = new URL(r.url);
  const put = res => { const cp = res.clone(); caches.open(CACHE).then(c => c.put(r, cp)); return res; };
  if (u.origin === location.origin) {             // 画面：新しい版を優先、つながらなければ保存した版
    e.respondWith(fetch(r).then(put).catch(() => caches.match(r).then(m => m || caches.match('./index.html'))));
  } else if (/(^|\.)(jsdelivr\.net|googleapis\.com|gstatic\.com)$/.test(u.hostname)) {
    e.respondWith(caches.match(r).then(m => m || fetch(r).then(put)));
  }
});
