use super::collections::{can_move_into, find_parent_id};
use super::*;
use crate::model::{ClipboardHistoryItem, CollectionItemContent, CollectionNode, CollectionsDoc};
use crate::test_support::{arb_history_item, arb_json_value, prop_config, TempDir};
use proptest::prelude::*;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};

fn folder_ids(doc: &CollectionsDoc) -> Vec<String> {
    doc.nodes
        .iter()
        .filter(|(_, node)| matches!(node, CollectionNode::Folder { .. }))
        .map(|(id, _)| id.clone())
        .collect()
}

fn folder_children(doc: &CollectionsDoc, folder_id: &str) -> Vec<String> {
    match doc.nodes.get(folder_id) {
        Some(CollectionNode::Folder { children, .. }) => children.clone(),
        _ => Vec::new(),
    }
}

fn find_folder_by_name(doc: &CollectionsDoc, name: &str) -> Option<String> {
    doc.nodes.iter().find_map(|(id, node)| match node {
        CollectionNode::Folder {
            name: node_name, ..
        } if node_name == name => Some(id.clone()),
        _ => None,
    })
}

fn assert_tree_invariants(doc: &CollectionsDoc) {
    assert_eq!(doc.version, 2);
    assert!(matches!(
        doc.nodes.get(&doc.root_id),
        Some(CollectionNode::Folder { .. })
    ));
    let mut reachable: HashSet<String> = HashSet::new();
    let mut parent_count: HashMap<String, usize> = HashMap::new();
    let mut queue = VecDeque::new();
    reachable.insert(doc.root_id.clone());
    queue.push_back(doc.root_id.clone());
    while let Some(folder_id) = queue.pop_front() {
        let Some(CollectionNode::Folder { children, .. }) = doc.nodes.get(&folder_id) else {
            continue;
        };
        let mut unique = HashSet::new();
        for child in children {
            assert!(unique.insert(child.clone()), "兄弟节点 id 必须唯一");
            assert!(doc.nodes.contains_key(child), "子引用必须存在");
            let count = parent_count.entry(child.clone()).or_insert(0);
            *count += 1;
            assert_eq!(*count, 1, "每个节点只允许一个父节点");
            if reachable.insert(child.clone()) {
                queue.push_back(child.clone());
            }
        }
    }
    assert_eq!(reachable.len(), doc.nodes.len(), "全部节点必须自根可达");
    assert!(
        !parent_count.contains_key(&doc.root_id),
        "根节点不允许有父节点"
    );
}

#[derive(Clone, Debug)]
enum Op {
    CreateFolder { parent: usize, name: String },
    CreateItem { parent: usize, title: String },
    Rename { target: usize, name: String },
    Move { moving: usize, target: usize },
    Delete { target: usize },
}

fn arb_op() -> impl Strategy<Value = Op> {
    prop_oneof![
        (0usize..20, any::<String>()).prop_map(|(parent, name)| Op::CreateFolder { parent, name }),
        (0usize..20, any::<String>()).prop_map(|(parent, title)| Op::CreateItem { parent, title }),
        (0usize..20, any::<String>()).prop_map(|(target, name)| Op::Rename { target, name }),
        (0usize..20, 0usize..20).prop_map(|(moving, target)| Op::Move { moving, target }),
        (0usize..20).prop_map(|target| Op::Delete { target }),
    ]
}

fn apply_op(doc: &mut CollectionsDoc, op: &Op) {
    let folders = folder_ids(doc);
    let movable: Vec<String> = doc
        .nodes
        .keys()
        .filter(|id| **id != doc.root_id)
        .cloned()
        .collect();
    match op {
        Op::CreateFolder { parent, name } => {
            let parent_id = &folders[parent % folders.len()];
            let before = doc.nodes.len();
            create_folder(doc, parent_id, name);
            assert_eq!(doc.nodes.len(), before + 1);
        }
        Op::CreateItem { parent, title } => {
            let parent_id = &folders[parent % folders.len()];
            let before = doc.nodes.len();
            create_item_with_content(
                doc,
                parent_id,
                title,
                CollectionItemContent::Text {
                    text: "属性测试内容".to_string(),
                },
            );
            assert_eq!(doc.nodes.len(), before + 1);
        }
        Op::Rename { target, name } => {
            let folder_id = &folders[target % folders.len()];
            update_folder_name(doc, folder_id, name);
            let renamed = name.trim();
            if let Some(CollectionNode::Folder { name: actual, .. }) = doc.nodes.get(folder_id) {
                assert_eq!(
                    actual,
                    if renamed.is_empty() {
                        "未命名收藏夹"
                    } else {
                        renamed
                    }
                );
            }
        }
        Op::Move { moving, target } => {
            if movable.is_empty() {
                return;
            }
            let moving_id = &movable[moving % movable.len()];
            let target_id = &folders[target % folders.len()];
            let parent_before = find_parent_id(doc, moving_id);
            let allowed = can_move_into(doc, target_id, moving_id);
            move_node(doc, moving_id, target_id, None);
            let parent_after = find_parent_id(doc, moving_id);
            if allowed {
                assert_eq!(parent_after.as_deref(), Some(target_id.as_str()));
            } else {
                assert_eq!(parent_after, parent_before);
            }
        }
        Op::Delete { target } => {
            if movable.is_empty() {
                return;
            }
            let node_id = &movable[target % movable.len()];
            delete_node(doc, node_id);
            assert!(!doc.nodes.contains_key(node_id));
        }
    }
    assert_tree_invariants(doc);
}

#[test]
fn normalize_settings_clamps_every_field() {
    let settings = normalize_settings(Some(json!({
        "autoMonitor": false,
        "pollInterval": 1,
        "maxHistory": 100_000,
        "collapseLines": 0,
        "theme": "unknown-theme"
    })));
    assert!(!settings.auto_monitor);
    assert_eq!(settings.poll_interval, 200);
    assert_eq!(settings.max_history, 1000);
    assert_eq!(settings.collapse_lines, 1);
    assert_eq!(settings.theme, "calm-blue");
    assert_eq!(
        normalize_settings(Some(json!({"pollInterval": "slow"}))),
        default_settings()
    );
}

#[test]
fn normalize_history_items_honours_zero_limit() {
    let raw = json!([{"type": "text", "content": "x"}]);
    assert!(normalize_history_items(Some(raw), 0).is_empty());
}

#[test]
fn normalize_history_item_handles_files_images_and_text() {
    let files = normalize_history_item(
        &json!({
            "type": "files",
            "files": [
                {"path": "C:/A.txt"},
                {"path": "c:/a.txt"},
                {"path": "D:/b"}
            ]
        }),
        7,
    )
    .expect("文件条目应保留");
    assert_eq!(files.content, "C:/A.txt\nD:/b");
    assert_eq!(files.files.map(|entries| entries.len()), Some(2));

    let image = normalize_history_item(
        &json!({"type": "image", "content": "data:image/png;base64,AAAA", "path": "  img.png "}),
        7,
    )
    .expect("图片条目应保留");
    assert_eq!(image.path.as_deref(), Some("img.png"));

    let text = normalize_history_item(
        &json!({"type": "text", "content": " x ", "path": "ignored.png"}),
        7,
    )
    .expect("文本条目应保留");
    assert_eq!(text.content, "x");
    assert_eq!(text.path, None);
    assert!(normalize_history_item(&json!({"type": "text", "content": "   "}), 7).is_none());
}

#[test]
fn merge_history_items_keeps_latest_per_key() {
    let older = ClipboardHistoryItem {
        item_type: "text".to_string(),
        content: "same".to_string(),
        time: 5,
        path: None,
        files: None,
    };
    let newer = ClipboardHistoryItem {
        item_type: "text".to_string(),
        content: "same".to_string(),
        time: 9,
        path: None,
        files: None,
    };
    let other = ClipboardHistoryItem {
        item_type: "text".to_string(),
        content: "other".to_string(),
        time: 7,
        path: None,
        files: None,
    };
    let merged = merge_history_items(vec![older, newer], vec![other], 10);
    assert_eq!(merged.len(), 2);
    assert_eq!(merged[0].time, 9);
    assert_eq!(merged[1].time, 7);
}

#[test]
fn ensure_collections_sanitizes_malformed_graph() {
    let raw = json!({
        "version": 1,
        "rootId": "root",
        "nodes": {
            "root": {"id": "root", "type": "folder", "name": "收藏夹", "children": ["a", "a", "missing", "a-child"], "createdAt": 1, "updatedAt": 1},
            "a": {"id": "a", "type": "folder", "name": "A", "children": ["b", "a", "root"], "createdAt": 1, "updatedAt": 1},
            "b": {"id": "b", "type": "item", "title": "B", "content": "legacy text", "createdAt": 1, "updatedAt": 1},
            "a-child": {"id": "a-child", "type": "folder", "name": "AChild", "children": [], "createdAt": 1, "updatedAt": 1},
            "orphan": {"id": "orphan", "type": "folder", "name": "Orphan", "children": [], "createdAt": 1, "updatedAt": 1}
        }
    });
    let doc = ensure_collections(Some(raw));
    assert_tree_invariants(&doc);
    assert_eq!(folder_children(&doc, "root"), vec!["a", "a-child"]);
    assert_eq!(folder_children(&doc, "a"), vec!["b"]);
    assert!(!doc.nodes.contains_key("orphan"));
    assert!(matches!(
        doc.nodes.get("b"),
        Some(CollectionNode::Item { content: CollectionItemContent::Text { text }, .. }) if text == "legacy text"
    ));
}

#[test]
fn collection_operations_keep_structure_and_cascade_deletes() {
    let mut doc = ensure_collections(None);
    create_folder(&mut doc, "root", "A");
    let a = find_folder_by_name(&doc, "A").expect("A 收藏夹");
    create_folder(&mut doc, &a, "B");
    let b = find_folder_by_name(&doc, "B").expect("B 收藏夹");
    create_item_with_content(
        &mut doc,
        &b,
        "T",
        CollectionItemContent::Text {
            text: "内容".to_string(),
        },
    );
    assert_tree_invariants(&doc);
    assert!(!can_move_into(&doc, &b, &a), "父收藏夹不能移动到自己的后代");
    move_node(&mut doc, &a, &b, None);
    assert_eq!(find_parent_id(&doc, &a).as_deref(), Some("root"));
    assert!(!can_move_into(&doc, &b, &b));
    delete_node(&mut doc, &a);
    assert_eq!(doc.nodes.len(), 1);
    assert_tree_invariants(&doc);

    update_folder_name(&mut doc, "root", "   ");
    assert_eq!(
        match doc.nodes.get("root") {
            Some(CollectionNode::Folder { name, .. }) => name.as_str(),
            _ => "",
        },
        "未命名收藏夹"
    );
}

#[test]
fn normalize_deleted_map_prunes_old_entries_and_limits_size() {
    let now = now_ms();
    let mut map = serde_json::Map::new();
    for index in 0..900u64 {
        map.insert(format!("k{index}"), Value::from(now - (index % 100)));
    }
    map.insert(
        "old".to_string(),
        Value::from(now.saturating_sub(31 * 24 * 60 * 60 * 1000)),
    );
    let deleted = normalize_deleted_map(Some(Value::Object(map)));
    assert_eq!(deleted.len(), 800);
    assert!(!deleted.contains_key("old"));
    assert!(deleted.values().all(|value| *value > 0));
}

#[test]
fn internal_copy_window_uses_poll_interval_floor() {
    assert!(!within_internal_window(&empty_internal_copy(), 1000));
    let marker = internal_copy("text");
    assert!(within_internal_window(&marker, 200));
    let expired = InternalCopyMarker {
        item_type: "text".to_string(),
        at: now_ms().saturating_sub(5000),
    };
    assert!(!within_internal_window(&expired, 200));
}

#[test]
fn temp_dir_guard_cleans_itself() {
    let path = {
        let dir = TempDir::new("domain");
        let path = dir.path().to_path_buf();
        std::fs::write(path.join("probe.txt"), b"x").expect("写入探针文件");
        path
    };
    assert!(!path.exists());
}

proptest! {
    #![proptest_config(prop_config())]

    #[test]
    fn normalize_settings_is_clamped_and_idempotent(raw in arb_json_value()) {
        let settings = normalize_settings(Some(raw));
        prop_assert!((200..=15_000).contains(&settings.poll_interval));
        prop_assert!((10..=1000).contains(&settings.max_history));
        prop_assert!((1..=50).contains(&settings.collapse_lines));
        let again = normalize_settings(Some(serde_json::to_value(&settings).unwrap()));
        prop_assert_eq!(again, settings);
    }

    #[test]
    fn normalize_history_items_respects_limit_and_uniqueness(
        raw in prop::collection::vec(arb_json_value(), 0..30),
        limit in 0usize..40,
    ) {
        let items = normalize_history_items(Some(Value::Array(raw)), limit);
        prop_assert!(items.len() <= limit);
        let mut keys = HashSet::new();
        for item in &items {
            prop_assert!(!item.content.trim().is_empty());
            prop_assert!(item.time > 0);
            prop_assert!(keys.insert(history_uniq_key(item)));
            if item.item_type == "files" {
                prop_assert!(item.files.as_ref().map(|files| !files.is_empty()).unwrap_or(false));
            }
        }
    }

    #[test]
    fn merge_history_items_sorts_and_keeps_latest(
        primary in prop::collection::vec(arb_history_item(), 0..15),
        secondary in prop::collection::vec(arb_history_item(), 0..15),
        limit in 0usize..20,
    ) {
        let mut latest: HashMap<String, u64> = HashMap::new();
        for item in primary.iter().chain(secondary.iter()) {
            let entry = latest.entry(history_uniq_key(item)).or_insert(item.time);
            *entry = (*entry).max(item.time);
        }
        let merged = merge_history_items(primary, secondary, limit);
        prop_assert!(merged.len() <= limit);
        prop_assert_eq!(merged.len(), latest.len().min(limit));
        for window in merged.windows(2) {
            prop_assert!(window[0].time >= window[1].time);
        }
        let mut keys = HashSet::new();
        for item in &merged {
            let key = history_uniq_key(item);
            prop_assert!(keys.insert(key.clone()));
            prop_assert_eq!(Some(&item.time), latest.get(&key));
        }
    }

    #[test]
    fn ensure_collections_returns_single_root_tree(raw in arb_json_value()) {
        let doc = ensure_collections(Some(raw));
        assert_tree_invariants(&doc);
        let again = ensure_collections(Some(serde_json::to_value(&doc).unwrap()));
        prop_assert_eq!(again, doc);
    }

    #[test]
    fn collection_operation_sequences_preserve_tree(ops in prop::collection::vec(arb_op(), 0..30)) {
        let mut doc = ensure_collections(None);
        for op in &ops {
            apply_op(&mut doc, op);
        }
        assert_tree_invariants(&doc);
    }

    #[test]
    fn normalize_deleted_map_keeps_recent_positive_values(raw in arb_json_value()) {
        let now = now_ms();
        let deleted = normalize_deleted_map(Some(raw));
        prop_assert!(deleted.len() <= 800);
        let cutoff = now.saturating_sub(30 * 24 * 60 * 60 * 1000);
        for value in deleted.values() {
            prop_assert!(*value > 0);
            prop_assert!(*value >= cutoff);
        }
    }

    #[test]
    fn history_uniq_key_depends_on_type_and_content(
        left_type in "[a-z]{0,8}",
        left_content in any::<String>(),
        right_type in "[a-z]{0,8}",
        right_content in any::<String>(),
    ) {
        let left = ClipboardHistoryItem {
            item_type: left_type,
            content: left_content,
            time: 1,
            path: None,
            files: None,
        };
        let right = ClipboardHistoryItem {
            item_type: right_type,
            content: right_content,
            time: 1,
            path: None,
            files: None,
        };
        prop_assert_eq!(
            history_uniq_key(&left) == history_uniq_key(&right),
            left.item_type == right.item_type && left.content == right.content
        );
    }
}
