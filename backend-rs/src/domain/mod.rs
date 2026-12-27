mod collections;
mod history;
#[cfg(test)]
mod tests;

pub use collections::{
    copy_item, create_folder, create_item_with_content, delete_node, ensure_collections, is_folder,
    move_node, update_folder_name, update_item_content,
};
pub use history::{
    history_uniq_key, is_deleted, merge_history_items, normalize_deleted_map,
    normalize_history_item, normalize_history_items,
};

use crate::model::{ClipboardHistorySettings, InternalCopyMarker};
use serde_json::Value;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static ID_SEQ: AtomicU64 = AtomicU64::new(0);
const DEFAULT_THEME_ID: &str = "calm-blue";
const THEME_IDS: [&str; 11] = [
    "calm-blue",
    "catppuccin-latte",
    "rose-pine-dawn",
    "nord-night",
    "catppuccin-mocha",
    "solarized-paper",
    "everforest-moss",
    "gruvbox-ember",
    "dracula-neon",
    "kanagawa-wave",
    "radix-graphite",
];

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|v| v.as_millis() as u64)
        .unwrap_or(0)
}

pub fn make_id() -> String {
    let now = now_ms();
    let seq = ID_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{now}-{seq:x}")
}

pub fn default_settings() -> ClipboardHistorySettings {
    ClipboardHistorySettings {
        auto_monitor: true,
        poll_interval: 1000,
        max_history: 50,
        collapse_lines: 6,
        theme: DEFAULT_THEME_ID.to_string(),
    }
}

pub fn normalize_settings(raw: Option<Value>) -> ClipboardHistorySettings {
    let mut out = default_settings();
    let Some(Value::Object(map)) = raw else {
        return out;
    };
    if let Some(v) = map.get("autoMonitor") {
        out.auto_monitor = !matches!(v, Value::Bool(false));
    }
    if let Some(v) = map.get("pollInterval").and_then(Value::as_u64) {
        out.poll_interval = v.clamp(200, 15_000);
    }
    if let Some(v) = map.get("maxHistory").and_then(Value::as_u64) {
        out.max_history = (v as usize).clamp(10, 1000);
    }
    if let Some(v) = map.get("collapseLines").and_then(Value::as_u64) {
        out.collapse_lines = v.clamp(1, 50);
    }
    if let Some(v) = map.get("theme").and_then(Value::as_str).map(str::trim) {
        if THEME_IDS.contains(&v) {
            out.theme = v.to_string();
        }
    }
    out
}

pub fn empty_internal_copy() -> InternalCopyMarker {
    InternalCopyMarker {
        item_type: String::new(),
        at: 0,
    }
}

pub fn internal_copy(item_type: &str) -> InternalCopyMarker {
    InternalCopyMarker {
        item_type: item_type.to_string(),
        at: now_ms(),
    }
}

pub fn within_internal_window(marker: &InternalCopyMarker, poll_interval: u64) -> bool {
    marker.at > 0 && now_ms().saturating_sub(marker.at) < poll_interval.saturating_mul(2).max(1500)
}
