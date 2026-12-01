/* Service Worker Push Listener for Jardim Escola da Mayelin */
self.addEventListener('push', function (event) {
  if (!event.data) return;

  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = {
      title: 'Jardim Escola da Mayelin',
      body: event.data.text()
    };
  }

  const title = payload.title || 'Notificação de Faturação — Mayelin';
  const options = {
    body: payload.body || 'Tem uma atualização nas faturas do seu educando.',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: payload.tag || payload.id || 'mayelin-invoice-alert',
    renotify: true,
    data: {
      url: payload.url || '/',
      invoiceId: payload.financialRecordId || null,
      eventType: payload.eventType || 'invoice_created'
    }
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
      for (let i = 0; i < clientList.length; i += 1) {
        const client = clientList[i];
        if ('focus' in client) {
          client.focus();
          client.postMessage({
            type: 'MAYELIN_OPEN_FINANCE',
            invoiceId: event.notification.data && event.notification.data.invoiceId
          });
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
