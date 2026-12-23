// Only for phone notifications. It keeps no copies of the app, so updates always arrive.
addEventListener('install',()=>skipWaiting());
addEventListener('activate',e=>e.waitUntil(clients.claim()));
addEventListener('push',e=>{let d={};try{d=e.data.json()}catch(x){}
  e.waitUntil(Promise.all([registration.showNotification(d.title||"Good Day's Pay",{body:d.body||'',icon:'icon-192.png',badge:'icon-192.png',tag:d.invoice||undefined,data:{invoice:d.invoice||''}}),
    clients.matchAll({type:'window'}).then(a=>a.forEach(c=>c.postMessage('news')))]))});
addEventListener('notificationclick',e=>{e.notification.close();const u=new URL('./'+(e.notification.data.invoice?'#open-'+e.notification.data.invoice:''),registration.scope).href;
  e.waitUntil(clients.matchAll({type:'window'}).then(async a=>{const c=a.find(k=>k.url.startsWith(registration.scope)&&!k.url.includes('/i/'));if(c){await c.focus();c.postMessage({open:e.notification.data.invoice})}else await clients.openWindow(u)}))});
