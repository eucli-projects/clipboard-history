use super::now_ms;
use crate::model::{ClipboardFileEntry, ClipboardHistoryItem, DeletedHistoryMap};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};

pub fn history_uniq_key(item: &ClipboardHistoryItem) -> String {
    format!("{}\n{}", item.item_type, item.content)
}

pub fn normalize_history_item(raw: &Value, fallback_now: u64) -> Option<ClipboardHistoryItem> {
    let obj = raw.as_object()?;
    let item_type = match obj.get("type").and_then(Value::as_str) {
        Some("image") => "image",
        Some("files") => "files",
        _ => "text",
    };
    let mut content = obj
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let files = if item_type == "files" {
        let entries = normalize_file_entries(obj.get("files"));
        if content.is_empty() {
            content = entries
                .iter()
                .map(|entry| entry.path.as_str())
                .collect::<Vec<_>>()
                .join("\n");
        }
        Some(entries)
    } else {
        None
    };
    if content.is_empty() {
        return None;
    }
    if item_type == "files" && files.as_ref().map(|value| value.is_empty()).unwrap_or(true) {
        return None;
    }
    let time = obj
        .get("time")
        .and_then(Value::as_u64)
        .filter(|v| *v > 0)
        .unwrap_or(fallback_now);
    let path = obj
        .get("path")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .filter(|_| item_type == "image");
    Some(ClipboardHistoryItem {
        item_type: item_type.to_string(),
        content,
        time,
        path,
        files,
    })
}

fn normalize_file_entries(raw: Option<&Value>) -> Vec<ClipboardFileEntry> {
    let Some(Value::Array(list)) = raw else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for item in list {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let path = obj.get("path").and_then(Value::as_str).unwrap_or("").trim();
        if path.is_empty() || !seen.insert(path.to_ascii_lowercase()) {
            continue;
        }
        let name = obj
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or(path)
            .to_string();
        let kind = match obj.get("kind").and_then(Value::as_str).unwrap_or("file") {
            "directory" => "directory",
            "unknown" => "unknown",
            _ => "file",
        };
        out.push(ClipboardFileEntry {
            path: path.to_string(),
            name,
            kind: kind.to_string(),
            extension: obj
                .get("extension")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(ToOwned::to_owned),
            size_bytes: obj.get("sizeBytes").and_then(Value::as_u64),
            modified_at: obj.get("modifiedAt").and_then(Value::as_u64),
        });
        if out.len() >= 256 {
            break;
        }
    }
    out
}

pub fn normalize_history_items(raw: Option<Value>, limit: usize) -> Vec<ClipboardHistoryItem> {
    let now = now_ms();
    let mut out = Vec::new();
    if limit == 0 {
        return out;
    }
    let mut seen = HashSet::new();
    let Some(Value::Array(list)) = raw else {
        return out;
    };
    for item in list {
        let Some(normalized) = normalize_history_item(&item, now) else {
            continue;
        };
        let key = history_uniq_key(&normalized);
        if seen.insert(key) {
            out.push(normalized);
        }
        if out.len() >= limit {
            break;
        }
    }
    out
}

pub fn merge_history_items(
    primary: Vec<ClipboardHistoryItem>,
    secondary: Vec<ClipboardHistoryItem>,
    limit: usize,
) -> Vec<ClipboardHistoryItem> {
    let mut map: HashMap<String, ClipboardHistoryItem> = HashMap::new();
    for item in primary.into_iter().chain(secondary) {
        if item.content.trim().is_empty() {
            continue;
        }
        let key = history_uniq_key(&item);
        let replace = map
            .get(&key)
            .map(|prev| item.time > prev.time)
            .unwrap_or(true);
        if replace {
            map.insert(key, item);
        }
    }
    let mut values = map.into_values().collect::<Vec<_>>();
    values.sort_by_key(|item| std::cmp::Reverse(item.time));
    values.truncate(limit);
    values
}

pub fn normalize_deleted_map(raw: Option<Value>) -> DeletedHistoryMap {
    let now = now_ms();
    let cutoff = now.saturating_sub(30 * 24 * 60 * 60 * 1000);
    let mut out = BTreeMap::new();
    let Some(Value::Object(map)) = raw else {
        return out;
    };
    for (k, v) in map {
        let Some(ts) = v.as_u64() else { continue };
        if ts > 0 && ts >= cutoff {
            out.insert(k, ts);
        }
    }
    if out.len() <= 800 {
        return out;
    }
    let mut entries = out.into_iter().collect::<Vec<_>>();
    entries.sort_by_key(|entry| std::cmp::Reverse(entry.1));
    entries.truncate(800);
    entries.into_iter().collect()
}

pub fn is_deleted(item: &ClipboardHistoryItem, deleted: &DeletedHistoryMap) -> bool {
    let deleted_at = deleted.get(&history_uniq_key(item)).copied().unwrap_or(0);
    deleted_at > 0 && item.time <= deleted_at
}
