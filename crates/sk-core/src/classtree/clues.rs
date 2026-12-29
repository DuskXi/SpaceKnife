//! What files are whose extension several languages share, told by what lies beside them
//! (docs/class-tree-and-places.md, section 2.3): in their own folder, else in the ones next to it
//! (`include` beside `src`), in a project also further up. Names only, nothing is read.

use std::collections::HashMap;
use std::sync::Arc;

use sk_store::{NodeId, Nodes};

use super::base;

/// Bits of what a folder's files speak for.
type Bits = u16;

const CPP: Bits = 1;
const C: Bits = 1 << 1;
const OBJC: Bits = 1 << 2;
const MATLAB: Bits = 1 << 3;
const PERL: Bits = 1 << 4;
const FSHARP: Bits = 1 << 5;
const SHADER: Bits = 1 << 6;
const VERILOG: Bits = 1 << 7;
const VLANG: Bits = 1 << 8;
const MESH: Bits = 1 << 9;
const LISP: Bits = 1 << 10;
const QT: Bits = 1 << 11;
const WEB: Bits = 1 << 12;
/// `.h` and `.m` side by side
const H: Bits = 1 << 13;
const M: Bits = 1 << 14;
/// there is something here to tell
const ASKS: Bits = 1 << 15;
/// what speaks for the folders next to it as well
const FAR: Bits = CPP | C | OBJC | MATLAB | PERL | FSHARP | SHADER | VERILOG | VLANG | MESH | LISP;

const WORDS: &[(Bits, &str)] = &[
    (CPP, "cc cpp cxx hh hpp hxx inl ipp"),
    (C, "c"),
    (OBJC, "mm xib storyboard pbxproj"),
    (MATLAB, "mlx mat slx"),
    (PERL, "pm t pod"),
    (FSHARP, "fsproj fsi fsx"),
    (SHADER, "vs vert frag glsl hlsl"),
    (VERILOG, "sv svh vh"),
    (VLANG, "mod"),
    (MESH, "mtl fbx stl dae 3ds blend"),
    (LISP, "lisp asd lsp"),
    (QT, "qm"),
    (WEB, "tsx js jsx mjs json vue"),
    (H | ASKS, "h"),
    (M | ASKS, "m"),
    (ASKS, "pl fs v cl obj ts mts"),
];

/// An extension that has to ask.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ask {
    H,
    M,
    Pl,
    Fs,
    V,
    Cl,
    Obj,
    Ts,
}

impl Ask {
    pub fn of(ext: &str) -> Option<Ask> {
        Some(match ext {
            "h" => Ask::H,
            "m" => Ask::M,
            "pl" => Ask::Pl,
            "fs" => Ask::Fs,
            "v" => Ask::V,
            "cl" => Ask::Cl,
            "obj" => Ask::Obj,
            "ts" | "mts" => Ask::Ts,
            _ => return None,
        })
    }

    /// What it is as far as `b` tells.
    fn told(self, b: Bits) -> Option<Told> {
        let any = |x: Bits| b & x != 0;
        Some(match self {
            Ask::H if any(CPP) => Told::Cpp,
            Ask::H if any(C) => Told::C,
            Ask::H if any(OBJC) || any(M) && !any(MATLAB) => Told::ObjC,
            Ask::M if any(OBJC) => Told::ObjC,
            Ask::M if any(MATLAB) => Told::Matlab,
            Ask::M if any(H) => Told::ObjC,
            Ask::Pl if any(PERL) => Told::Perl,
            Ask::Fs if any(FSHARP) => Told::Functional,
            Ask::Fs if any(SHADER) => Told::Shader,
            Ask::V if any(VERILOG) => Told::Hardware,
            Ask::V if any(VLANG) => Told::Other,
            Ask::Cl if any(LISP) => Told::Functional,
            Ask::Cl if any(SHADER | C | CPP) => Told::Shader,
            Ask::Obj if any(MESH) => Told::Mesh,
            Ask::Ts if any(QT) && !any(WEB) => Told::Other,
            _ => return None,
        })
    }
}

/// What a file of a shared extension turned out to be.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Told {
    Cpp,
    C,
    ObjC,
    Matlab,
    Perl,
    Functional,
    Shader,
    Hardware,
    Other,
    Mesh,
}

impl Told {
    const ROWS: [(&'static str, &'static str); 10] = [
        ("code", "cpp"),
        ("code", "c"),
        ("code", "objc"),
        ("code", "matlab"),
        ("code", "perl"),
        ("code", "functional"),
        ("code", "shader"),
        ("code", "hardware"),
        ("code", "other-code"),
        ("other", "model3d"),
    ];

    /// The row of the table for each.
    pub fn bases() -> [u8; 10] {
        Told::ROWS.map(|(top, id)| base(top, id))
    }
}

/// What the extensions of a store speak for.
pub struct Words(Vec<Bits>);

impl Words {
    pub fn new(exts: &[Arc<str>]) -> Words {
        let bits = |e: &Arc<str>| {
            let e = e.to_lowercase();
            let mine = WORDS
                .iter()
                .filter(|w| w.1.split(' ').any(|x| x == e.as_str()));
            mine.fold(0, |a, w| a | w.0)
        };
        Words(exts.iter().map(bits).collect())
    }

    #[inline]
    pub fn of(&self, ext: u16) -> u16 {
        self.0.get(ext as usize).copied().unwrap_or(0)
    }
}

/// What the folders of a store speak for.
#[derive(Clone, Default)]
pub struct Clues {
    own: HashMap<NodeId, Bits>,
    /// what lies in a folder and right in the folders in it
    near: HashMap<NodeId, Bits>,
}

impl Clues {
    /// `bits`: of the files right in `folder`, put together.
    pub fn put(&mut self, nodes: &Nodes, folder: NodeId, bits: u16) {
        if bits & (FAR | ASKS) == 0 {
            return;
        }
        self.own.insert(folder, bits);
        let far = bits & FAR;
        if far != 0 {
            *self.near.entry(folder).or_default() |= far;
            let up = nodes.parent(folder);
            if up > 0 {
                *self.near.entry(up as NodeId).or_default() |= far;
            }
        }
    }

    /// Asks the folders in a folder that has another row than when they were put.
    pub fn gather(&mut self, nodes: &Nodes, folder: NodeId) {
        let own = nodes.children(folder).filter_map(|c| self.own.get(&c));
        let far = own.fold(0, |a, b| a | b & FAR);
        if far != 0 {
            *self.near.entry(folder).or_default() |= far;
        }
    }

    /// Before a folder is listed again.
    pub fn ask_again(&mut self, folder: NodeId) {
        self.own.remove(&folder);
    }

    pub fn forget(&mut self, folder: NodeId) {
        self.own.remove(&folder);
        self.near.remove(&folder);
    }

    /// What the files that `ask` in `folder` are. `in_project`: the folder is in one.
    pub fn told(
        &self,
        nodes: &Nodes,
        folder: NodeId,
        ask: Ask,
        in_project: impl Fn(NodeId) -> bool,
    ) -> Option<Told> {
        let own = self.own.get(&folder).copied().unwrap_or(0);
        if let Some(t) = ask.told(own) {
            return Some(t);
        }
        let mut at = folder;
        for step in 0..5 {
            let up = nodes.parent(at);
            // (what lies side by side in a drive has nothing to do with each other)
            let alone = step > 0 || up > 0 && nodes.parent(up as NodeId) <= 0;
            if up <= 0 || alone && !in_project(up as NodeId) {
                return None;
            }
            at = up as NodeId;
            if let Some(b) = self.near.get(&at)
                && let Some(t) = ask.told(*b)
            {
                return Some(t);
            }
        }
        None
    }
}
