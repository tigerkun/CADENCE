/* Cadence Web Push Service Worker extension (imported by Workbox generateSW) */

function cadenceSafeDeepLink(raw) {
  if (typeof raw !== 'string') return '/?tab=today';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || /[\r\n\0]/.test(trimmed)) {
    return '/?tab=today';
  }
  return trimmed;
}

self.addEventListener('push', (event) => {
  let data = {
    title: 'Cadence alert',
    body: 'Open Cadence to view your update.',
    tag: 'cadence-default',
    deepLink: '/?tab=today',
    renotify: false,
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.title === 'string' && parsed.title.trim()) {
          data.title = parsed.title.trim().slice(0, 120);
        }
        if (typeof parsed.body === 'string') {
          data.body = parsed.body.trim().slice(0, 240);
        }
        if (typeof parsed.tag === 'string' && parsed.tag.trim()) {
          data.tag = parsed.tag.trim().slice(0, 80);
        }
        data.deepLink = cadenceSafeDeepLink(parsed.deepLink);
      }
    } catch {
      try {
        const text = event.data.text();
        if (text) data.body = text.trim().slice(0, 240);
      } catch {
        // Ignore unparseable push payload
      }
    }
  }

  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      tag: data.tag,
      renotify: false,
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      data: {
        deepLink: data.deepLink,
      },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const deepLink = cadenceSafeDeepLink(event.notification?.data?.deepLink);
  const targetUrl = new URL(deepLink, self.location.origin).toString();

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url && client.url.startsWith(self.location.origin)) {
          if (typeof client.navigate === 'function') {
            return client.navigate(targetUrl).then(() => client.focus());
          }
          return client.focus();
        }
      }
      return self.clients.openWindow(targetUrl);
    })
  );
});
