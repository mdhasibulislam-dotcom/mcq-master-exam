/* MCQ Master — Web Push service worker. */
self.addEventListener('push', event => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (_) {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = data.title || 'MCQ Master';
  const options = {
    body: data.body || '',
    // icon.png এখনো repo-তে নেই — ফাইলটি যোগ করলে ব্রাউজার নিজে থেকেই দেখাবে।
    icon: data.icon || 'icon.png',
    data: { url: data.url || self.registration.scope }
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || self.registration.scope;
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
      if ('focus' in client) { try { await client.focus(); return; } catch (_) { /* ignore */ } }
    }
    if (self.clients.openWindow) await self.clients.openWindow(url);
  })());
});
