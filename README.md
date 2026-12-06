# NetProbe

NetProbe is a Windows desktop network diagnostics app. It combines HTTP latency monitoring with native ICMP, system DNS, DNS protocol, Wi-Fi, and network-interface measurements.

The desktop shell is [Tauri 2](https://tauri.app/) with a Rust backend. The interface is React and TypeScript, built with Vite and embedded in the Windows app.

## Features

- Monitor HTTP/HTTPS response latency, jitter, availability, and history for multiple targets.
- Compare HTTP latency with Windows ICMP ping and system DNS lookup measurements.
- Test DNS servers over UDP, TCP, DNS-over-TLS, DNS-over-HTTPS, DNS-over-QUIC, and DNSCrypt.
- Compare DNS response time with ICMP reachability, including an aggregate multi-server graph.
- View the active network adapter, live receive/transmit rates, and available Wi-Fi connection details.
- Sort results, adjust polling and chart ranges, inspect expanded statistics, and export results.
- Save settings, monitor lists, and recent history locally in the app's WebView profile.

## Requirements

- Windows 10 or 11, 64-bit.
- Node.js 22 or later with npm.
- Rust stable and the Microsoft C++ Build Tools with the MSVC toolchain.
- Microsoft Edge WebView2 Runtime.

## Build the Windows app

From the repository root in PowerShell:

```powershell
npm ci --prefix frontend
npm run build
```

The release executable is created at `src-tauri/target/release/netprobe.exe`.

To build just the interface assets, run `npm run build:frontend`. The Tauri app embeds those files from `frontend/dist`.

## Project layout

```text
frontend/       React and TypeScript interface
src-tauri/      Tauri shell, Rust commands, and Windows networking code
docs/           User and architecture documentation
.github/        GitHub Actions workflow
```

## Development and checks

The frontend can be type-checked and built with:

```powershell
npm run build:frontend
```

Run the frontend unit tests with:

```powershell
npm test
```

Rust changes can be compiled with:

```powershell
cargo check --locked --manifest-path src-tauri/Cargo.toml
```

## Data and privacy

NetProbe does not require a hosted service or database. App settings and recent samples are stored locally in the Windows WebView profile. Probes send requests only to targets and DNS servers configured by the user.

## License

MIT. See [LICENSE](LICENSE).
