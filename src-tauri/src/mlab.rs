use futures_util::{stream::SplitSink, FutureExt, SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::VecDeque,
    panic::AssertUnwindSafe,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::State;
use tokio::{sync::mpsc, time::Instant};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{
        client::IntoClientRequest,
        http::header::{HeaderValue, SEC_WEBSOCKET_PROTOCOL, USER_AGENT},
        protocol::Message,
    },
    MaybeTlsStream, WebSocketStream,
};
use url::Url;

const LOCATE_URL: &str = "https://locate.measurementlab.net/v2/nearest/ndt/ndt7";
const NDT7_SUBPROTOCOL: &str = "net.measurementlab.ndt.v7";
const MAX_PHASE_DURATION_SECONDS: u64 = 10;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
const DATA_CHUNK_BYTES: usize = 8 * 1024;
const UPLOAD_BATCH_CHUNKS: usize = 32;
static NEXT_RUN_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MlabServerSummary {
    id: String,
    host: String,
    city: Option<String>,
    country: Option<String>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MlabTestSettings {
    direction: String,
    duration_seconds: u64,
}

#[derive(Clone)]
struct MlabServer {
    summary: MlabServerSummary,
    download_url: String,
    upload_url: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MlabEvent {
    run_id: String,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    direction: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    throughput_mbps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    elapsed_seconds: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    download_mbps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    upload_mbps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MlabPollResult {
    events: Vec<MlabEvent>,
    finished: bool,
}

struct ActiveRun {
    id: String,
    cancelled: Arc<AtomicBool>,
    finished: Arc<AtomicBool>,
    events: Arc<Mutex<VecDeque<MlabEvent>>>,
}

#[derive(Default)]
struct MlabInner {
    servers: Vec<MlabServer>,
    server: Option<MlabServer>,
    run: Option<ActiveRun>,
}

#[derive(Clone, Default)]
pub struct MlabState(Arc<Mutex<MlabInner>>);

#[tauri::command]
pub async fn locate_mlab_servers(state: State<'_, MlabState>) -> Result<Vec<MlabServerSummary>, String> {
    let client = reqwest::Client::builder()
        .user_agent("NetProbe/1.0")
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| "Could not prepare the M-Lab server lookup.".to_string())?;
    let response = client
        .get(LOCATE_URL)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| format!("Could not find an M-Lab server: {error}"))?;
    let payload = response
        .json::<Value>()
        .await
        .map_err(|_| "M-Lab returned an invalid server list.".to_string())?;
    let results = payload
        .get("results")
        .or_else(|| payload.get("result"))
        .and_then(Value::as_array)
        .ok_or_else(|| "M-Lab did not return any nearby NDT7 servers.".to_string())?;
    let servers = results.iter().enumerate().filter_map(|(index, value)| parse_server(value, index)).collect::<Vec<_>>();
    if servers.is_empty() {
        return Err("M-Lab did not return a usable secure NDT7 server.".into());
    }

    let mut inner = state.0.lock().map_err(|_| "The M-Lab tester is busy.".to_string())?;
    if inner.run.as_ref().is_some_and(|run| !run.finished.load(Ordering::Relaxed)) {
        return Err("Stop the active M-Lab test before locating another server.".into());
    }
    inner.server = servers.first().cloned();
    inner.servers = servers.clone();
    Ok(servers.into_iter().map(|server| server.summary).collect())
}

#[tauri::command]
pub fn select_mlab_server(state: State<'_, MlabState>, server_id: String) -> Result<MlabServerSummary, String> {
    let mut inner = state.0.lock().map_err(|_| "The M-Lab tester is busy.".to_string())?;
    if inner.run.as_ref().is_some_and(|run| !run.finished.load(Ordering::Relaxed)) {
        return Err("Stop the active M-Lab test before changing servers.".into());
    }
    let server = inner.servers.iter().find(|server| server.summary.id == server_id).cloned()
        .ok_or_else(|| "That M-Lab server is no longer available. Find servers again.".to_string())?;
    inner.server = Some(server.clone());
    Ok(server.summary)
}

#[tauri::command]
pub fn start_mlab_test(state: State<'_, MlabState>, settings: MlabTestSettings) -> Result<String, String> {
    if !matches!(settings.direction.as_str(), "both" | "download" | "upload") {
        return Err("Choose download, upload, or both directions.".into());
    }
    if !(1..=MAX_PHASE_DURATION_SECONDS).contains(&settings.duration_seconds) {
        return Err("NDT7 runs each direction for at most 10 seconds.".into());
    }
    let server = {
        let inner = state.0.lock().map_err(|_| "The M-Lab tester is busy.".to_string())?;
        if inner.run.as_ref().is_some_and(|run| !run.finished.load(Ordering::Relaxed)) {
            return Err("An M-Lab test is already running.".into());
        }
        inner.server.clone().ok_or_else(|| "Find a nearby M-Lab server before starting.".to_string())?
    };
    let run_id = format!(
        "mlab-{}-{}",
        SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis(),
        NEXT_RUN_ID.fetch_add(1, Ordering::Relaxed)
    );
    let active = ActiveRun {
        id: run_id.clone(),
        cancelled: Arc::new(AtomicBool::new(false)),
        finished: Arc::new(AtomicBool::new(false)),
        events: Arc::new(Mutex::new(VecDeque::new())),
    };
    {
        let mut inner = state.0.lock().map_err(|_| "The M-Lab tester is busy.".to_string())?;
        if inner.run.as_ref().is_some_and(|run| !run.finished.load(Ordering::Relaxed)) {
            return Err("An M-Lab test is already running.".into());
        }
        inner.run = Some(ActiveRun {
            id: active.id.clone(),
            cancelled: active.cancelled.clone(),
            finished: active.finished.clone(),
            events: active.events.clone(),
        });
    }

    let cancelled = active.cancelled;
    let finished = active.finished;
    let events = active.events;
    let worker_id = run_id.clone();
    tauri::async_runtime::spawn(async move {
        let result = AssertUnwindSafe(run_test(&server, &worker_id, &settings, cancelled.clone(), events.clone()))
            .catch_unwind()
            .await;
        let error = match result {
            Ok(result) => result.err(),
            Err(payload) => Some(
                payload.downcast_ref::<&str>().map(|message| (*message).to_string())
                    .or_else(|| payload.downcast_ref::<String>().cloned())
                    .unwrap_or_else(|| "The M-Lab test stopped unexpectedly.".to_string()),
            ),
        };
        if let Some(error) = error {
            let is_cancelled = cancelled.load(Ordering::Relaxed);
            emit(&events, MlabEvent {
                run_id: worker_id,
                status: if is_cancelled { "cancelled" } else { "error" }.into(),
                direction: None,
                throughput_mbps: None,
                elapsed_seconds: None,
                download_mbps: None,
                upload_mbps: None,
                message: Some(if is_cancelled { "Test stopped".into() } else { error }),
            });
        }
        finished.store(true, Ordering::Release);
    });
    Ok(run_id)
}

#[tauri::command]
pub fn poll_mlab_test(state: State<'_, MlabState>, run_id: String) -> Result<MlabPollResult, String> {
    let inner = state.0.lock().map_err(|_| "The M-Lab tester is busy.".to_string())?;
    let Some(run) = inner.run.as_ref().filter(|run| run.id == run_id) else {
        return Ok(MlabPollResult { events: Vec::new(), finished: true });
    };
    let mut queue = run.events.lock().map_err(|_| "Could not read M-Lab test progress.".to_string())?;
    Ok(MlabPollResult {
        events: queue.drain(..).collect(),
        finished: run.finished.load(Ordering::Acquire),
    })
}

#[tauri::command]
pub fn stop_mlab_test(state: State<'_, MlabState>) -> Result<(), String> {
    let inner = state.0.lock().map_err(|_| "The M-Lab tester is busy.".to_string())?;
    if let Some(run) = inner.run.as_ref() {
        run.cancelled.store(true, Ordering::Release);
    }
    Ok(())
}

fn parse_server(value: &Value, index: usize) -> Option<MlabServer> {
    let urls = value.get("urls")?.as_object()?;
    let download_url = urls.values().filter_map(Value::as_str).find(|url| is_ndt_url(url, "download"))?;
    let upload_url = urls.values().filter_map(Value::as_str).find(|url| is_ndt_url(url, "upload"))?;
    let host = value
        .get("machine")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .or_else(|| Url::parse(download_url).ok()?.host_str().map(str::to_owned))?;
    let location = value.get("location");
    Some(MlabServer {
        summary: MlabServerSummary {
            id: format!("{host}-{index}"),
            host,
            city: location.and_then(|value| value.get("city")).and_then(Value::as_str).map(str::to_owned),
            country: location.and_then(|value| value.get("country")).and_then(Value::as_str).map(str::to_owned),
        },
        download_url: download_url.to_owned(),
        upload_url: upload_url.to_owned(),
    })
}

fn is_ndt_url(value: &str, direction: &str) -> bool {
    Url::parse(value)
        .ok()
        .is_some_and(|url| url.scheme() == "wss" && url.path().ends_with(&format!("/ndt/v7/{direction}")))
}

async fn run_test(
    server: &MlabServer,
    run_id: &str,
    settings: &MlabTestSettings,
    cancelled: Arc<AtomicBool>,
    events: Arc<Mutex<VecDeque<MlabEvent>>>,
) -> Result<(), String> {
    emit(&events, MlabEvent {
        run_id: run_id.into(),
        status: "connecting".into(),
        direction: None,
        throughput_mbps: None,
        elapsed_seconds: Some(0.0),
        download_mbps: None,
        upload_mbps: None,
        message: Some("Connecting to the nearest M-Lab NDT7 server".into()),
    });

    let phase_duration = Duration::from_secs(settings.duration_seconds);
    let directions: &[&str] = match settings.direction.as_str() {
        "download" => &["download"],
        "upload" => &["upload"],
        _ => &["download", "upload"],
    };
    let total_duration = phase_duration.as_secs_f64() * directions.len() as f64;
    let mut elapsed_offset = 0.0;
    let mut download = None;
    let mut upload = None;
    for direction in directions {
        if cancelled.load(Ordering::Acquire) {
            return Err("Test stopped".into());
        }
        let url = if *direction == "download" { &server.download_url } else { &server.upload_url };
        let phase_timeout = CONNECT_TIMEOUT + phase_duration + Duration::from_secs(2);
        let average = tokio::time::timeout(
            phase_timeout,
            run_phase(url, direction, run_id, elapsed_offset, phase_duration, cancelled.clone(), events.clone()),
        )
        .await
        .map_err(|_| format!("The M-Lab {} phase timed out. Try another server.", title_case(direction)))??;
        if *direction == "download" { download = Some(average); } else { upload = Some(average); }
        elapsed_offset += phase_duration.as_secs_f64();
    }
    if cancelled.load(Ordering::Acquire) {
        return Err("Test stopped".into());
    }
    emit(&events, MlabEvent {
        run_id: run_id.into(),
        status: "completed".into(),
        direction: None,
        throughput_mbps: None,
        elapsed_seconds: Some(total_duration),
        download_mbps: download,
        upload_mbps: upload,
        message: Some("NDT7 test complete".into()),
    });
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn run_phase(
    url: &str,
    direction: &str,
    run_id: &str,
    elapsed_offset: f64,
    phase_duration: Duration,
    cancelled: Arc<AtomicBool>,
    events: Arc<Mutex<VecDeque<MlabEvent>>>,
) -> Result<f64, String> {
    if cancelled.load(Ordering::Acquire) {
        return Err("Test stopped".into());
    }
    emit(&events, MlabEvent {
        run_id: run_id.into(),
        status: "phase".into(),
        direction: Some(direction.into()),
        throughput_mbps: None,
        elapsed_seconds: Some(elapsed_offset),
        download_mbps: None,
        upload_mbps: None,
        message: Some(format!("{} phase · connecting", title_case(direction))),
    });

    let mut request = url
        .into_client_request()
        .map_err(|_| "M-Lab returned an invalid NDT7 WebSocket URL.".to_string())?;
    request.headers_mut().insert(SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_static(NDT7_SUBPROTOCOL));
    request.headers_mut().insert(USER_AGENT, HeaderValue::from_static("NetProbe/1.0"));
    let (socket, _) = tokio::time::timeout(CONNECT_TIMEOUT, connect_async(request))
        .await
        .map_err(|_| format!("Timed out connecting to M-Lab for the {} phase.", title_case(direction)))?
        .map_err(|error| format!("Could not connect to M-Lab for the {} phase: {error}", title_case(direction)))?;

    let phase_started = Instant::now();
    let phase_deadline = phase_started + phase_duration;
    let (sink, stream) = socket.split();
    let sent_bytes = Arc::new(AtomicU64::new(0));
    let received_bytes = Arc::new(AtomicU64::new(0));
    let server_measurement = Arc::new(Mutex::new(None::<(u64, f64, f64)>));
    let reader_closed = Arc::new(AtomicBool::new(false));
    let reader_failure = Arc::new(Mutex::new(None::<String>));
    let sender_bytes = sent_bytes.clone();
    let sender_cancelled = cancelled.clone();
    let sender_stop = Arc::new(AtomicBool::new(false));
    let sender_stop_task = sender_stop.clone();
    let (pong_tx, pong_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let direction_upload = direction == "upload";
    let reader_received = received_bytes.clone();
    let reader_measurement = server_measurement.clone();
    let reader_closed_flag = reader_closed.clone();
    let reader_failure_message = reader_failure.clone();
    let reader_pong_tx = pong_tx.clone();
    let reader_direction = direction.to_owned();
    let reader = tauri::async_runtime::spawn(async move {
        let mut stream = stream;
        while let Some(message) = stream.next().await {
            match message {
                Ok(Message::Binary(data)) if !direction_upload => {
                    reader_received.fetch_add(data.len() as u64, Ordering::Relaxed);
                }
                Ok(Message::Text(text)) => {
                    if let Ok(value) = serde_json::from_str::<Value>(text.as_str()) {
                        if let Some(measurement) = parse_server_measurement(&value) {
                            if let Ok(mut latest) = reader_measurement.lock() {
                                *latest = Some(measurement);
                            }
                        }
                    }
                }
                Ok(Message::Ping(payload)) => {
                    let _ = reader_pong_tx.send(payload.to_vec());
                }
                Ok(Message::Close(_)) => break,
                Ok(_) => {}
                Err(error) => {
                    if let Ok(mut failure) = reader_failure_message.lock() {
                        *failure = Some(format!("M-Lab ended the {} phase unexpectedly: {error}", title_case(&reader_direction)));
                    }
                    break;
                }
            }
            tokio::task::yield_now().await;
        }
        reader_closed_flag.store(true, Ordering::Release);
    });
    let mut sender = tauri::async_runtime::spawn(async move {
        send_messages(
            sink,
            direction_upload,
            phase_duration,
            sender_bytes,
            sender_cancelled,
            sender_stop_task,
            pong_rx,
        )
        .await
        .map_err(|error| format!("M-Lab WebSocket send failed: {error}"))
    });

    emit(&events, MlabEvent {
        run_id: run_id.into(),
        status: "phase".into(),
        direction: Some(direction.into()),
        throughput_mbps: None,
        elapsed_seconds: Some(elapsed_offset),
        download_mbps: None,
        upload_mbps: None,
        message: Some(format!("{} phase running", title_case(direction))),
    });

    let mut last_sample_bytes = 0_u64;
    let mut last_sample = Instant::now();
    let sample_interval = Duration::from_millis(125);
    let mut sample_timer = tokio::time::interval_at(phase_started + sample_interval, sample_interval);
    sample_timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut failure = None;
    let mut closed = false;

    while Instant::now() < phase_deadline && !closed {
        if cancelled.load(Ordering::Acquire) {
            failure = Some("Test stopped".to_string());
            break;
        }
        if reader_closed.load(Ordering::Acquire) {
            break;
        }
        tokio::select! {
            biased;
            _ = sample_timer.tick() => {
                let now = Instant::now();
                let duration = now.duration_since(last_sample).as_secs_f64().max(0.001);
                let bytes = if direction == "download" {
                    received_bytes.load(Ordering::Relaxed)
                } else {
                    server_measurement.lock().ok().and_then(|value| value.map(|item| item.0))
                        .unwrap_or_else(|| sent_bytes.load(Ordering::Relaxed))
                };
                let rate = bytes.saturating_sub(last_sample_bytes) as f64 * 8.0 / duration / 1_000_000.0;
                emit(&events, MlabEvent {
                    run_id: run_id.into(),
                    status: "interval".into(),
                    direction: Some(direction.into()),
                    throughput_mbps: Some(rate),
                    elapsed_seconds: Some(elapsed_offset + phase_started.elapsed().as_secs_f64()),
                    download_mbps: None,
                    upload_mbps: None,
                    message: None,
                });
                last_sample_bytes = bytes;
                last_sample = now;
            }
            _ = tokio::time::sleep_until(phase_deadline) => closed = true,
            _ = tokio::time::sleep(Duration::from_millis(100)) => {}
        }
        tokio::task::yield_now().await;
    }

    reader.abort();
    sender_stop.store(true, Ordering::Release);
    let sender_result = tokio::time::timeout(Duration::from_secs(2), &mut sender).await;
    if sender_result.is_err() {
        sender.abort();
    }
    if failure.is_none() {
        if let Ok(Ok(Err(error))) = sender_result {
            failure = Some(error);
        }
    }
    if failure.is_none() {
        failure = reader_failure.lock().ok().and_then(|message| message.clone());
    }
    if let Some(error) = failure {
        return Err(error);
    }
    if cancelled.load(Ordering::Acquire) {
        return Err("Test stopped".into());
    }

    let elapsed = phase_started.elapsed().as_secs_f64().max(0.001);
    let downloaded = received_bytes.load(Ordering::Relaxed);
    let measurement = server_measurement.lock().ok().and_then(|value| *value);
    let (byte_count, average) = if direction == "download" {
        (downloaded, downloaded as f64 * 8.0 / elapsed / 1_000_000.0)
    } else if let Some((bytes, server_elapsed, rate)) = measurement {
        let average = if server_elapsed > 0.0 { bytes as f64 * 8.0 / server_elapsed / 1_000_000.0 } else { rate };
        (bytes, average)
    } else {
        let bytes = sent_bytes.load(Ordering::Relaxed);
        (bytes, bytes as f64 * 8.0 / elapsed / 1_000_000.0)
    };
    if byte_count == 0 {
        return Err(format!("M-Lab returned no {} data. Check your connection and try again.", direction));
    }
    emit(&events, MlabEvent {
        run_id: run_id.into(),
        status: "phase-complete".into(),
        direction: Some(direction.into()),
        throughput_mbps: Some(average),
        elapsed_seconds: Some(elapsed_offset + elapsed),
        download_mbps: None,
        upload_mbps: None,
        message: Some(format!("{} average {:.1} Mbps", title_case(direction), average)),
    });
    Ok(average)
}

async fn send_messages(
    mut sink: SplitSink<WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>, Message>,
    upload: bool,
    phase_duration: Duration,
    sent_bytes: Arc<AtomicU64>,
    cancelled: Arc<AtomicBool>,
    stopped: Arc<AtomicBool>,
    mut pong_rx: mpsc::UnboundedReceiver<Vec<u8>>,
) -> Result<(), String> {
    let deadline = Instant::now() + phase_duration;
    let mut seed = 0x2f6e_2b1d_4a39_5c87_u64;
    loop {
        if stopped.load(Ordering::Acquire) || cancelled.load(Ordering::Acquire) || Instant::now() >= deadline {
            break;
        }
        while let Ok(payload) = pong_rx.try_recv() {
            sink.feed(Message::Pong(payload.into())).await.map_err(|error| error.to_string())?;
        }
        if upload {
            let mut batch_bytes = 0_u64;
            for _ in 0..UPLOAD_BATCH_CHUNKS {
                if stopped.load(Ordering::Acquire) || cancelled.load(Ordering::Acquire) || Instant::now() >= deadline {
                    break;
                }
                let mut payload = vec![0_u8; DATA_CHUNK_BYTES];
                fill_pseudorandom(&mut payload, &mut seed);
                sink.feed(Message::Binary(payload.into())).await.map_err(|error| error.to_string())?;
                batch_bytes += DATA_CHUNK_BYTES as u64;
            }
            sink.flush().await.map_err(|error| error.to_string())?;
            sent_bytes.fetch_add(batch_bytes, Ordering::Relaxed);
            tokio::task::yield_now().await;
        } else {
            tokio::select! {
                payload = pong_rx.recv() => {
                    if let Some(payload) = payload {
                        sink.send(Message::Pong(payload.into())).await.map_err(|error| error.to_string())?;
                    }
                }
                _ = tokio::time::sleep(Duration::from_millis(50)) => {}
            }
        }
    }
    let _ = sink.close().await;
    Ok(())
}

fn parse_server_measurement(value: &Value) -> Option<(u64, f64, f64)> {
    let app = value.get("AppInfo").or_else(|| value.get("appInfo"))?;
    let bytes = app.get("NumBytes")?.as_u64()?;
    let elapsed = app.get("ElapsedTime")?.as_f64()? / 1_000_000.0;
    if elapsed <= 0.0 {
        return None;
    }
    Some((bytes, elapsed, bytes as f64 * 8.0 / elapsed / 1_000_000.0))
}

fn fill_pseudorandom(bytes: &mut [u8], seed: &mut u64) {
    for byte in bytes {
        *seed ^= *seed << 13;
        *seed ^= *seed >> 7;
        *seed ^= *seed << 17;
        *byte = (*seed >> 24) as u8;
    }
}

fn emit(events: &Arc<Mutex<VecDeque<MlabEvent>>>, event: MlabEvent) {
    if let Ok(mut queue) = events.lock() {
        queue.push_back(event);
    }
}

fn title_case(direction: &str) -> &'static str {
    if direction == "download" { "Download" } else { "Upload" }
}
