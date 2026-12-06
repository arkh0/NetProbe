use serde::Serialize;
use std::{
    net::{IpAddr, ToSocketAddrs},
    sync::atomic::{AtomicUsize, Ordering},
    time::Instant,
};

const MAX_IN_FLIGHT: usize = 64;
static PENDING: AtomicUsize = AtomicUsize::new(0);
struct ProbeSlot;

impl ProbeSlot {
    fn acquire() -> Option<Self> {
        PENDING
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |count| {
                (count < MAX_IN_FLIGHT).then_some(count + 1)
            })
            .ok()
            .map(|_| Self)
    }
}

impl Drop for ProbeSlot {
    fn drop(&mut self) {
        PENDING.fetch_sub(1, Ordering::Relaxed);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsResult {
    status: &'static str,
    latency: Option<f64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    addresses: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

impl DnsResult {
    fn failed(status: &'static str, error: impl Into<String>) -> Self {
        Self {
            status,
            latency: None,
            addresses: Vec::new(),
            error: Some(error.into()),
        }
    }
}

#[tauri::command]
pub async fn dns_probe(host: String) -> DnsResult {
    let Some(slot) = ProbeSlot::acquire() else {
        return DnsResult::failed("skipped", "Too many DNS lookups are waiting for replies");
    };
    tauri::async_runtime::spawn_blocking(move || {
        let _slot = slot;
        resolve(&host)
    })
    .await
    .unwrap_or_else(|_| DnsResult::failed("error", "Windows DNS worker stopped"))
}

fn resolve(host: &str) -> DnsResult {
    let host = host.trim();
    if host.is_empty() || host.len() > 253 || host.chars().any(char::is_whitespace) {
        return DnsResult::failed("error", "Invalid DNS target");
    }
    if host.parse::<IpAddr>().is_ok() {
        return DnsResult::failed("skipped", "DNS lookup is not required for an IP address");
    }

    // Measure the OS-configured resolver alone, without including HTTP or ICMP work.
    let start = Instant::now();
    let addresses = match (host, 0).to_socket_addrs() {
        Ok(addresses) => {
            let mut unique = Vec::new();
            for address in addresses {
                let ip = address.ip().to_string();
                if !unique.contains(&ip) {
                    unique.push(ip);
                }
            }
            unique
        }
        Err(error) => {
            return DnsResult::failed("error", format!("System DNS lookup failed: {error}"));
        }
    };

    if addresses.is_empty() {
        return DnsResult::failed("error", "System DNS returned no addresses");
    }

    DnsResult {
        status: "success",
        latency: Some(start.elapsed().as_secs_f64() * 1000.0),
        addresses,
        error: None,
    }
}
