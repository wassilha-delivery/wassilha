const C='wassilha-v10';
const SHELL=['/','/manifest.webmanifest?v=2','/icon-v2-192.png','/icon-v2-512.png'];
const SHELL_PATHS=SHELL.map(s=>s.split('?')[0]);
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==C).map(k=>caches.delete(k)))).then(()=>clients.claim()))});
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  // لا تخزين إلا لملفات الواجهة العامة المعروفة؛ البيانات وأي صفحة أخرى من الشبكة دائمًا
  if(!SHELL_PATHS.includes(u.pathname)) return;
  e.respondWith(fetch(e.request).then(r=>{const cp=r.clone();caches.open(C).then(c=>c.put(e.request,cp));return r}).catch(()=>caches.match(e.request)));
});
