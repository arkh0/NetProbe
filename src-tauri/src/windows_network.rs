use crate::icmp::ipv6_sockaddr;
use serde::Serialize;
use std::{
    ffi::c_void,
    mem::size_of,
    net::Ipv6Addr,
    ptr::{null, null_mut},
    sync::{Arc, Mutex},
    time::Instant,
};
use windows_sys::{
    core::GUID,
    Win32::{
        Foundation::HANDLE,
        NetworkManagement::{
            IpHelper::{
                GetBestInterfaceEx, GetIfEntry2, IF_TYPE_ETHERNET_CSMACD, IF_TYPE_IEEE80211,
                IF_TYPE_PPP, IF_TYPE_TUNNEL, IF_TYPE_WWANPP, IF_TYPE_WWANPP2, MIB_IF_ROW2,
            },
            Ndis::{
                IfOperStatusUp, NdisPhysicalMediumNative802_11 as NATIVE_80211,
                NdisPhysicalMediumWirelessLan as WIRELESS_LAN,
            },
            WiFi::{
                dot11_phy_type_dmg as PHY_DMG, dot11_phy_type_dsss as PHY_DSSS,
                dot11_phy_type_eht as PHY_EHT, dot11_phy_type_erp as PHY_ERP,
                dot11_phy_type_he as PHY_HE, dot11_phy_type_hrdsss as PHY_HRDSSS,
                dot11_phy_type_ht as PHY_HT, dot11_phy_type_ofdm as PHY_OFDM,
                dot11_phy_type_vht as PHY_VHT, wlan_intf_opcode_channel_number,
                wlan_intf_opcode_current_connection, wlan_intf_opcode_rssi, WlanCloseHandle,
                WlanFreeMemory, WlanOpenHandle, WlanQueryInterface, DOT11_AUTH_ALGO_80211_OPEN,
                DOT11_AUTH_ALGO_RSNA, DOT11_AUTH_ALGO_RSNA_PSK, DOT11_AUTH_ALGO_WPA,
                DOT11_AUTH_ALGO_WPA3_ENT, DOT11_AUTH_ALGO_WPA3_ENT_192, DOT11_AUTH_ALGO_WPA3_SAE,
                DOT11_AUTH_ALGO_WPA_PSK, WLAN_CONNECTION_ATTRIBUTES, WLAN_INTF_OPCODE, WLAN_RATE_SET,
            },
        },
        Networking::WinSock::{AF_INET, IN_ADDR, IN_ADDR_0, SOCKADDR_IN},
    },
};

#[derive(Clone, Default)]
pub struct InterfaceSampler(Arc<Mutex<Option<CounterSample>>>);

struct CounterSample {
    index: u32,
    received: u64,
    sent: u64,
    time: Instant,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionSnapshot {
    online: bool,
    interface_type: Option<&'static str>,
    adapter: Option<String>,
    rx_mbps: Option<f64>,
    tx_mbps: Option<f64>,
    rx_link_mbps: Option<f64>,
    tx_link_mbps: Option<f64>,
    wifi: Option<WifiConnection>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct WifiConnection {
    standard: Option<&'static str>,
    generation: Option<&'static str>,
    channel: Option<u32>,
    band: Option<&'static str>,
    signal: Option<u32>,
    ssid: Option<String>,
    bssid: Option<String>,
    security: Option<&'static str>,
    multi_link: bool,
    links: Vec<WifiLink>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WifiLink {
    frequency_mhz: Option<u32>,
    bandwidth_mhz: Option<u32>,
    rssi_dbm: Option<i32>,
}

#[tauri::command]
pub async fn connection_snapshot(
    sampler: tauri::State<'_, InterfaceSampler>,
) -> Result<ConnectionSnapshot, String> {
    let sampler = sampler.inner().clone();
    tauri::async_runtime::spawn_blocking(move || sampler.snapshot())
        .await
        .map_err(|_| "Windows interface sampler stopped".to_owned())
}

fn active_interface() -> Option<MIB_IF_ROW2> {
    // Ask the routing table which interface Windows would use for internet
    // traffic. GetBestInterfaceEx does not send any packets.
    let v4 = SOCKADDR_IN {
        sin_family: AF_INET,
        sin_addr: IN_ADDR { S_un: IN_ADDR_0 { S_addr: u32::from_ne_bytes([1, 1, 1, 1]) } },
        ..Default::default()
    };
    let v6 = ipv6_sockaddr(Ipv6Addr::new(0x2606, 0x4700, 0x4700, 0, 0, 0, 0, 0x1111), 0);
    for address in [
        std::ptr::from_ref(&v4).cast(),
        std::ptr::from_ref(&v6).cast(),
    ] {
        let mut index = 0;
        if unsafe { GetBestInterfaceEx(address, &mut index) } == 0 {
            let mut row = MIB_IF_ROW2 { InterfaceIndex: index, ..Default::default() };
            if unsafe { GetIfEntry2(&mut row) } == 0 && row.OperStatus == IfOperStatusUp {
                return Some(row);
            }
        }
    }
    None
}

impl InterfaceSampler {
    fn snapshot(&self) -> ConnectionSnapshot {
        let mut previous = self.0.lock().unwrap_or_else(|error| error.into_inner());
        let Some(row) = active_interface() else {
            *previous = None;
            return ConnectionSnapshot::default();
        };
        let now = CounterSample {
            index: row.InterfaceIndex,
            received: row.InOctets,
            sent: row.OutOctets,
            time: Instant::now(),
        };
        let (rx_mbps, tx_mbps) = previous
            .as_ref()
            .filter(|old| old.index == now.index)
            .map_or((None, None), |old| {
                let seconds = now.time.duration_since(old.time).as_secs_f64();
                (transfer_rate(now.received, old.received, seconds), transfer_rate(now.sent, old.sent, seconds))
            });
        *previous = Some(now);
        drop(previous);

        let is_wifi = row.Type == IF_TYPE_IEEE80211
            || matches!(row.PhysicalMediumType, NATIVE_80211 | WIRELESS_LAN);
        let interface_type = if is_wifi {
            "Wi-Fi"
        } else {
            match row.Type {
                IF_TYPE_ETHERNET_CSMACD => "Ethernet",
                IF_TYPE_WWANPP | IF_TYPE_WWANPP2 => "Cellular",
                IF_TYPE_PPP | IF_TYPE_TUNNEL => "Tunnel",
                _ => "Network adapter",
            }
        };
        let alias_end = row.Alias.iter().position(|&ch| ch == 0).unwrap_or(row.Alias.len());
        ConnectionSnapshot {
            online: true,
            interface_type: Some(interface_type),
            adapter: Some(String::from_utf16_lossy(&row.Alias[..alias_end])),
            rx_mbps,
            tx_mbps,
            rx_link_mbps: link_speed(row.ReceiveLinkSpeed),
            tx_link_mbps: link_speed(row.TransmitLinkSpeed),
            wifi: is_wifi.then(|| wifi_details(&row.InterfaceGuid)).flatten(),
        }
    }
}

fn transfer_rate(current: u64, previous: u64, seconds: f64) -> Option<f64> {
    (seconds > 0.0)
        .then(|| current.checked_sub(previous).map(|bytes| bytes as f64 * 8.0 / (seconds * 1_000_000.0)))
        .flatten()
}

fn link_speed(bits: u64) -> Option<f64> {
    (bits > 0 && bits != u64::MAX).then(|| bits as f64 / 1_000_000.0)
}

struct WifiHandle(HANDLE);

impl Drop for WifiHandle {
    fn drop(&mut self) {
        unsafe { WlanCloseHandle(self.0, null()) };
    }
}

struct WifiData {
    pointer: *mut c_void,
    size: usize,
}

impl WifiData {
    fn read<T: Copy>(&self) -> Option<T> {
        // The opcode identifies the ABI type returned by the WLAN service.
        (self.size >= size_of::<T>()).then(|| unsafe { self.pointer.cast::<T>().read() })
    }
}

impl Drop for WifiData {
    fn drop(&mut self) {
        unsafe { WlanFreeMemory(self.pointer) };
    }
}

impl WifiHandle {
    fn open() -> Option<Self> {
        let mut version = 0;
        let mut handle = null_mut();
        (unsafe { WlanOpenHandle(2, null(), &mut version, &mut handle) } == 0)
            .then(|| Self(handle))
    }

    fn query(&self, guid: &GUID, opcode: WLAN_INTF_OPCODE) -> Option<WifiData> {
        let mut size = 0;
        let mut pointer = null_mut();
        let status = unsafe {
            WlanQueryInterface(self.0, guid, opcode, null(), &mut size, &mut pointer, null_mut())
        };
        (status == 0 && !pointer.is_null()).then(|| WifiData { pointer, size: size as usize })
    }
}

// The 26100 SDK binds this opcode but windows-sys 0.61 predates it. Its
// result is a WLAN_REALTIME_CONNECTION_QUALITY header followed by link records.
const REALTIME_CONNECTION_QUALITY: WLAN_INTF_OPCODE = 19;

#[repr(C)]
#[derive(Clone, Copy)]
struct RealtimeQuality {
    phy: i32,
    signal: u32,
    rx_rate: u32,
    tx_rate: u32,
    multi_link: i32,
    link_count: u32,
}

#[repr(C)]
struct RealtimeLink {
    id: u8,
    frequency: u32,
    bandwidth: u32,
    rssi: i32,
    rates: WLAN_RATE_SET,
}

fn wifi_details(guid: &GUID) -> Option<WifiConnection> {
    let handle = WifiHandle::open()?;
    let channel = handle.query(guid, wlan_intf_opcode_channel_number)
        .and_then(|data| data.read::<u32>()).filter(|&channel| channel != 0);
    if let Some(data) = handle.query(guid, REALTIME_CONNECTION_QUALITY) {
        if let Some(quality) = data.read::<RealtimeQuality>() {
            let header_size = size_of::<RealtimeQuality>();
            let available = (data.size - header_size) / size_of::<RealtimeLink>();
            let link_count = available.min(quality.link_count as usize);
            let raw_links = unsafe {
                // The WLAN buffer has been size-checked for every link read.
                std::slice::from_raw_parts(
                    data.pointer.cast::<u8>().add(header_size).cast::<RealtimeLink>(),
                    link_count,
                )
            };
            let links: Vec<_> = raw_links.iter().map(|link| WifiLink {
                frequency_mhz: frequency_mhz(link.frequency),
                bandwidth_mhz: (link.bandwidth > 0).then_some(link.bandwidth),
                rssi_dbm: Some(link.rssi),
            }).collect();
            let frequency = links.first().and_then(|link| link.frequency_mhz);
            let band = frequency.and_then(wifi_band);
            let (standard, generation) = wifi_standard(quality.phy, band);
            return Some(WifiConnection {
                standard, generation,
                channel: channel.or_else(|| frequency.and_then(channel_from_frequency)),
                band, signal: Some(quality.signal.min(100)),
                multi_link: quality.multi_link != 0, links,
                ..Default::default()
            });
        }
    }

    // Older Windows versions expose the association through the legacy query.
    let connection = handle.query(guid, wlan_intf_opcode_current_connection)
        .and_then(|data| data.read::<WLAN_CONNECTION_ATTRIBUTES>());
    let rssi = handle.query(guid, wlan_intf_opcode_rssi).and_then(|data| data.read::<i32>());
    let mut wifi = WifiConnection { channel, ..Default::default() };
    if let Some(connection) = connection {
        let association = connection.wlanAssociationAttributes;
        (wifi.standard, wifi.generation) = wifi_standard(association.dot11PhyType, None);
        wifi.signal = Some(association.wlanSignalQuality.min(100));
        let ssid = association.dot11Ssid;
        let size = (ssid.uSSIDLength as usize).min(ssid.ucSSID.len());
        if size > 0 {
            wifi.ssid = Some(String::from_utf8_lossy(&ssid.ucSSID[..size]).into_owned());
        }
        wifi.bssid = Some(association.dot11Bssid.iter()
            .map(|byte| format!("{byte:02x}")).collect::<Vec<_>>().join(":"));
        let security = connection.wlanSecurityAttributes;
        wifi.security = match security.dot11AuthAlgorithm {
            DOT11_AUTH_ALGO_WPA3_SAE => Some("WPA3 Personal"),
            DOT11_AUTH_ALGO_WPA3_ENT | DOT11_AUTH_ALGO_WPA3_ENT_192 => Some("WPA3 Enterprise"),
            DOT11_AUTH_ALGO_RSNA_PSK => Some("WPA2 Personal"),
            DOT11_AUTH_ALGO_RSNA => Some("WPA2 Enterprise"),
            DOT11_AUTH_ALGO_WPA | DOT11_AUTH_ALGO_WPA_PSK => Some("WPA"),
            DOT11_AUTH_ALGO_80211_OPEN if security.bSecurityEnabled == 0 => Some("Open"),
            _ => None,
        };
    }
    if let Some(rssi) = rssi {
        wifi.links.push(WifiLink { frequency_mhz: None, bandwidth_mhz: None, rssi_dbm: Some(rssi) });
    }
    (wifi.channel.is_some() || wifi.standard.is_some() || !wifi.links.is_empty()).then_some(wifi)
}

fn frequency_mhz(value: u32) -> Option<u32> {
    let mhz = if value >= 100_000 { value / 1000 } else { value };
    (mhz != 0).then_some(mhz)
}

fn wifi_band(mhz: u32) -> Option<&'static str> {
    match mhz {
        2400..=2500 => Some("2.4 GHz"),
        4900..=5924 => Some("5 GHz"),
        5925..=7125 => Some("6 GHz"),
        57_000..=71_000 => Some("60 GHz"),
        _ => None,
    }
}

fn channel_from_frequency(mhz: u32) -> Option<u32> {
    match mhz {
        2412..=2472 => Some((mhz - 2407) / 5),
        2484 => Some(14),
        4910..=4980 => Some((mhz - 4000) / 5),
        5005..=5920 => Some((mhz - 5000) / 5),
        5935 => Some(2),
        5955..=7115 => Some((mhz - 5950) / 5),
        58_320..=70_200 => Some((mhz - 56_160) / 2160),
        _ => None,
    }
}

fn wifi_standard(phy: i32, band: Option<&str>) -> (Option<&'static str>, Option<&'static str>) {
    let (standard, generation) = match phy {
        PHY_EHT => ("802.11be", Some("Wi-Fi 7")),
        PHY_HE if band == Some("6 GHz") => ("802.11ax", Some("Wi-Fi 6E")),
        PHY_HE => ("802.11ax", Some("Wi-Fi 6")),
        PHY_VHT => ("802.11ac", Some("Wi-Fi 5")),
        PHY_HT => ("802.11n", Some("Wi-Fi 4")),
        PHY_ERP => ("802.11g", None),
        PHY_OFDM => ("802.11a", None),
        PHY_HRDSSS | PHY_DSSS => ("802.11b", None),
        PHY_DMG => ("802.11ad", Some("WiGig")),
        _ => return (None, None),
    };
    (Some(standard), generation)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calculates_decimal_megabits_per_second_and_ignores_resets() {
        assert_eq!(transfer_rate(1_500_000, 500_000, 2.0), Some(4.0));
        assert_eq!(transfer_rate(500, 1000, 1.0), None);
    }

    #[test]
    fn distinguishes_wifi6e_from_wifi6() {
        let mhz = frequency_mhz(5_975_000).unwrap();
        assert_eq!(channel_from_frequency(mhz), Some(5));
        assert_eq!(wifi_standard(PHY_HE, wifi_band(mhz)).1, Some("Wi-Fi 6E"));
        assert_eq!(wifi_standard(PHY_HE, wifi_band(2432)).1, Some("Wi-Fi 6"));
    }
}
