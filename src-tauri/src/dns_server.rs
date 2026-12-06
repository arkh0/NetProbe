use hickory_resolver::{
    config::{
        ConnectionConfig, NameServerConfig, ProtocolConfig, ResolveHosts, ResolverConfig,
        ResolverOpts,
    },
    net::runtime::TokioRuntimeProvider,
    proto::rr::RecordType,
    TokioResolver,
};
use serde::Serialize;
use std::{
    net::{IpAddr, SocketAddr, ToSocketAddrs},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use url::Url;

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
pub struct DnsServerProbeResult {
    status: &'static str,
    latency: Option<f64>,
    protocol: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    server: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    response_code: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    answer_count: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

impl DnsServerProbeResult {
    fn failed(status: &'static str, error: impl Into<String>) -> Self {
        Self {
            status,
            latency: None,
            protocol: None,
            server: None,
            response_code: None,
            answer_count: None,
            error: Some(error.into()),
        }
    }

    fn failed_for(
        status: &'static str,
        protocol: DnsProtocol,
        server: Option<String>,
        error: impl Into<String>,
    ) -> Self {
        Self {
            status,
            latency: None,
            protocol: Some(protocol.label()),
            server,
            response_code: None,
            answer_count: None,
            error: Some(error.into()),
        }
    }

    fn response(
        protocol: DnsProtocol,
        server: Option<String>,
        latency_ms: f64,
        response_code: u8,
        answer_count: usize,
        error: Option<String>,
    ) -> Self {
        Self {
            status: if error.is_some() { "error" } else { "success" },
            latency: Some(latency_ms),
            protocol: Some(protocol.label()),
            server,
            response_code: Some(response_code),
            answer_count: Some(answer_count.min(usize::from(u16::MAX)) as u16),
            error,
        }
    }
}

#[tauri::command]
pub async fn dns_server_probe(
    server: String,
    query_name: String,
    timeout_ms: u32,
) -> DnsServerProbeResult {
    let Some(slot) = ProbeSlot::acquire() else {
        return DnsServerProbeResult::failed(
            "skipped",
            "Too many DNS queries are waiting for replies",
        );
    };
    tauri::async_runtime::spawn_blocking(move || {
        let _slot = slot;
        query_server(&server, &query_name, timeout_ms.clamp(50, 300_000))
    })
    .await
    .unwrap_or_else(|_| DnsServerProbeResult::failed("error", "DNS server worker stopped"))
}

#[derive(Clone, Copy, Debug)]
enum DnsProtocol {
    Udp,
    Tcp,
    Dot,
    Doh,
    Doh2,
    Doh3,
    Doq,
    DnsCrypt,
}

impl DnsProtocol {
    fn label(self) -> &'static str {
        match self {
            Self::Udp => "UDP",
            Self::Tcp => "TCP",
            Self::Dot => "DoT",
            Self::Doh => "DoH",
            Self::Doh2 => "DoH2",
            Self::Doh3 => "DoH3",
            Self::Doq => "DoQ",
            Self::DnsCrypt => "DNSCrypt",
        }
    }

    fn default_port(self) -> u16 {
        match self {
            Self::Udp | Self::Tcp => 53,
            Self::Dot | Self::Doq => 853,
            Self::Doh | Self::Doh2 | Self::Doh3 | Self::DnsCrypt => 443,
        }
    }
}

#[derive(Clone)]
struct DnsEndpoint {
    source: String,
    protocol: DnsProtocol,
    host: String,
    port: u16,
    path: String,
}

fn query_server(server: &str, query_name: &str, timeout_ms: u32) -> DnsServerProbeResult {
    let server = server.trim();
    if server.is_empty() || server.len() > 2048 || server.chars().any(char::is_whitespace) {
        return DnsServerProbeResult::failed("error", "Invalid DNS endpoint");
    }
    if let Err(error) = encode_query_name(query_name) {
        return DnsServerProbeResult::failed("error", error);
    }

    let endpoint = match parse_endpoint(server) {
        Ok(endpoint) => endpoint,
        Err(error) => return DnsServerProbeResult::failed("error", error),
    };
    let timeout = Duration::from_millis(u64::from(timeout_ms));

    if matches!(endpoint.protocol, DnsProtocol::DnsCrypt) {
        return query_dnscrypt(&endpoint, query_name, timeout);
    }

    let address = match resolve_endpoint(&endpoint.host, endpoint.port) {
        Ok(address) => address,
        Err(error) => {
            return DnsServerProbeResult::failed_for(
                "error",
                endpoint.protocol,
                None,
                error,
            )
        }
    };
    if matches!(endpoint.protocol, DnsProtocol::Doh) {
        return query_doh_candidate(&endpoint, address, query_name, timeout);
    }
    query_hickory(&endpoint, address, query_name, timeout)
}

fn parse_endpoint(source: &str) -> Result<DnsEndpoint, String> {
    if source.to_ascii_lowercase().starts_with("sdns://") {
        return Ok(DnsEndpoint {
            source: format!("sdns://{}", &source[7..]),
            protocol: DnsProtocol::DnsCrypt,
            host: String::new(),
            port: DnsProtocol::DnsCrypt.default_port(),
            path: String::new(),
        });
    }

    if !source.contains("://") {
        let (host, port) = parse_authority(source, DnsProtocol::Udp.default_port())?;
        return Ok(DnsEndpoint {
            source: source.to_owned(),
            protocol: DnsProtocol::Udp,
            host,
            port,
            path: String::new(),
        });
    }

    let url = Url::parse(source).map_err(|_| "Check the endpoint URL and port".to_owned())?;
    let protocol = match url.scheme() {
        "udp" => DnsProtocol::Udp,
        "tcp" => DnsProtocol::Tcp,
        "tls" | "dot" => DnsProtocol::Dot,
        "https" => DnsProtocol::Doh,
        "doh3" => DnsProtocol::Doh3,
        "quic" | "doq" => DnsProtocol::Doq,
        scheme => return Err(format!("Unsupported DNS protocol: {scheme}")),
    };
    if url.host().is_none() || !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
        return Err("DNS endpoint must include a host and cannot contain credentials or fragments".to_owned());
    }

    let host = url
        .host_str()
        .unwrap_or_default()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_owned();
    if host.is_empty() {
        return Err("DNS endpoint must include a host".to_owned());
    }
    let port = url.port().unwrap_or_else(|| protocol.default_port());
    if port == 0 {
        return Err("DNS endpoint port must be between 1 and 65535".to_owned());
    }

    let is_http = matches!(protocol, DnsProtocol::Doh | DnsProtocol::Doh3);
    if !is_http && ((url.path() != "/" && !url.path().is_empty()) || url.query().is_some()) {
        return Err("This DNS protocol accepts a host and port only".to_owned());
    }
    let path = if is_http {
        let base = if url.path().is_empty() || url.path() == "/" {
            "/dns-query"
        } else {
            url.path()
        };
        match url.query() {
            Some(query) => format!("{base}?{query}"),
            None => base.to_owned(),
        }
    } else {
        String::new()
    };

    Ok(DnsEndpoint {
        source: source.to_owned(),
        protocol,
        host,
        port,
        path,
    })
}

fn parse_authority(value: &str, default_port: u16) -> Result<(String, u16), String> {
    if value.is_empty()
        || value.chars().any(char::is_whitespace)
        || value.contains('/')
        || value.contains('?')
        || value.contains('#')
        || value.contains('@')
    {
        return Err("Use a DNS server host or IP address, optionally followed by a port".to_owned());
    }

    if value.starts_with('[') {
        let close = value
            .find(']')
            .ok_or_else(|| "Invalid bracketed IPv6 address".to_owned())?;
        let host = value[1..close].to_owned();
        let suffix = &value[close + 1..];
        let port = if suffix.is_empty() {
            default_port
        } else if let Some(raw_port) = suffix.strip_prefix(':') {
            parse_port(raw_port)?
        } else {
            return Err("Check the port after the IPv6 address".to_owned());
        };
        if host.parse::<IpAddr>().is_err() {
            return Err("Invalid bracketed IPv6 address".to_owned());
        }
        return Ok((host, port));
    }

    if let Ok(address) = value.parse::<IpAddr>() {
        return Ok((address.to_string(), default_port));
    }

    if let Some((host, raw_port)) = value.rsplit_once(':') {
        if host.contains(':') {
            return Err("Wrap an IPv6 address in brackets when specifying a port".to_owned());
        }
        if !raw_port.is_empty() && raw_port.chars().all(|character| character.is_ascii_digit()) {
            if host.is_empty() {
                return Err("DNS server host cannot be empty".to_owned());
            }
            return Ok((host.trim_end_matches('.').to_owned(), parse_port(raw_port)?));
        }
        return Err("DNS server port must be a number".to_owned());
    }

    Ok((value.trim_end_matches('.').to_owned(), default_port))
}

fn parse_port(value: &str) -> Result<u16, String> {
    let port = value
        .parse::<u16>()
        .map_err(|_| "DNS server port must be between 1 and 65535".to_owned())?;
    if port == 0 {
        return Err("DNS server port must be between 1 and 65535".to_owned());
    }
    Ok(port)
}

fn resolve_endpoint(host: &str, port: u16) -> Result<SocketAddr, String> {
    if let Ok(address) = host.parse::<IpAddr>() {
        return Ok(SocketAddr::new(address, port));
    }
    (host, port)
        .to_socket_addrs()
        .map_err(|error| format!("DNS server address lookup failed: {error}"))?
        .next()
        .ok_or_else(|| "DNS server address did not resolve".to_owned())
}

fn query_hickory(
    endpoint: &DnsEndpoint,
    address: SocketAddr,
    query_name: &str,
    timeout: Duration,
) -> DnsServerProbeResult {
    let protocol = match endpoint.protocol {
        DnsProtocol::Udp => ProtocolConfig::Udp,
        DnsProtocol::Tcp => ProtocolConfig::Tcp,
        DnsProtocol::Dot => ProtocolConfig::Tls {
            server_name: Arc::from(endpoint.host.as_str()),
        },
        DnsProtocol::Doh2 => ProtocolConfig::Https {
            server_name: Arc::from(endpoint.host.as_str()),
            path: Arc::from(endpoint.path.as_str()),
        },
        DnsProtocol::Doh3 => ProtocolConfig::H3 {
            server_name: Arc::from(endpoint.host.as_str()),
            path: Arc::from(endpoint.path.as_str()),
            disable_grease: false,
        },
        DnsProtocol::Doq => ProtocolConfig::Quic {
            server_name: Arc::from(endpoint.host.as_str()),
        },
        DnsProtocol::Doh | DnsProtocol::DnsCrypt => {
            return DnsServerProbeResult::failed_for(
                "error",
                endpoint.protocol,
                None,
                "DNS endpoint candidate was not resolved to a concrete transport",
            );
        }
    };
    let mut connection = ConnectionConfig::new(protocol);
    connection.port = endpoint.port;
    let name_server = NameServerConfig::new(address.ip(), true, vec![connection]);
    let config = ResolverConfig::from_name_servers(vec![name_server]);
    let mut options = ResolverOpts::default();
    options.timeout = timeout;
    options.attempts = 1;
    options.num_concurrent_reqs = 1;
    options.cache_size = 0;
    options.try_tcp_on_error = false;
    options.use_hosts_file = ResolveHosts::Never;

    let resolver_builder =
        TokioResolver::builder_with_config(config, TokioRuntimeProvider::default())
            .with_options(options);
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            return DnsServerProbeResult::failed_for(
                "error",
                endpoint.protocol,
                Some(address.to_string()),
                format!("Could not start DNS probe runtime: {error}"),
            )
        }
    };

    let query = format!("{}.", query_name.trim().trim_end_matches('.'));
    let probe = runtime.block_on(async move {
        let resolver = resolver_builder
            .build()
            .map_err(|error| format!("Could not configure DNS probe: {error}"))?;
        let start = Instant::now();
        let result = tokio::time::timeout(timeout, resolver.lookup(query, RecordType::A)).await;
        Ok::<_, String>((start.elapsed().as_secs_f64() * 1000.0, result))
    });
    let (latency_ms, result) = match probe {
        Ok(result) => result,
        Err(error) => {
            return DnsServerProbeResult::failed_for(
                "error",
                endpoint.protocol,
                Some(address.to_string()),
                error,
            )
        }
    };
    match result {
        Ok(Ok(lookup)) => DnsServerProbeResult::response(
            endpoint.protocol,
            Some(address.to_string()),
            latency_ms,
            0,
            lookup.answers().len(),
            None,
        ),
        Ok(Err(error)) => {
            let details = error.to_string();
            let lowered = details.to_ascii_lowercase();
            if lowered.contains("nxdomain")
                || lowered.contains("no records found")
                || lowered.contains("norecordsfound")
            {
                let code = if lowered.contains("nxdomain") { 3 } else { 0 };
                DnsServerProbeResult::response(
                    endpoint.protocol,
                    Some(address.to_string()),
                    latency_ms,
                    code,
                    0,
                    Some(format!("DNS server replied without an A record: {details}")),
                )
            } else {
                DnsServerProbeResult::failed_for(
                    "error",
                    endpoint.protocol,
                    Some(address.to_string()),
                    format!("DNS query failed: {details}"),
                )
            }
        }
        Err(_) => DnsServerProbeResult::failed_for(
            "timeout",
            endpoint.protocol,
            Some(address.to_string()),
            "DNS server did not reply before timeout",
        ),
    }
}

fn query_doh_candidate(
    endpoint: &DnsEndpoint,
    address: SocketAddr,
    query_name: &str,
    timeout: Duration,
) -> DnsServerProbeResult {
    let mut h2_endpoint = endpoint.clone();
    h2_endpoint.protocol = DnsProtocol::Doh2;
    let mut h3_endpoint = endpoint.clone();
    h3_endpoint.protocol = DnsProtocol::Doh3;

    let (h2, h3) = std::thread::scope(|scope| {
        let h2_task = scope.spawn(|| query_hickory(&h2_endpoint, address, query_name, timeout));
        let h3_result = query_hickory(&h3_endpoint, address, query_name, timeout);
        let h2_result = h2_task.join().unwrap_or_else(|_| {
            DnsServerProbeResult::failed_for(
                "error",
                DnsProtocol::Doh2,
                Some(address.to_string()),
                "HTTP/2 DNS probe worker stopped",
            )
        });
        (h2_result, h3_result)
    });

    match (h2.latency, h3.latency) {
        (Some(h2_time), Some(h3_time)) if h2_time <= h3_time => h2,
        (Some(_), Some(_)) => h3,
        (Some(_), None) => h2,
        (None, Some(_)) => h3,
        (None, None) => {
            let status = if h2.status == "timeout" && h3.status == "timeout" {
                "timeout"
            } else {
                "error"
            };
            let error = format!(
                "HTTP/2: {}; HTTP/3: {}",
                h2.error.as_deref().unwrap_or("no response"),
                h3.error.as_deref().unwrap_or("no response")
            );
            DnsServerProbeResult::failed_for(
                status,
                DnsProtocol::Doh,
                Some(address.to_string()),
                error,
            )
        }
    }
}

fn query_dnscrypt(
    endpoint: &DnsEndpoint,
    query_name: &str,
    timeout: Duration,
) -> DnsServerProbeResult {
    let resolver = match dnscrypt::Resolver::from_stamp(&endpoint.source) {
        Ok(resolver) => resolver,
        Err(error) => {
            return DnsServerProbeResult::failed_for(
                "error",
                endpoint.protocol,
                None,
                format!("Invalid DNSCrypt resolver stamp: {error}"),
            )
        }
    };
    let client = dnscrypt::Client::new(vec![resolver]);
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            return DnsServerProbeResult::failed_for(
                "error",
                endpoint.protocol,
                None,
                format!("Could not start DNSCrypt probe runtime: {error}"),
            )
        }
    };

    let query = query_name.trim().trim_end_matches('.').to_owned();
    let start = Instant::now();
    let result = runtime.block_on(tokio::time::timeout(
        timeout,
        client.query(&query, dnscrypt::RecordType::A),
    ));
    let latency_ms = start.elapsed().as_secs_f64() * 1000.0;
    match result {
        Ok(Ok(response)) => {
            let response_code = response.rcode();
            let error = (response_code != 0).then(|| format!("DNS response code {response_code}"));
            DnsServerProbeResult::response(
                endpoint.protocol,
                None,
                latency_ms,
                response_code,
                response.records().count(),
                error,
            )
        }
        Ok(Err(dnscrypt::Error::ServerFailure(response_code))) => DnsServerProbeResult::response(
            endpoint.protocol,
            None,
            latency_ms,
            response_code,
            0,
            Some(format!("DNS response code {response_code}")),
        ),
        Ok(Err(error)) => DnsServerProbeResult::failed_for(
            "error",
            endpoint.protocol,
            None,
            format!("DNSCrypt query failed: {error}"),
        ),
        Err(_) => DnsServerProbeResult::failed_for(
            "timeout",
            endpoint.protocol,
            None,
            "DNSCrypt resolver did not reply before timeout",
        ),
    }
}

fn encode_query_name(name: &str) -> Result<Vec<u8>, String> {
    let name = name.trim().strip_suffix('.').unwrap_or(name.trim());
    if name.is_empty() || name.len() > 253 || !name.is_ascii() {
        return Err("Enter a valid DNS name using ASCII letters, numbers, and hyphens".to_owned());
    }

    let mut encoded = Vec::with_capacity(name.len() + 2);
    for label in name.split('.') {
        let bytes = label.as_bytes();
        if bytes.is_empty()
            || bytes.len() > 63
            || !bytes[0].is_ascii_alphanumeric()
            || !bytes[bytes.len() - 1].is_ascii_alphanumeric()
            || !bytes
                .iter()
                .all(|byte| byte.is_ascii_alphanumeric() || *byte == b'-')
        {
            return Err(
                "Enter a valid DNS name using labels with letters, numbers, and hyphens"
                    .to_owned(),
            );
        }
        encoded.push(bytes.len() as u8);
        encoded.extend_from_slice(bytes);
    }
    encoded.push(0);
    Ok(encoded)
}
