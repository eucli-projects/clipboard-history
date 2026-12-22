mod clipboard;
mod clipboard_guard;
mod config;
mod data_contract;
mod data_dir_lock;
mod domain;
mod file_clipboard;
mod http_util;
mod image_codec;
mod image_http;
mod image_store;
mod legacy_import;
mod migrations;
mod model;
mod server;
mod service;
mod store;

#[cfg(test)]
mod test_support;

use crate::config::BackendConfig;
use crate::service::ClipboardHistoryService;
use crate::store::Store;
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

fn main() {
    if let Err(error) = run() {
        eprintln!("[clipboard-history-backend] fatal {error}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let cfg = BackendConfig::from_env_and_args()?;
    data_dir_lock::acquire(&cfg.data_dir)?;

    let data_dir_display = cfg.data_dir.display().to_string();
    let output_dir = data_contract::output_images_dir(&cfg.data_dir);
    let service = Arc::new(Mutex::new(ClipboardHistoryService::warmup(
        Store::new(cfg.data_dir),
        output_dir,
    )?));
    let output_dir = service
        .lock()
        .map_err(|_| "剪贴板历史服务锁定失败".to_string())?
        .output_root()
        .to_path_buf();
    start_monitor(service.clone(), cfg.disable_os_monitor);
    let image_base_url =
        image_http::start_image_server(output_dir, cfg.token.clone(), cfg.image_port)?;
    let url = server::start_server(service, cfg.token, cfg.port)?;
    println!(
        "{}",
        serde_json::json!({
            "type": "ready",
            "dataDir": data_dir_display,
            "ipc": {
                "mode": "direct",
                "transport": "local-websocket",
                "url": url,
                "imageBaseUrl": image_base_url,
                "protocolVersion": 1
            }
        })
    );

    loop {
        std::thread::park();
    }
}

fn start_monitor(service: Arc<Mutex<ClipboardHistoryService>>, disable_os_monitor: bool) {
    if disable_os_monitor {
        return;
    }
    std::thread::spawn(move || {
        // 发送端由监控线程持有：当前仅用 recv_timeout 承担等待；
        // 后续接入停机流程时把发送端交给主线程即可取消等待。
        let (_shutdown_tx, shutdown_rx) = mpsc::channel::<()>();
        loop {
            let wait_ms = {
                if let Ok(mut svc) = service.lock() {
                    let settings = svc.settings();
                    svc.poll_clipboard_once();
                    settings.poll_interval.max(200)
                } else {
                    1000
                }
            };
            match shutdown_rx.recv_timeout(Duration::from_millis(wait_ms)) {
                Ok(()) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
        }
    });
}
