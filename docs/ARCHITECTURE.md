# Architecture

NetProbe is a Windows desktop application. Tauri hosts the React interface in WebView2 and exposes selected native operations to it through Tauri commands.

## Interface

- React 18 and TypeScript, built with Vite.
- Tailwind CSS and Radix UI components.
- Zustand stores app settings, monitor state, and history. Persistent state is written to the WebView's local storage.
- Recharts renders latency charts; the heat timeline uses canvas for larger sample sets.
- Framer Motion animates monitor rows and cards.

## Measurement flow

1. The React interface validates targets, manages polling, computes statistics, and stores results.
2. HTTP latency probes use `fetch` and `performance.now()` from the WebView.
3. The interface calls Rust through `window.__TAURI__.core.invoke` for native measurements.
4. Rust uses Windows ICMP APIs for ping, the system resolver for default DNS timing, Hickory Resolver and DNSCrypt for direct DNS server tests, and Windows networking APIs for adapter and Wi-Fi details.
5. Tauri serializes the results back to TypeScript, where charts and summaries are updated.

Registered commands are listed in `src-tauri/src/main.rs`; the Windows implementations are in `src-tauri/src/`.

## Polling and persistence

HTTP monitor scheduling is kept outside React components so each monitor can run independently. Abort controllers and timers are not serialized. Zustand persistence stores app settings and latency history; the DNS tester stores its own recent results in local storage. Monitoring is stopped when the app exits and is not resumed automatically.

## Packaging

Vite builds the interface into `frontend/dist`; Tauri packages those assets with the Rust commands into the Windows executable. The app runs its measurements locally and does not depend on a hosted service.
