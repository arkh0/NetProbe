/// <reference types="vite/client" />

interface Navigator {
  connection?: EventTarget & {
    effectiveType?: string;
    downlink?: number;
    rtt?: number;
    saveData?: boolean;
    type?: string;
  };
  deviceMemory?: number;
  wakeLock?: {
    request: (type: 'screen') => Promise<WakeLockSentinel>;
  };
}

interface WakeLockSentinel extends EventTarget {
  released: boolean;
  type: 'screen';
  release: () => Promise<void>;
}
