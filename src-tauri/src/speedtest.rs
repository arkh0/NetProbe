use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{HashSet, VecDeque},
    fs,
    io::{BufRead, BufReader, Read},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};
use url::{Host, Url};

const DEFAULT_PORT: u16 = 5201;
const MAX_SERVER_COUNT: usize = 5_000;
const MAX_JSON_BYTES: usize = 10 * 1024 * 1024;
const IPERF3_EXE: &[u8] = include_bytes!("../resources/iperf3/iperf3.exe");
const CYGWIN_DLL: &[u8] = include_bytes!("../resources/iperf3/cygwin1.dll");
static NEXT_RUN_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IperfServer {
    pub host: String,
    pub ports: Vec<u16>,
    #[serde(default)]
    pub provider: String,
    #[serde(default)]
    pub country: String,
    #[serde(default)]
    pub site: String,
    #[serde(default)]
    pub options: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedtestSettings {
    pub protocol: String,
    pub direction: String,
    pub duration_seconds: u8,
    pub parallel_streams: u8,
    pub udp_bitrate_mbps: u16,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SpeedtestEvent {
    run_id: String,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    direction: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    throughput_mbps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    average_mbps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    elapsed_seconds: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    download_mbps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    upload_mbps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

struct ActiveRun {
    id: String,
    cancelled: Arc<AtomicBool>,
    child: Arc<Mutex<Option<Child>>>,
    events: Arc<Mutex<VecDeque<SpeedtestEvent>>>,
    finished: Arc<AtomicBool>,
}

#[derive(Clone, Default)]
pub struct SpeedtestState(Arc<Mutex<Option<ActiveRun>>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedtestPollResult {
    events: Vec<SpeedtestEvent>,
    finished: bool,
}

#[tauri::command]
pub fn fetch_iperf_servers(source_url: String) -> Result<Vec<IperfServer>, String> {
    let url = Url::parse(&source_url).map_err(|_| "Enter a valid HTTP or HTTPS server-list URL.".to_string())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() {
        return Err("The server-list URL must use HTTP or HTTPS and cannot include credentials.".into());
    }

    let curl = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .map(|root| root.join("System32").join("curl.exe"))
        .filter(|path| path.is_file())
        .unwrap_or_else(|| PathBuf::from("curl.exe"));
    let mut command = Command::new(curl);
    command
        .args([
            "--fail",
            "--silent",
            "--show-error",
            "--location",
            "--max-redirs",
            "5",
            "--connect-timeout",
            "8",
            "--max-time",
            "20",
            "--max-filesize",
            "10485760",
            "--proto",
            "=http,https",
            "--proto-redir",
            "=http,https",
        ])
        .arg(url.as_str());
    hide_console(&mut command);
    let output = command.output().map_err(|_| "Windows could not start its built-in web client.".to_string())?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr).trim().chars().take(240).collect::<String>();
        return Err(if message.is_empty() {
            "Could not load the iPerf server list. Check the URL and try again.".into()
        } else {
            format!("Could not load the iPerf server list: {message}")
        });
    }
    if output.stdout.len() > MAX_JSON_BYTES {
        return Err("The iPerf server list is larger than 10 MB.".into());
    }

    let value: Value = serde_json::from_slice(&output.stdout)
        .map_err(|_| "The server-list URL did not return valid JSON.".to_string())?;
    let rows = value.as_array()
        .or_else(|| value.get("servers").and_then(Value::as_array))
        .or_else(|| value.get("data").and_then(Value::as_array))
        .ok_or_else(|| "The JSON server list must contain an array of servers.".to_string())?;

    let mut seen = HashSet::new();
    let mut servers = Vec::new();
    for row in rows.iter().take(MAX_SERVER_COUNT) {
        let Some(host) = field(row, &["IP/HOST", "IP", "HOST", "ADDRESS"]).and_then(value_text) else {
            continue;
        };
        let host = host.trim().trim_matches(['[', ']']).trim_end_matches('.').to_string();
        if !valid_host(&host) {
            continue;
        }
        let ports = field(row, &["PORT", "PORTS"])
            .map(parse_ports)
            .filter(|ports| !ports.is_empty())
            .unwrap_or_else(|| vec![DEFAULT_PORT]);
        let key = format!("{}:{}", host.to_ascii_lowercase(), ports.iter().map(u16::to_string).collect::<Vec<_>>().join(","));
        if !seen.insert(key) {
            continue;
        }
        servers.push(IperfServer {
            host,
            ports,
            provider: field(row, &["PROVIDER", "ISP"]).and_then(value_text).unwrap_or_default(),
            country: field(row, &["COUNTRY", "LOCATION"]).and_then(value_text).unwrap_or_default(),
            site: field(row, &["SITE", "CITY", "NAME"]).and_then(value_text).unwrap_or_default(),
            options: field(row, &["OPTIONS", "FLAGS"]).and_then(value_text).unwrap_or_default(),
        });
    }
    if servers.is_empty() {
        return Err("No usable iPerf servers were found in this JSON list.".into());
    }
    Ok(servers)
}

#[tauri::command]
pub fn start_iperf_test(
    app: AppHandle,
    state: State<'_, SpeedtestState>,
    server: IperfServer,
    settings: SpeedtestSettings,
) -> Result<String, String> {
    if !valid_host(&server.host) {
        return Err("The selected server has an invalid host name.".into());
    }
    if server.ports.is_empty() || server.ports.iter().any(|port| *port == 0) {
        return Err("The selected server has no valid iPerf port.".into());
    }
    validate_settings(&settings)?;
    let executable = ensure_iperf_client(&app)?;
    let id = format!(
        "{}-{}",
        SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis(),
        NEXT_RUN_ID.fetch_add(1, Ordering::Relaxed)
    );
    let active = ActiveRun {
        id: id.clone(),
        cancelled: Arc::new(AtomicBool::new(false)),
        child: Arc::new(Mutex::new(None)),
        events: Arc::new(Mutex::new(VecDeque::new())),
        finished: Arc::new(AtomicBool::new(false)),
    };
    {
        let mut current = state.0.lock().map_err(|_| "The speed test is busy.".to_string())?;
        if current.as_ref().is_some_and(|run| !run.finished.load(Ordering::Relaxed)) {
            return Err("A speed test is already running. Stop it before starting another.".into());
        }
        *current = Some(ActiveRun {
            id: active.id.clone(),
            cancelled: active.cancelled.clone(),
            child: active.child.clone(),
            events: active.events.clone(),
            finished: active.finished.clone(),
        });
    }

    let app_for_worker = app.clone();
    let id_for_worker = id.clone();
    let cancelled = active.cancelled;
    let child = active.child;
    let events = active.events;
    let finished = active.finished;
    thread::spawn(move || {
        let result = run_test(&app_for_worker, &events, &id_for_worker, &executable, &server, &settings, cancelled.clone(), child);
        if let Err(error) = result {
            let status = if cancelled.load(Ordering::Relaxed) { "cancelled" } else { "error" };
            emit(&app_for_worker, &events, SpeedtestEvent {
                run_id: id_for_worker.clone(),
                status: status.into(),
                direction: None,
                throughput_mbps: None,
                average_mbps: None,
                elapsed_seconds: None,
                download_mbps: None,
                upload_mbps: None,
                message: Some(if status == "cancelled" { "Test stopped".into() } else { error }),
            });
        }
        finished.store(true, Ordering::Release);
    });
    Ok(id)
}

#[tauri::command]
pub fn poll_iperf_test(state: State<'_, SpeedtestState>, run_id: String) -> Result<SpeedtestPollResult, String> {
    let current = state.0.lock().map_err(|_| "The speed test is busy.".to_string())?;
    let Some(run) = current.as_ref().filter(|run| run.id == run_id) else {
        return Ok(SpeedtestPollResult { events: Vec::new(), finished: true });
    };
    let mut queue = run.events.lock().map_err(|_| "Could not read speed-test progress.".to_string())?;
    Ok(SpeedtestPollResult {
        events: queue.drain(..).collect(),
        finished: run.finished.load(Ordering::Acquire),
    })
}

#[tauri::command]
pub fn stop_iperf_test(state: State<'_, SpeedtestState>) -> Result<(), String> {
    let current = state.0.lock().map_err(|_| "The speed test is busy.".to_string())?;
    if let Some(run) = current.as_ref() {
        run.cancelled.store(true, Ordering::Relaxed);
        if let Ok(mut child) = run.child.lock() {
            if let Some(process) = child.as_mut() {
                let _ = process.kill();
            }
        }
    }
    Ok(())
}

fn run_test(
    app: &AppHandle,
    events: &Arc<Mutex<VecDeque<SpeedtestEvent>>>,
    run_id: &str,
    executable: &PathBuf,
    server: &IperfServer,
    settings: &SpeedtestSettings,
    cancelled: Arc<AtomicBool>,
    child: Arc<Mutex<Option<Child>>>,
) -> Result<(), String> {
    let directions: Vec<&str> = match settings.direction.as_str() {
        "upload" => vec!["upload"],
        "download" => vec!["download"],
        _ => vec!["download", "upload"],
    };
    let total_duration = f64::from(settings.duration_seconds) * directions.len() as f64;
    let mut elapsed_offset = 0.0;
    let mut upload_average = None;
    let mut download_average = None;

    emit(app, events, SpeedtestEvent {
        run_id: run_id.into(),
        status: "running".into(),
        direction: directions.first().map(|value| (*value).into()),
        throughput_mbps: None,
        average_mbps: None,
        elapsed_seconds: Some(0.0),
        download_mbps: None,
        upload_mbps: None,
        message: Some("Connecting to the selected iPerf3 server".into()),
    });

    for direction in directions {
        if cancelled.load(Ordering::Relaxed) {
            return Err("Test stopped".into());
        }
        emit(app, events, SpeedtestEvent {
            run_id: run_id.into(),
            status: "phase".into(),
            direction: Some(direction.into()),
            throughput_mbps: None,
            average_mbps: None,
            elapsed_seconds: Some(elapsed_offset),
            download_mbps: None,
            upload_mbps: None,
            message: Some(format!("{} test in progress", title_case(direction))),
        });

        let mut result = None;
        let mut last_error = "The server did not accept an iPerf3 test on its advertised ports.".to_string();
        for port in &server.ports {
            if cancelled.load(Ordering::Relaxed) {
                return Err("Test stopped".into());
            }
            match run_direction(
                app,
                events,
                run_id,
                executable,
                server,
                *port,
                settings,
                direction,
                elapsed_offset,
                total_duration,
                cancelled.clone(),
                child.clone(),
            ) {
                Ok(average) => {
                    result = Some(average);
                    break;
                }
                Err(error) => last_error = error,
            }
        }
        let average = result.ok_or(last_error)?;
        if direction == "download" {
            download_average = Some(average);
        } else {
            upload_average = Some(average);
        }
        elapsed_offset += f64::from(settings.duration_seconds);
    }

    if cancelled.load(Ordering::Relaxed) {
        return Err("Test stopped".into());
    }
    emit(app, events, SpeedtestEvent {
        run_id: run_id.into(),
        status: "completed".into(),
        direction: None,
        throughput_mbps: None,
        average_mbps: None,
        elapsed_seconds: Some(total_duration),
        download_mbps: download_average,
        upload_mbps: upload_average,
        message: Some("Test complete".into()),
    });
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn run_direction(
    app: &AppHandle,
    events: &Arc<Mutex<VecDeque<SpeedtestEvent>>>,
    run_id: &str,
    executable: &PathBuf,
    server: &IperfServer,
    port: u16,
    settings: &SpeedtestSettings,
    direction: &str,
    elapsed_offset: f64,
    total_duration: f64,
    cancelled: Arc<AtomicBool>,
    child_slot: Arc<Mutex<Option<Child>>>,
) -> Result<f64, String> {
    let mut command = Command::new(executable);
    command
        .arg("--client")
        .arg(&server.host)
        .arg("--port")
        .arg(port.to_string())
        .arg("--time")
        .arg(settings.duration_seconds.to_string())
        .arg("--parallel")
        .arg(settings.parallel_streams.to_string())
        .arg("--interval")
        .arg("0.125")
        .arg("--connect-timeout")
        .arg("5000")
        .arg("--json-stream")
        .arg("--json-stream-full-output")
        .arg("--forceflush")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if direction == "download" {
        command.arg("--reverse");
    }
    if settings.protocol == "udp" {
        command
            .arg("--udp")
            .arg("--bitrate")
            .arg(format!("{}M", settings.udp_bitrate_mbps));
    }
    hide_console(&mut command);

    let mut process = command.spawn().map_err(|_| "Could not start the bundled iPerf3 client.".to_string())?;
    let stdout = process.stdout.take().ok_or_else(|| "Could not read iPerf3 output.".to_string())?;
    let stderr = process.stderr.take();
    {
        let mut slot = child_slot.lock().map_err(|_| "Could not control the iPerf3 process.".to_string())?;
        *slot = Some(process);
    }
    let stderr_reader = stderr.map(|mut stream| thread::spawn(move || {
        let mut text = String::new();
        let _ = stream.read_to_string(&mut text);
        text
    }));
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    let mut interval_total = 0.0;
    let mut interval_count = 0_u32;
    let mut last_elapsed = 0.0;
    let mut reported_average = None;
    let mut json_error = None;

    loop {
        line.clear();
        let read = reader.read_line(&mut line).map_err(|_| "Could not read iPerf3 results.".to_string())?;
        if read == 0 {
            break;
        }
        let Ok(value) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        let event_name = value.get("event").and_then(Value::as_str).unwrap_or_default().to_ascii_lowercase();
        if event_name.contains("error") {
            json_error = value.get("data").and_then(Value::as_str).map(str::to_string);
        }
        if let Some(average) = extract_average_mbps(&value, direction) {
            if event_name == "end" || value.get("end").is_some() {
                reported_average = Some(average);
            }
        }
        if let Some(mbps) = extract_interval_mbps(&value, direction) {
            interval_count += 1;
            interval_total += mbps;
            let phase_elapsed = extract_elapsed(&value).unwrap_or(f64::from(interval_count));
            last_elapsed = phase_elapsed;
            let overall_elapsed = (elapsed_offset + phase_elapsed).min(total_duration);
            emit(app, events, SpeedtestEvent {
                run_id: run_id.into(),
                status: "interval".into(),
                direction: Some(direction.into()),
                throughput_mbps: Some(mbps),
                average_mbps: None,
                elapsed_seconds: Some(overall_elapsed),
                download_mbps: None,
                upload_mbps: None,
                message: None,
            });
        }
    }

    let status = {
        let mut slot = child_slot.lock().map_err(|_| "Could not control the iPerf3 process.".to_string())?;
        match slot.as_mut() {
            Some(process) => process.wait().map_err(|_| "Could not wait for iPerf3 to finish.".to_string())?,
            None => return Err("The iPerf3 process ended unexpectedly.".into()),
        }
    };
    if let Ok(mut slot) = child_slot.lock() {
        *slot = None;
    }
    let stderr_text = stderr_reader.and_then(|reader| reader.join().ok()).unwrap_or_default();
    if cancelled.load(Ordering::Relaxed) {
        return Err("Test stopped".into());
    }
    if !status.success() {
        let detail = json_error.or_else(|| {
            let text = stderr_text.trim();
            (!text.is_empty()).then(|| text.chars().take(240).collect())
        });
        return Err(detail.unwrap_or_else(|| format!("iPerf3 could not connect to {} on port {port}.", server.host)));
    }

    let average = reported_average.or_else(|| {
        (interval_count > 0).then_some(interval_total / f64::from(interval_count))
    }).ok_or_else(|| "The server ended the test without returning throughput data.".to_string())?;
    emit(app, events, SpeedtestEvent {
        run_id: run_id.into(),
        status: "phase-complete".into(),
        direction: Some(direction.into()),
        throughput_mbps: None,
        average_mbps: Some(average),
        elapsed_seconds: Some((elapsed_offset + f64::from(settings.duration_seconds)).min(total_duration).max(last_elapsed + elapsed_offset)),
        download_mbps: None,
        upload_mbps: None,
        message: Some(format!("{} average: {:.2} Mbps", title_case(direction), average)),
    });
    Ok(average)
}

fn emit(app: &AppHandle, events: &Arc<Mutex<VecDeque<SpeedtestEvent>>>, event: SpeedtestEvent) {
    if let Ok(mut queue) = events.lock() {
        queue.push_back(event.clone());
    }
    let _ = app.emit("speedtest-update", event);
}

fn extract_interval_mbps(value: &Value, direction: &str) -> Option<f64> {
    let event = value.get("event").and_then(Value::as_str).unwrap_or_default().to_ascii_lowercase();
    if !(event.contains("interval") || value.get("interval").is_some()) {
        return None;
    }
    let data = value.get("data").unwrap_or(value);
    let preferred = if direction == "download" { "sum_received" } else { "sum_sent" };
    let paths = [
        format!("interval.{preferred}.bits_per_second"),
        format!("interval.sum.bits_per_second"),
        format!("{preferred}.bits_per_second"),
        "sum.bits_per_second".to_string(),
        "interval.streams.0.bits_per_second".to_string(),
        "streams.0.bits_per_second".to_string(),
    ];
    paths.iter().find_map(|path| data.pointer(&format!("/{}", path.replace('.', "/"))).and_then(Value::as_f64)).map(|bps| bps / 1_000_000.0)
}

fn extract_average_mbps(value: &Value, direction: &str) -> Option<f64> {
    let data = value.get("data").unwrap_or(value);
    let preferred = if direction == "download" { "sum_received" } else { "sum_sent" };
    let paths = [
        format!("end.{preferred}.bits_per_second"),
        format!("end.sum.bits_per_second"),
        format!("{preferred}.bits_per_second"),
        "sum.bits_per_second".to_string(),
    ];
    paths.iter().find_map(|path| data.pointer(&format!("/{}", path.replace('.', "/"))).and_then(Value::as_f64)).map(|bps| bps / 1_000_000.0)
}

fn extract_elapsed(value: &Value) -> Option<f64> {
    let data = value.get("data").unwrap_or(value);
    ["interval.sum.end", "interval.streams.0.end", "sum.end", "streams.0.end"]
        .iter()
        .find_map(|path| data.pointer(&format!("/{}", path.replace('.', "/"))).and_then(Value::as_f64))
}

fn validate_settings(settings: &SpeedtestSettings) -> Result<(), String> {
    if !matches!(settings.protocol.as_str(), "tcp" | "udp") {
        return Err("Choose TCP or UDP for the test.".into());
    }
    if !matches!(settings.direction.as_str(), "both" | "download" | "upload") {
        return Err("Choose upload, download, or both directions.".into());
    }
    if !(3..=60).contains(&settings.duration_seconds) {
        return Err("Test duration must be between 3 and 60 seconds per direction.".into());
    }
    if !(1..=16).contains(&settings.parallel_streams) {
        return Err("Parallel streams must be between 1 and 16.".into());
    }
    if !(1..=1000).contains(&settings.udp_bitrate_mbps) {
        return Err("UDP target rate must be between 1 and 1000 Mbps.".into());
    }
    Ok(())
}

fn ensure_iperf_client(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app.path().app_local_data_dir().map_err(|_| "Could not locate the app data folder.".to_string())?.join("iperf3-3.22.1");
    fs::create_dir_all(&directory).map_err(|_| "Could not prepare the iPerf3 client.".to_string())?;
    let executable = directory.join("iperf3.exe");
    let runtime = directory.join("cygwin1.dll");
    write_if_changed(&executable, IPERF3_EXE)?;
    write_if_changed(&runtime, CYGWIN_DLL)?;
    Ok(executable)
}

fn write_if_changed(path: &PathBuf, contents: &[u8]) -> Result<(), String> {
    if fs::read(path).map(|existing| existing == contents).unwrap_or(false) {
        return Ok(());
    }
    fs::write(path, contents).map_err(|_| "Could not install the bundled iPerf3 client.".to_string())
}

fn field<'a>(row: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    row.as_object()?.iter().find_map(|(name, value)| {
        keys.iter().any(|key| name.eq_ignore_ascii_case(key)).then_some(value)
    })
}

fn value_text(value: &Value) -> Option<String> {
    value.as_str().map(str::to_string).or_else(|| value.as_i64().map(|n| n.to_string()))
}

fn parse_ports(value: &Value) -> Vec<u16> {
    let Some(text) = value_text(value) else { return Vec::new() };
    let mut ports = Vec::new();
    for item in text.split([',', ';', ' ']).filter(|item| !item.is_empty()) {
        if let Some((start, end)) = item.split_once('-') {
            if let (Ok(start), Ok(end)) = (start.parse::<u16>(), end.parse::<u16>()) {
                if start <= end && end - start <= 32 {
                    ports.extend(start..=end);
                }
            }
        } else if let Ok(port) = item.parse::<u16>() {
            ports.push(port);
        }
        if ports.len() >= 32 {
            break;
        }
    }
    ports.sort_unstable();
    ports.dedup();
    ports.truncate(32);
    ports
}

fn valid_host(host: &str) -> bool {
    if host.is_empty() || host.len() > 253 || host.starts_with('-') || host.chars().any(char::is_whitespace) {
        return false;
    }
    Host::parse(host).is_ok()
}

fn title_case(value: &str) -> &'static str {
    if value == "download" { "Download" } else { "Upload" }
}

fn hide_console(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}
