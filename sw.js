const V='fh-v177',SHELL=['./','./index.html','./manifest.webmanifest','./icons/icon-192-v4.png','./icons/icon-512-v4.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(SHELL)));self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==V&&x!=='fh-share').map(x=>caches.delete(x)))));self.clients.claim()});
// Android Share menu: keep what was shared for a moment, then open the app to ask what it's for
self.addEventListener('fetch',e=>{const r=e.request,u=new URL(r.url);
 if(r.method==='POST'&&u.origin===location.origin&&u.pathname.endsWith('/share')){e.respondWith((async()=>{try{const f=await r.formData(),c=await caches.open('fh-share');
  await c.put('/_share/data',new Response(JSON.stringify({title:f.get('title')||'',text:f.get('text')||'',url:f.get('url')||''}),{headers:{'content-type':'application/json'}}));
  const img=f.getAll('img').find(x=>x&&x.size);if(img)await c.put('/_share/img',new Response(img,{headers:{'content-type':img.type||'image/jpeg'}}));else await c.delete('/_share/img');}catch(_){}
  return Response.redirect('./?share=1',303)})());return}

 if(r.method!=='GET'||u.searchParams.has('check')||!(u.origin===location.origin||u.hostname==='www.gstatic.com'))return;
 const live=r.mode==='navigate'||u.pathname.endsWith('/')||u.pathname.endsWith('.html')?fetch(r.url,{cache:'no-store',credentials:'same-origin'}):fetch(r);
 e.respondWith(live.then(res=>{if(res.ok&&!u.search){const cp=res.clone();caches.open(V).then(c=>c.put(r,cp))}return res}).catch(()=>caches.match(r).then(m=>m||caches.match('./index.html'))))});
self.addEventListener('push',e=>{let p={};try{p=e.data.json()}catch(_){}const n=p.notification||p.data||{};const tag=(p.data&&p.data.tag)||n.tag||'family-hub';
 const open=(p.data&&p.data.tab)||'';
 e.waitUntil(self.registration.showNotification(n.title||'Corkboard',{body:n.body||'',tag,icon:'icons/icon-192-v4.png',badge:'icons/icon-192-v4.png',data:{open}}))});
self.addEventListener('notificationclick',e=>{e.notification.close();
 const open=(e.notification.data&&e.notification.data.open)||'';
 e.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(l=>{if(l.length){const c=l[0];if(open)c.postMessage({open});return c.focus()}return clients.openWindow(open?'./#open='+open:'./')}))});
