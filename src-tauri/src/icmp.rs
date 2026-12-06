use serde::Serialize;
use std::{
    net::{IpAddr, Ipv6Addr, SocketAddr, ToSocketAddrs},
    ptr::null,
    sync::atomic::{AtomicUsize, Ordering},
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_TIMEOUT, HANDLE, INVALID_HANDLE_VALUE},
    NetworkManagement::IpHelper::{
        Icmp6CreateFile, Icmp6ParseReplies, Icmp6SendEcho2, IcmpCloseHandle, IcmpCreateFile,
        IcmpSendEcho, ICMPV6_ECHO_REPLY_LH, ICMP_ECHO_REPLY, IP_DEST_HOST_UNREACHABLE,
        IP_DEST_NET_UNREACHABLE, IP_GENERAL_FAILURE, IP_REQ_TIMED_OUT, IP_SUCCESS,
    },
    Networking::WinSock::{AF_INET6, IN6_ADDR, IN6_ADDR_0, SOCKADDR_IN6, SOCKADDR_IN6_0},
};

// The Windows synchronous echo APIs hold one blocking thread until the probe finishes.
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

struct EchoHandle(HANDLE);

impl Drop for EchoHandle {
    fn drop(&mut self) {
        unsafe { IcmpCloseHandle(self.0) };
    }
}

#[derive(Serialize)]
pub struct IcmpResult {
    status: &'static str,
    latency: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    address: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ttl: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

impl IcmpResult {
    fn failed(status: &'static str, address: Option<IpAddr>, error: impl Into<String>) -> Self {
        Self {
            status,
            latency: None,
            address: address.map(|ip| ip.to_string()),
            ttl: None,
            error: Some(error.into()),
        }
    }
}

#[tauri::command]
pub async fn icmp_probe(host: String, timeout_ms: u32) -> IcmpResult {
    let Some(slot) = ProbeSlot::acquire() else {
        return IcmpResult::failed("skipped", None, "Too many ICMP probes are waiting for replies");
    };
    tauri::async_runtime::spawn_blocking(move || {
        let _slot = slot;
        probe(&host, timeout_ms.clamp(50, 300_000))
    })
    .await
    .unwrap_or_else(|_| IcmpResult::failed("error", None, "Windows ICMP worker stopped"))
}

fn probe(host: &str, timeout_ms: u32) -> IcmpResult {
    if host.is_empty() || host.len() > 253 {
        return IcmpResult::failed("error", None, "Invalid ICMP target");
    }
    let start = Instant::now();
    let address = match (host, 0).to_socket_addrs() {
        Ok(mut addresses) => addresses.next(),
        Err(error) => {
            return IcmpResult::failed("error", None, format!("ICMP target lookup failed: {error}"))
        }
    };
    let Some(address) = address else {
        return IcmpResult::failed("error", None, "No address found for ICMP");
    };
    let ip = address.ip();
    let Some(remaining) = Duration::from_millis(u64::from(timeout_ms)).checked_sub(start.elapsed()) else {
        return IcmpResult::failed("timeout", Some(ip), "ICMP target lookup timed out");
    };

    match echo(address, remaining.as_millis().max(1) as u32) {
        Ok((latency, ttl)) => IcmpResult {
            status: "success",
            latency: Some(latency),
            address: Some(ip.to_string()),
            ttl,
            error: None,
        },
        Err(IP_REQ_TIMED_OUT | ERROR_TIMEOUT) => {
            IcmpResult::failed("timeout", Some(ip), "No ICMP reply before timeout")
        }
        Err(code) => {
            let message = match code {
                IP_DEST_NET_UNREACHABLE => "Network unreachable",
                IP_DEST_HOST_UNREACHABLE => "Host unreachable",
                IP_GENERAL_FAILURE => "Windows could not send the ICMP request",
                _ => "ICMP request failed",
            };
            IcmpResult::failed("error", Some(ip), format!("{message} ({code})"))
        }
    }
}

pub fn ipv6_sockaddr(ip: Ipv6Addr, scope_id: u32) -> SOCKADDR_IN6 {
    SOCKADDR_IN6 {
        sin6_family: AF_INET6,
        sin6_addr: IN6_ADDR { u: IN6_ADDR_0 { Byte: ip.octets() } },
        Anonymous: SOCKADDR_IN6_0 { sin6_scope_id: scope_id },
        ..Default::default()
    }
}

fn echo(destination: SocketAddr, timeout: u32) -> Result<(u32, Option<u8>), u32> {
    // The reply structs require native alignment. This buffer also leaves space
    // for the payload, extended ICMP errors, and the IPv6 I/O status block.
    let mut buffer = [0u64; 64];
    let reply = buffer.as_mut_ptr().cast();
    let reply_size = std::mem::size_of_val(&buffer) as u32;
    let payload = b"NetProbe";

    // The calls are synchronous: all pointers refer to live stack storage and
    // the echo handle is closed only after Windows has finished using them.
    unsafe {
        let raw = if destination.is_ipv4() { IcmpCreateFile() } else { Icmp6CreateFile() };
        if raw == INVALID_HANDLE_VALUE || raw.is_null() {
            return Err(GetLastError());
        }
        let handle = EchoHandle(raw);
        let (status, latency, ttl) = match destination {
            SocketAddr::V4(address) => {
                let count = IcmpSendEcho(
                    handle.0, u32::from_ne_bytes(address.ip().octets()), payload.as_ptr().cast(),
                    payload.len() as u16, null(), reply, reply_size, timeout,
                );
                if count == 0 {
                    return Err(GetLastError());
                }
                let response = &*reply.cast::<ICMP_ECHO_REPLY>();
                (response.Status, response.RoundTripTime, Some(response.Options.Ttl))
            }
            SocketAddr::V6(address) => {
                let source = ipv6_sockaddr(Ipv6Addr::UNSPECIFIED, 0);
                let target = ipv6_sockaddr(*address.ip(), address.scope_id());
                let count = Icmp6SendEcho2(
                    handle.0, std::ptr::null_mut(), None, null(), &source, &target,
                    payload.as_ptr().cast(), payload.len() as u16, null(), reply, reply_size, timeout,
                );
                if count == 0 || Icmp6ParseReplies(reply, reply_size) == 0 {
                    return Err(GetLastError());
                }
                let response = &*reply.cast::<ICMPV6_ECHO_REPLY_LH>();
                (response.Status, response.RoundTripTime, None)
            }
        };

        if status == IP_SUCCESS { Ok((latency, ttl)) } else { Err(status) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn echoes_to_local_ipv4_and_ipv6() {
        let ipv4 = probe("127.0.0.1", 1000);
        assert_eq!(ipv4.status, "success", "{:?}", ipv4.error);
        assert!(ipv4.ttl.is_some_and(|ttl| ttl > 0));

        let ipv6 = probe("::1", 1000);
        assert_eq!(ipv6.status, "success", "{:?}", ipv6.error);
    }
}
