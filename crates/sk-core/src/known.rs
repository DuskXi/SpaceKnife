//! The known places a path leads through (docs/class-tree-and-places.md, section 3): which of its
//! folders together are something somebody knows, such as Steam's library.

use sk_protocol::known::PathMarks;
use sk_store::{NodeId, Nodes};

/// A path in parts, the drive (`C:\`, `\\server\share\`) or "/" first.
pub fn parts(path: &str) -> Vec<String> {
    let unix = path.starts_with('/');
    let split = |c: char| c == '/' || c == '\\' && !unix;
    let (root, rest) = if unix {
        ("/", &path[1..])
    } else if let Some(net) = path.strip_prefix(r"\\") {
        // a server and its share are one place
        let mut ends = net.match_indices(split);
        let end = ends.nth(1).map_or(path.len(), |(i, _)| i + 3);
        path.split_at(end)
    } else if path.as_bytes().get(1) == Some(&b':') {
        path.split_at(path.len().min(3))
    } else {
        ("", path)
    };
    let root = (!root.is_empty()).then(|| root.to_owned());
    root.into_iter()
        .chain(
            rest.split(split)
                .filter(|p| !p.is_empty())
                .map(str::to_owned),
        )
        .collect()
}

/// What is known of an item's path.
pub fn marks(nodes: &Nodes, node: NodeId) -> PathMarks {
    let path = nodes.path_printable(node);
    PathMarks {
        node: Some(node),
        parts: parts(&path),
        path,
        spans: Vec::new(),
    }
}

/// What is known of a path by its names alone.
pub fn marks_of_text(path: &str) -> PathMarks {
    PathMarks {
        node: None,
        parts: parts(path),
        path: path.to_owned(),
        spans: Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::parts;

    #[test]
    fn a_path_in_parts() {
        let is = |path: &str, want: &[&str]| assert_eq!(parts(path), want, "{path}");
        is(r"C:\Users\lenny\a b", &[r"C:\", "Users", "lenny", "a b"]);
        is(r"C:\", &[r"C:\"]);
        is("C:/Games/x/", &["C:/", "Games", "x"]);
        is(
            "/home/lenny/odd\\name",
            &["/", "home", "lenny", "odd\\name"],
        );
        is("/", &["/"]);
        is(r"\\nas\media\films\a", &[r"\\nas\media\", "films", "a"]);
        is(r"\\nas\media", &[r"\\nas\media"]);
        is("", &[]);
    }
}
