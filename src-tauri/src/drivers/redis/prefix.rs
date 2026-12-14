use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrefixTreeEntry {
    pub name: String,
    pub full_prefix: String,
    pub is_leaf: bool,
    pub key_count: usize,
}

/// Groups a flat list of Redis keys under `parent_prefix` using `delimiter` (default `:`).
/// Returns child prefix branches first (sorted lexicographically), followed by leaf keys.
pub fn group_keys_at_prefix(
    keys: &[String],
    parent_prefix: &str,
    delimiter: &str,
) -> Vec<PrefixTreeEntry> {
    let delim = if delimiter.is_empty() { ":" } else { delimiter };
    let mut branch_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut leaves: BTreeSet<String> = BTreeSet::new();

    for key in keys {
        let remainder = if parent_prefix.is_empty() {
            key.as_str()
        } else {
            let expected_head = format!("{parent_prefix}{delim}");
            if let Some(rest) = key.strip_prefix(&expected_head) {
                rest
            } else {
                continue;
            }
        };

        if let Some((head, _tail)) = remainder.split_once(delim) {
            if head.is_empty() {
                leaves.insert(key.clone());
            } else {
                *branch_counts.entry(head.to_string()).or_insert(0) += 1;
            }
        } else {
            leaves.insert(key.clone());
        }
    }

    let mut out = Vec::with_capacity(branch_counts.len() + leaves.len());
    for (segment, count) in branch_counts {
        let full_prefix = if parent_prefix.is_empty() {
            segment.clone()
        } else {
            format!("{parent_prefix}{delim}{segment}")
        };
        out.push(PrefixTreeEntry {
            name: segment,
            full_prefix,
            is_leaf: false,
            key_count: count,
        });
    }

    for key in leaves {
        let display = if parent_prefix.is_empty() {
            key.clone()
        } else {
            let expected_head = format!("{parent_prefix}{delim}");
            key.strip_prefix(&expected_head)
                .unwrap_or(key.as_str())
                .to_string()
        };
        out.push(PrefixTreeEntry {
            name: display,
            full_prefix: key,
            is_leaf: true,
            key_count: 1,
        });
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_flat_keys_into_hierarchical_prefixes() {
        let keys = vec![
            "user:1001:profile".to_string(),
            "user:1001:sessions".to_string(),
            "user:1002:profile".to_string(),
            "session:abc".to_string(),
            "healthcheck".to_string(),
        ];

        let root = group_keys_at_prefix(&keys, "", ":");
        assert_eq!(
            root,
            vec![
                PrefixTreeEntry {
                    name: "session".to_string(),
                    full_prefix: "session".to_string(),
                    is_leaf: false,
                    key_count: 1,
                },
                PrefixTreeEntry {
                    name: "user".to_string(),
                    full_prefix: "user".to_string(),
                    is_leaf: false,
                    key_count: 3,
                },
                PrefixTreeEntry {
                    name: "healthcheck".to_string(),
                    full_prefix: "healthcheck".to_string(),
                    is_leaf: true,
                    key_count: 1,
                },
            ]
        );

        let user_level = group_keys_at_prefix(&keys, "user", ":");
        assert_eq!(
            user_level,
            vec![
                PrefixTreeEntry {
                    name: "1001".to_string(),
                    full_prefix: "user:1001".to_string(),
                    is_leaf: false,
                    key_count: 2,
                },
                PrefixTreeEntry {
                    name: "1002".to_string(),
                    full_prefix: "user:1002".to_string(),
                    is_leaf: false,
                    key_count: 1,
                },
            ]
        );

        let u1001_level = group_keys_at_prefix(&keys, "user:1001", ":");
        assert_eq!(
            u1001_level,
            vec![
                PrefixTreeEntry {
                    name: "profile".to_string(),
                    full_prefix: "user:1001:profile".to_string(),
                    is_leaf: true,
                    key_count: 1,
                },
                PrefixTreeEntry {
                    name: "sessions".to_string(),
                    full_prefix: "user:1001:sessions".to_string(),
                    is_leaf: true,
                    key_count: 1,
                },
            ]
        );
    }
}
