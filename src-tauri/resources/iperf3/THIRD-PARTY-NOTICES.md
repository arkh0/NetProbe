# Bundled iPerf3 client

NetProbe embeds iPerf3 3.22.1 for Windows x86_64 from the `userdocs/iperf3-static` release. ESnet does not publish Windows binary packages; this is a third-party build. The release provides GitHub build provenance and VirusTotal scan links.

- Release: https://github.com/userdocs/iperf3-static/releases/tag/3.22.1
- Download: `iperf3-amd64-win.zip`
- SHA-256: `37745f9b416d21eec6ec027a3241a0bc561744398093192aa1b5a1ffbeb96437`
- Included files: `iperf3.exe` and `cygwin1.dll`
- iPerf3 license: `LICENSE-iperf3.txt` (three-clause BSD)
- Cygwin runtime: version 3.6.12-1, under LGPL 3 or later; license text is in `LICENSE-LGPL-3.0.txt`. Source and package information are available from https://cygwin.com/ and https://cygwin.com/packages/summary/cygwin-x86_64.html

The iPerf3 client is installed into NetProbe's per-user application data folder when the Speedtest feature is first used. It runs as a separate process and is not linked into NetProbe.

## Version-matched source downloads

- Cygwin 3.6.12-1 source package: https://cygwin.com/pub/cygwin/src/release/cygwin/cygwin-3.6.12-1-src.tar.xz
- iPerf3 3.22.1 source and release: https://github.com/esnet/iperf/releases/tag/3.22.1
- Third-party Windows build scripts and sources: https://github.com/userdocs/iperf3-static/tree/3.22.1
