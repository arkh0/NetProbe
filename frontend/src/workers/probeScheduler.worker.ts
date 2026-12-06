// This worker owns one monitor's cadence. The store sends the initial probe.
self.onmessage = (event: MessageEvent<number>) => {
  setInterval(() => self.postMessage({ type: 'tick' }), event.data);
};
