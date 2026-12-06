# User Guide

NetProbe is a Windows desktop app with three sections: Latency monitor, DNS Tester, and Settings. Use the icon bar on the left to switch sections.

## Latency monitor

1. Enter a hostname or URL and choose **Add monitor**.
2. Use the controls on the right to start, pause, reset, or change the polling interval.
3. Expand a row to see HTTP, ICMP, and system DNS measurements and their charts.
4. Adjust the graph time range, sort monitors, or export collected samples from the controls.

## DNS Tester

1. Open **Settings** and add DNS server endpoints under **DNS servers**, one per line.
2. Choose the DNS query name in Settings.
3. Return to **DNS Tester** and press **Start**. NetProbe reads the current endpoint list from Settings and tests each server.
4. The aggregate graph compares DNS response times across servers. Expand a row for DNS and ICMP details. Use Pause or Reset from the right panel to control the run.

Supported endpoint forms include bare addresses for UDP, `tcp://`, `tls://`, `https://`, `doh3://`, `quic://`, and DNSCrypt `sdns://` stamps. HTTPS endpoints are tried over HTTP/2 and HTTP/3; the working protocol is shown in the results.

## Settings

Settings contains DNS endpoints, the DNS query name, chart stacking, default latency targets, appearance, polling interval, and other app preferences. DNS endpoints do not have built-in defaults; add the servers you want to compare.

## Data

Settings and recent samples remain in the local Windows WebView profile. NetProbe does not synchronize them to a service.
