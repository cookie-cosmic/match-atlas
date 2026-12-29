// Notification-only service worker. No caching private account data.
self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil((async () => {
    const windows = await clients.matchAll({type:'window',includeUncontrolled:true})
    for (const client of windows) {
      if (new URL(client.url).origin === self.location.origin) {
        await client.navigate('/#/match'); return client.focus()
      }
    }
    return clients.openWindow('/#/match')
  })())
})
