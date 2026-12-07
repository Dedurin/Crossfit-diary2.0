// =====================================================================
// 🔥 ПРОДВИНУТЫЙ SERVICE WORKER ДЛЯ ДНЕВНИКА CROSSFIT & FBB
// Версия: 2.0 | Стратегии: Cache-First + Stale-While-Revalidate
// =====================================================================

const CACHE_VERSION = 'v2.0';
const STATIC_CACHE = `cf-diary-static-${CACHE_VERSION}`;
const DYNAMIC_CACHE = `cf-diary-dynamic-${CACHE_VERSION}`;
const IMAGE_CACHE = `cf-diary-images-${CACHE_VERSION}`;

// 📦 Ресурсы для предварительного кэширования (установятся сразу)
const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-512-maskable.png',
  '/favicon.ico'
];

// ⏱️ Максимальный возраст кэша изображений (7 дней)
const MAX_IMAGE_AGE = 7 * 24 * 60 * 60 * 1000;
// 🖼️ Максимальное количество закэшированных изображений
const MAX_IMAGES = 50;

// =====================================================================
// 📥 УСТАНОВКА: предварительное кэширование статики
// =====================================================================
self.addEventListener('install', event => {
  console.log(`[SW ${CACHE_VERSION}] 📥 Установка...`);
  
  event.waitUntil(
    caches.open(STATIC_CACHE)
      .then(cache => {
        console.log('[SW] 📦 Кэшируем основные ресурсы...');
        return cache.addAll(PRECACHE_URLS);
      })
      .then(() => {
        console.log('[SW] ✅ Все ресурсы закэшированы');
        // Активируем новый SW сразу, не ждём закрытия старых вкладок
        return self.skipWaiting();
      })
      .catch(err => {
        console.error('[SW] ❌ Ошибка кэширования:', err);
      })
  );
});

// =====================================================================
// 🔄 АКТИВАЦИЯ: очистка старых кэшей + захват всех клиентов
// =====================================================================
self.addEventListener('activate', event => {
  console.log(`[SW ${CACHE_VERSION}] 🔄 Активация...`);
  
  const currentCaches = [STATIC_CACHE, DYNAMIC_CACHE, IMAGE_CACHE];
  
  event.waitUntil(
    caches.keys()
      .then(cacheNames => {
        return Promise.all(
          cacheNames.map(cacheName => {
            // Удаляем все кэши, которых нет в списке текущих
            if (!currentCaches.includes(cacheName)) {
              console.log(`[SW] 🗑️ Удаляю старый кэш: ${cacheName}`);
              return caches.delete(cacheName);
            }
          })
        );
      })
      .then(() => {
        console.log('[SW] ✅ Активирован и контролирует все вкладки');
        // Захватываем все открытые вкладки сразу
        return self.clients.claim();
      })
      .then(() => {
        // Уведомляем все вкладки о том, что SW обновился
        return self.clients.matchAll().then(clients => {
          clients.forEach(client => {
            client.postMessage({
              type: 'SW_ACTIVATED',
              version: CACHE_VERSION
            });
          });
        });
      })
  );
});

// =====================================================================
// 🌐 ПЕРЕХВАТ ЗАПРОСОВ: умная маршрутизация по типам ресурсов
// =====================================================================
self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  
  // Игнорируем не-GET запросы (POST, mailto и т.д.)
  if (request.method !== 'GET') return;
  
  // Игнорируем запросы к другим доменам (analytics, mailto и т.п.)
  if (url.origin !== location.origin) return;
  
  // Определяем стратегию кэширования по типу ресурса
  if (request.destination === 'document' || isNavigationRequest(request)) {
    // 📄 HTML-страницы: Network-First с офлайн-фоллбэком
    event.respondWith(networkFirstWithFallback(request));
  } 
  else if (request.destination === 'image') {
    // 🖼️ Изображения: Cache-First с лимитом и сроком жизни
    event.respondWith(cacheFirstWithLimit(request, IMAGE_CACHE, MAX_IMAGES, MAX_IMAGE_AGE));
  } 
  else if (isStaticAsset(request)) {
    // 📦 Статика (CSS, JS, шрифты, иконки): Cache-First
    event.respondWith(cacheFirst(request, STATIC_CACHE));
  } 
  else {
    // 🌍 Остальное: Stale-While-Revalidate (быстро + свежее)
    event.respondWith(staleWhileRevalidate(request, DYNAMIC_CACHE));
  }
});

// =====================================================================
// 🧠 СТРАТЕГИИ КЭШИРОВАНИЯ
// =====================================================================

/**
 * 📄 NETWORK-FIRST: пробуем сеть, если нет — берём из кэша
 * Идеально для HTML — всегда свежая версия, но работает офлайн
 */
async function networkFirstWithFallback(request) {
  try {
    const networkResponse = await fetch(request);
    
    // Кэшируем только успешные ответы
    if (networkResponse && networkResponse.status === 200) {
      const cache = await caches.open(STATIC_CACHE);
      cache.put(request, networkResponse.clone());
    }
    
    return networkResponse;
  } catch (error) {
    console.log('[SW] 📡 Сеть недоступна, берём из кэша');
    const cachedResponse = await caches.match(request);
    
    // Если нет в кэше — возвращаем главную страницу (SPA)
    return cachedResponse || caches.match('/index.html');
  }
}

/**
 * 📦 CACHE-FIRST: сначала кэш, если нет — идём в сеть
 * Идеально для статики — максимально быстро
 */
async function cacheFirst(request, cacheName) {
  const cachedResponse = await caches.match(request);
  
  if (cachedResponse) {
    return cachedResponse;
  }
  
  try {
    const networkResponse = await fetch(request);
    
    if (networkResponse && networkResponse.status === 200) {
      const cache = await caches.open(cacheName);
      cache.put(request, networkResponse.clone());
    }
    
    return networkResponse;
  } catch (error) {
    console.error('[SW] ❌ Ошибка загрузки:', request.url);
    return new Response('Offline', { status: 503, statusText: 'Service Unavailable' });
  }
}

/**
 * 🖼️ CACHE-FIRST С ЛИМИТОМ: кэш + очистка старых изображений
 */
async function cacheFirstWithLimit(request, cacheName, maxItems, maxAge) {
  const cache = await caches.open(cacheName);
  const cachedResponse = await cache.match(request);
  
  if (cachedResponse) {
    // Проверяем возраст кэша
    const date = await cache.match(new Request(request.url + '?_cacheDate'));
    const cachedDate = date ? new Date(await date.text()) : new Date();
    
    if (Date.now() - cachedDate.getTime() < maxAge) {
      return cachedResponse;
    }
  }
  
  try {
    const networkResponse = await fetch(request);
    
    if (networkResponse && networkResponse.status === 200) {
      await cache.put(request, networkResponse.clone());
      await cache.put(
        new Request(request.url + '?_cacheDate'),
        new Response(new Date().toISOString())
      );
      
      // Чистим старые изображения если превышен лимит
      cleanupCache(cacheName, maxItems);
    }
    
    return networkResponse;
  } catch (error) {
    return cachedResponse || new Response('', { status: 404 });
  }
}

/**
 * 🔄 STALE-WHILE-REVALIDATE: сразу из кэша + обновление в фоне
 * Идеально для часто меняющихся ресурсов
 */
async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cachedResponse = await cache.match(request);
  
  // Запускаем обновление в фоне (не блокируем ответ)
  const fetchPromise = fetch(request).then(networkResponse => {
    if (networkResponse && networkResponse.status === 200) {
      cache.put(request, networkResponse.clone());
    }
    return networkResponse;
  }).catch(err => {
    console.warn('[SW] Фоновое обновление не удалось:', err);
  });
  
  // Возвращаем кэш сразу (если есть), иначе ждём сеть
  return cachedResponse || fetchPromise;
}

// =====================================================================
// 🧹 ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ
// =====================================================================

/**
 * Определяет, является ли запрос навигационным (HTML-страница)
 */
function isNavigationRequest(request) {
  return request.mode === 'navigate';
}

/**
 * Определяет, является ли ресурс статическим (CSS, JS, шрифты, иконки)
 */
function isStaticAsset(request) {
  const url = request.url;
  return (
    request.destination === 'style' ||
    request.destination === 'script' ||
    request.destination === 'font' ||
    url.endsWith('.css') ||
    url.endsWith('.js') ||
    url.includes('/icons/') ||
    url.endsWith('.json')
  );
}

/**
 * Очищает кэш, оставляя только N самых свежих элементов
 */
async function cleanupCache(cacheName, maxItems) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  
  if (keys.length > maxItems) {
    // Удаляем самые старые (первые в списке)
    const toDelete = keys.slice(0, keys.length - maxItems);
    await Promise.all(toDelete.map(key => cache.delete(key)));
    console.log(`[SW] 🧹 Очищено ${toDelete.length} старых элементов из ${cacheName}`);
  }
}

// =====================================================================
// 💬 ОБРАБОТКА СООБЩЕНИЙ ОТ КЛИЕНТА (для управления SW)
// =====================================================================
self.addEventListener('message', event => {
  const { data } = event;
  
  if (!data || !data.type) return;
  
  switch (data.type) {
    case 'SKIP_WAITING':
      // Принудительная активация нового SW
      console.log('[SW] ⏭️ Принудительная активация');
      self.skipWaiting();
      break;
      
    case 'CLEAR_CACHE':
      // Полная очистка всех кэшей
      console.log('[SW] 🗑️ Полная очистка кэшей');
      caches.keys().then(names => {
        return Promise.all(names.map(name => caches.delete(name)));
      }).then(() => {
        event.source.postMessage({ type: 'CACHE_CLEARED' });
      });
      break;
      
    case 'GET_VERSION':
      // Отдаём текущую версию SW
      event.source.postMessage({
        type: 'VERSION',
        version: CACHE_VERSION
      });
      break;
      
    case 'PRECACHE':
      // Добавляем дополнительные URL в кэш
      if (data.urls && Array.isArray(data.urls)) {
        caches.open(STATIC_CACHE).then(cache => {
          cache.addAll(data.urls);
          event.source.postMessage({ 
            type: 'PRECACHED', 
            count: data.urls.length 
          });
        });
      }
      break;
  }
});

console.log(`[SW ${CACHE_VERSION}] 🚀 Service Worker загружен`);