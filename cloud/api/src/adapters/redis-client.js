import Redis from 'ioredis';

export function createBullRedisConnection(url) {
  return new Redis(url, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: false,
  });
}

export function createRedisClients({ url } = {}) {
  if (typeof url !== 'string' || url.trim().length === 0) {
    throw new Error('Redis url is required');
  }
  const command = new Redis(url, { maxRetriesPerRequest: 3, enableReadyCheck: true });
  const subscriber = new Redis(url, { maxRetriesPerRequest: null, enableReadyCheck: true });
  command.on('error', () => {});
  subscriber.on('error', () => {});
  let closed = false;

  async function ping() {
    const res = await command.ping();
    if (res !== 'PONG') throw new Error('Redis ping failed');
    return true;
  }

  async function close() {
    if (closed) return;
    closed = true;
    await Promise.allSettled([
      command.quit().catch(() => command.disconnect()),
      subscriber.quit().catch(() => subscriber.disconnect()),
    ]);
  }

  return { command, subscriber, ping, close, isClosed: () => closed };
}
