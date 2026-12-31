/**
 * Multiplexes Redis Pub/Sub channels over one publisher and one dedicated
 * subscriber client, automatically re-subscribing after reconnects.
 */
export function createRedisPubSub({ command, subscriber } = {}) {
  const handlersByChannel = new Map(); // channel -> Set<fn>
  let closed = false;

  const onMessage = (channel, message) => {
    const set = handlersByChannel.get(channel);
    if (!set || set.size === 0) return;
    for (const fn of [...set]) {
      try { fn(message, channel); } catch { /* isolate handler errors */ }
    }
  };

  const onReady = () => {
    if (closed || handlersByChannel.size === 0) return;
    const channels = [...handlersByChannel.keys()];
    subscriber.subscribe(...channels).catch(() => {});
  };

  subscriber.on('message', onMessage);
  subscriber.on('ready', onReady);

  return {
    async publish(channel, message) {
      if (closed) return;
      await command.publish(channel, typeof message === 'string' ? message : JSON.stringify(message));
    },

    async subscribe(channel, handler) {
      if (closed || typeof handler !== 'function') return () => {};
      let set = handlersByChannel.get(channel);
      const isFirst = !set;
      if (!set) {
        set = new Set();
        handlersByChannel.set(channel, set);
      }
      set.add(handler);
      if (isFirst) {
        await subscriber.subscribe(channel);
      }
      return () => {
        const current = handlersByChannel.get(channel);
        if (!current) return;
        current.delete(handler);
        if (current.size === 0) {
          handlersByChannel.delete(channel);
          if (!closed) subscriber.unsubscribe(channel).catch(() => {});
        }
      };
    },

    async close() {
      if (closed) return;
      closed = true;
      subscriber.removeListener('message', onMessage);
      subscriber.removeListener('ready', onReady);
      const channels = [...handlersByChannel.keys()];
      handlersByChannel.clear();
      if (channels.length > 0) {
        await subscriber.unsubscribe(...channels).catch(() => {});
      }
    },
  };
}
