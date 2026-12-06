#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod icmp;
mod dns;
mod dns_server;
mod speedtest;
mod mlab;
mod windows_network;

fn main() {
    rustls::crypto::ring::default_provider()
        .install_default()
        .expect("could not install the Rustls ring crypto provider");

    tauri::Builder::default()
        .manage(windows_network::InterfaceSampler::default())
        .manage(speedtest::SpeedtestState::default())
        .manage(mlab::MlabState::default())
        .invoke_handler(tauri::generate_handler![
            windows_network::connection_snapshot,
            icmp::icmp_probe,
            dns::dns_probe,
            dns_server::dns_server_probe,
            speedtest::fetch_iperf_servers,
            speedtest::start_iperf_test,
            speedtest::poll_iperf_test,
            speedtest::stop_iperf_test,
            mlab::locate_mlab_servers,
            mlab::select_mlab_server,
            mlab::start_mlab_test,
            mlab::poll_mlab_test,
            mlab::stop_mlab_test
        ])
        .run(tauri::generate_context!())
        .expect("could not start NetProbe");
}
