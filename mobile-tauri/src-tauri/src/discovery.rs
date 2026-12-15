//! Backend discovery for Lemon Media Hub:
//! Probes configured LAN & Tailscale/external endpoints concurrently via `GET /api/health`,
//! verifies `instanceId` matches the paired hub, and selects the best route in priority order.

use serde::{Deserialize, Serialize};
use std::net::{IpAddr, Ipv4Addr};
use std::time::{Duration, Instant};

#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Endpoint {
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub lan: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NetIface {
    pub name: String,
    pub ip: String,
    pub private: bool,
    pub wifi_like: bool,
    pub tailscale_like: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    pub name: String,
    pub url: String,
    pub lan: bool,
    pub ok: bool,
    pub instance_id: Option<String>,
    pub latency_ms: Option<u64>,
    pub error: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryResult {
    pub wifi: Option<bool>,
    pub tailscale_active: bool,
    pub interfaces: Vec<NetIface>,
    pub probes: Vec<ProbeResult>,
    pub selected: Option<ProbeResult>,
    pub online: bool,
}

pub fn is_private_v4(ip: &Ipv4Addr) -> bool {
    ip.is_private() || ip.is_link_local()
}

/// Tailscale allocates addresses in RFC 6598 CGNAT range 100.64.0.0/10 (100.64.0.0 - 100.127.255.255).
pub fn is_tailscale_v4(ip: &Ipv4Addr) -> bool {
    let octets = ip.octets();
    octets[0] == 100 && (octets[1] & 0b1100_0000) == 64
}

pub fn is_wifi_like(name: &str) -> bool {
    let n = name.to_lowercase();
    n.starts_with("wlan") || n.starts_with("wl") || n.starts_with("wifi") || n == "en0"
}

pub fn is_tailscale_iface(name: &str, ip: &Ipv4Addr) -> bool {
    let n = name.to_lowercase();
    n.contains("tailscale") || n.starts_with("utun") || n.starts_with("tun") || is_tailscale_v4(ip)
}

pub fn list_interfaces() -> Vec<NetIface> {
    if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter(|i| !i.is_loopback())
        .filter_map(|i| match i.ip() {
            IpAddr::V4(v4) => Some(NetIface {
                wifi_like: is_wifi_like(&i.name),
                tailscale_like: is_tailscale_iface(&i.name, &v4),
                private: is_private_v4(&v4),
                name: i.name,
                ip: v4.to_string(),
            }),
            IpAddr::V6(_) => None,
        })
        .collect()
}

pub fn wifi_state(interfaces: &[NetIface]) -> Option<bool> {
    if interfaces.is_empty() {
        return None;
    }
    Some(interfaces.iter().any(|i| i.wifi_like && i.private))
}

/// Selects the first healthy probe in priority order (LAN allowed on Wi-Fi or unknown interface state,
/// Tailscale/external always allowed).
pub fn select_probe(
    probes: &[ProbeResult],
    expected_instance_id: Option<&str>,
    wifi: Option<bool>,
) -> Option<ProbeResult> {
    probes
        .iter()
        .find(|p| {
            p.ok
                && expected_instance_id.map_or(true, |id| {
                    p.instance_id.as_deref().map_or(true, |got| got == id)
                })
                && (!p.lan || wifi != Some(false))
        })
        .cloned()
}

async fn probe(client: &reqwest::Client, ep: &Endpoint) -> ProbeResult {
    let url = format!("{}/api/health", ep.url.trim_end_matches('/'));
    let started = Instant::now();
    let mut result = ProbeResult {
        name: ep.name.clone(),
        url: ep.url.clone(),
        lan: ep.lan,
        ok: false,
        instance_id: None,
        latency_ms: None,
        error: None,
    };

    match client.get(&url).send().await {
        Ok(resp) if resp.status().is_success() => {
            let body: serde_json::Value = resp.json().await.unwrap_or_default();
            result.ok = body.get("status").and_then(|s| s.as_str()) == Some("ok");
            result.instance_id = body
                .get("instanceId")
                .and_then(|s| s.as_str())
                .map(str::to_owned);
            result.latency_ms = Some(started.elapsed().as_millis() as u64);
            if !result.ok {
                result.error = Some("degraded".into());
            }
        }
        Ok(resp) => result.error = Some(format!("HTTP {}", resp.status())),
        Err(e) => result.error = Some(e.to_string()),
    }
    result
}

pub async fn discover(
    endpoints: Vec<Endpoint>,
    expected_instance_id: Option<String>,
    timeout_ms: u64,
) -> Result<DiscoveryResult, String> {
    let interfaces = list_interfaces();
    let wifi = wifi_state(&interfaces);
    let tailscale_active = interfaces.iter().any(|i| i.tailscale_like);

    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(timeout_ms))
        .build()
        .map_err(|e| e.to_string())?;

    let handles: Vec<_> = endpoints
        .into_iter()
        .map(|ep| {
            let client = client.clone();
            tauri::async_runtime::spawn(async move { probe(&client, &ep).await })
        })
        .collect();

    let mut probes = Vec::with_capacity(handles.len());
    for h in handles {
        if let Ok(p) = h.await {
            probes.push(p);
        }
    }

    let selected = select_probe(&probes, expected_instance_id.as_deref(), wifi);
    let online = selected.is_some();

    Ok(DiscoveryResult {
        wifi,
        tailscale_active,
        interfaces,
        probes,
        selected,
        online,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_probe(name: &str, lan: bool, ok: bool, id: Option<&str>) -> ProbeResult {
        ProbeResult {
            name: name.into(),
            url: format!("http://{name}:3005"),
            lan,
            ok,
            instance_id: id.map(str::to_owned),
            latency_ms: Some(12),
            error: None,
        }
    }

    #[test]
    fn detects_tailscale_cgnat_range() {
        assert!(is_tailscale_v4(&"100.72.50.18".parse().unwrap()));
        assert!(is_tailscale_v4(&"100.100.100.100".parse().unwrap()));
        assert!(!is_tailscale_v4(&"192.168.1.100".parse().unwrap()));
        assert!(!is_tailscale_v4(&"100.128.0.1".parse().unwrap()));
    }

    #[test]
    fn prefers_lan_on_wifi_and_falls_back_to_tailscale_on_cellular() {
        let probes = vec![
            mk_probe("192.168.1.100", true, true, Some("hub-prod")),
            mk_probe("100.72.50.18", false, true, Some("hub-prod")),
        ];

        let on_wifi = select_probe(&probes, Some("hub-prod"), Some(true)).unwrap();
        assert_eq!(on_wifi.name, "192.168.1.100");
        assert!(on_wifi.lan);

        let on_cell = select_probe(&probes, Some("hub-prod"), Some(false)).unwrap();
        assert_eq!(on_cell.name, "100.72.50.18");
        assert!(!on_cell.lan);
    }

    #[test]
    fn rejects_mismatched_instance_id() {
        let probes = vec![
            mk_probe("192.168.1.100", true, true, Some("other-hub")),
            mk_probe("100.72.50.18", false, true, Some("hub-prod")),
        ];
        let sel = select_probe(&probes, Some("hub-prod"), Some(true)).unwrap();
        assert_eq!(sel.name, "100.72.50.18");
    }
}
