/**
 * Wraps every method of a repository/store so it always yields a microtask and
 * returns a Promise. Used in tests to prove zero service callers assume
 * synchronous repository returns.
 */
export function asyncProxy(target) {
  return new Proxy(target, {
    get(obj, prop, receiver) {
      const value = Reflect.get(obj, prop, receiver);
      if (typeof value !== 'function') return value;
      return async (...args) => {
        await Promise.resolve();
        return value.apply(obj, args);
      };
    },
  });
}
