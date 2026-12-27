use super::{make_id, now_ms};
use crate::model::{CollectionItemContent, CollectionNode, CollectionsDoc};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

fn empty_collections_doc() -> CollectionsDoc {
    let now = now_ms();
    let root_id = "root".to_string();
    let mut nodes = BTreeMap::new();
    nodes.insert(
        root_id.clone(),
        CollectionNode::Folder {
            id: root_id.clone(),
            name: "收藏夹".to_string(),
            children: Vec::new(),
            created_at: now,
            updated_at: now,
        },
    );
    CollectionsDoc {
        version: 2,
        root_id,
        nodes,
    }
}

/// 归一化收藏结构为「以 rootId 为根的单根树」：
/// 子引用去重、丢弃悬空引用与非首父引用，不可达节点整体剔除。
pub fn ensure_collections(raw: Option<Value>) -> CollectionsDoc {
    let Some(value) = raw else {
        return empty_collections_doc();
    };
    let value = normalize_collections_value(value);
    let Ok(doc) = serde_json::from_value::<CollectionsDoc>(value) else {
        return empty_collections_doc();
    };
    sanitize_collections_doc(doc)
}

fn sanitize_collections_doc(doc: CollectionsDoc) -> CollectionsDoc {
    let root_id = doc.root_id.clone();
    let source = doc.nodes;
    if !matches!(source.get(&root_id), Some(CollectionNode::Folder { .. })) {
        return empty_collections_doc();
    }

    let mut reachable = HashSet::new();
    let mut parent_of: HashMap<String, String> = HashMap::new();
    let mut queue = VecDeque::new();
    reachable.insert(root_id.clone());
    queue.push_back(root_id.clone());
    while let Some(folder_id) = queue.pop_front() {
        let Some(CollectionNode::Folder { children, .. }) = source.get(&folder_id) else {
            continue;
        };
        for child in children {
            if !source.contains_key(child) || reachable.contains(child) {
                continue;
            }
            reachable.insert(child.clone());
            parent_of.insert(child.clone(), folder_id.clone());
            queue.push_back(child.clone());
        }
    }

    let mut nodes = BTreeMap::new();
    for (id, node) in source {
        if !reachable.contains(&id) {
            continue;
        }
        let normalized = match node {
            CollectionNode::Folder {
                name,
                children,
                created_at,
                updated_at,
                ..
            } => {
                let mut seen = HashSet::new();
                CollectionNode::Folder {
                    id: id.clone(),
                    name,
                    children: children
                        .into_iter()
                        .filter(|child| {
                            parent_of.get(child) == Some(&id) && seen.insert(child.clone())
                        })
                        .collect(),
                    created_at,
                    updated_at,
                }
            }
            CollectionNode::Item {
                title,
                content,
                created_at,
                updated_at,
                ..
            } => CollectionNode::Item {
                id: id.clone(),
                title,
                content,
                created_at,
                updated_at,
            },
        };
        nodes.insert(id, normalized);
    }

    CollectionsDoc {
        version: 2,
        root_id,
        nodes,
    }
}

fn normalize_collections_value(mut value: Value) -> Value {
    let Some(doc) = value.as_object_mut() else {
        return value;
    };
    if doc.get("version").and_then(Value::as_u64).unwrap_or(1) < 2 {
        doc.insert("version".to_string(), Value::from(2));
    }
    let Some(nodes) = doc.get_mut("nodes").and_then(Value::as_object_mut) else {
        return value;
    };
    for node in nodes.values_mut() {
        let Some(node_obj) = node.as_object_mut() else {
            continue;
        };
        if node_obj.get("type").and_then(Value::as_str) != Some("item") {
            continue;
        }
        let Some(content) = node_obj.get_mut("content") else {
            continue;
        };
        if let Some(content_obj) = content.as_object_mut() {
            if !content_obj.contains_key("type") && content_obj.contains_key("text") {
                content_obj.insert("type".to_string(), Value::from("text"));
            }
            continue;
        }
        let text = content.as_str().unwrap_or_default().trim().to_string();
        *content = json!({ "type": "text", "text": text });
    }
    value
}

pub fn get_node<'a>(doc: &'a CollectionsDoc, id: &str) -> Option<&'a CollectionNode> {
    doc.nodes.get(id)
}

fn get_node_mut<'a>(doc: &'a mut CollectionsDoc, id: &str) -> Option<&'a mut CollectionNode> {
    doc.nodes.get_mut(id)
}

pub fn is_folder(doc: &CollectionsDoc, id: &str) -> bool {
    matches!(get_node(doc, id), Some(CollectionNode::Folder { .. }))
}

fn build_parent_map(doc: &CollectionsDoc) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for (id, node) in &doc.nodes {
        if let CollectionNode::Folder { children, .. } = node {
            for child in children {
                map.insert(child.clone(), id.clone());
            }
        }
    }
    map
}

pub fn can_move_into(doc: &CollectionsDoc, target_folder_id: &str, moving_id: &str) -> bool {
    if !is_folder(doc, target_folder_id) || target_folder_id == moving_id {
        return false;
    }
    let parent = build_parent_map(doc);
    let mut cur = target_folder_id.to_string();
    while !cur.is_empty() {
        if cur == moving_id {
            return false;
        }
        cur = parent.get(&cur).cloned().unwrap_or_default();
    }
    true
}

fn remove_child(doc: &mut CollectionsDoc, parent_id: &str, child_id: &str) {
    if let Some(CollectionNode::Folder {
        children,
        updated_at,
        ..
    }) = get_node_mut(doc, parent_id)
    {
        children.retain(|id| id != child_id);
        *updated_at = now_ms();
    }
}

fn insert_child(doc: &mut CollectionsDoc, parent_id: &str, child_id: &str, index: Option<usize>) {
    if let Some(CollectionNode::Folder {
        children,
        updated_at,
        ..
    }) = get_node_mut(doc, parent_id)
    {
        children.retain(|id| id != child_id);
        let at = index.unwrap_or(children.len()).min(children.len());
        children.insert(at, child_id.to_string());
        *updated_at = now_ms();
    }
}

pub(super) fn find_parent_id(doc: &CollectionsDoc, child_id: &str) -> Option<String> {
    build_parent_map(doc).get(child_id).cloned()
}

pub fn create_folder(doc: &mut CollectionsDoc, parent_id: &str, name: &str) {
    if !is_folder(doc, parent_id) {
        return;
    }
    let now = now_ms();
    let id = make_id();
    let safe_name = name.trim();
    doc.nodes.insert(
        id.clone(),
        CollectionNode::Folder {
            id: id.clone(),
            name: if safe_name.is_empty() {
                "未命名收藏夹"
            } else {
                safe_name
            }
            .to_string(),
            children: Vec::new(),
            created_at: now,
            updated_at: now,
        },
    );
    insert_child(doc, parent_id, &id, None);
}

pub fn create_item_with_content(
    doc: &mut CollectionsDoc,
    parent_id: &str,
    title: &str,
    content: CollectionItemContent,
) {
    if !is_folder(doc, parent_id) {
        return;
    }
    let now = now_ms();
    let id = make_id();
    let title = normalize_item_title(title);
    doc.nodes.insert(
        id.clone(),
        CollectionNode::Item {
            id: id.clone(),
            title,
            content,
            created_at: now,
            updated_at: now,
        },
    );
    insert_child(doc, parent_id, &id, None);
}

pub fn update_folder_name(doc: &mut CollectionsDoc, folder_id: &str, name: &str) {
    if let Some(CollectionNode::Folder {
        name: folder_name,
        updated_at,
        ..
    }) = get_node_mut(doc, folder_id)
    {
        let safe = name.trim();
        *folder_name = if safe.is_empty() {
            "未命名收藏夹"
        } else {
            safe
        }
        .to_string();
        *updated_at = now_ms();
    }
}

pub fn update_item_content(
    doc: &mut CollectionsDoc,
    item_id: &str,
    title: &str,
    content: CollectionItemContent,
) {
    let Some(CollectionNode::Item {
        title: item_title,
        content: item_content,
        updated_at,
        ..
    }) = get_node_mut(doc, item_id)
    else {
        return;
    };
    *item_title = normalize_item_title(title);
    *item_content = content;
    *updated_at = now_ms();
}

pub fn move_node(
    doc: &mut CollectionsDoc,
    moving_id: &str,
    to_parent_id: &str,
    to_index: Option<usize>,
) {
    if !can_move_into(doc, to_parent_id, moving_id) {
        return;
    }
    let Some(from_parent_id) = find_parent_id(doc, moving_id) else {
        return;
    };
    remove_child(doc, &from_parent_id, moving_id);
    insert_child(doc, to_parent_id, moving_id, to_index);
}

fn delete_node_recursive(doc: &mut CollectionsDoc, node_id: &str) {
    let children = match doc.nodes.get(node_id) {
        Some(CollectionNode::Folder { children, .. }) => children.clone(),
        _ => Vec::new(),
    };
    for child in children {
        delete_node_recursive(doc, &child);
    }
    doc.nodes.remove(node_id);
}

pub fn delete_node(doc: &mut CollectionsDoc, node_id: &str) {
    if node_id.is_empty() || node_id == doc.root_id {
        return;
    }
    if let Some(parent_id) = find_parent_id(doc, node_id) {
        remove_child(doc, &parent_id, node_id);
    }
    delete_node_recursive(doc, node_id);
}

pub fn copy_item(doc: &mut CollectionsDoc, item_id: &str, to_parent_id: &str) {
    let Some(CollectionNode::Item { title, content, .. }) = doc.nodes.get(item_id).cloned() else {
        return;
    };
    create_item_with_content(doc, to_parent_id, &title, content);
}

fn normalize_item_title(title: &str) -> String {
    title.trim().to_string()
}
