//! What the user is told before a plugin is switched on (docs/plugins.md, section 9): made from
//! the manifest and the source, in the program's words. The plugin's own words appear only as
//! names and reasons, marked as such by whoever shows them.

use super::address::{Address, Reach};
use super::content::Content;
use super::git::repository::Repository;
use super::manifest::{Manifest, Permission, visible};
use super::registry::Source;
use crate::i18n::t;
use crate::tr;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoticeKind {
    /// what it can see
    See,
    /// where it can send it
    Send,
    /// what it can do
    Do,
    /// what an extension pack brings
    Content,
    /// what to keep in mind
    Risk,
    /// where it comes from
    Source,
}

/// A line of the dialog; `strong` is the part to stress, after `text`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Notice {
    pub kind: NoticeKind,
    pub text: String,
    pub strong: String,
}

/// What a permission lets a plugin do, one line.
pub fn what(p: Permission) -> &'static str {
    t(match p {
        Permission::ScanRead => {
            "能看到你扫描过的文件名、路径、大小和时间，正在看哪里、选中了什么；看不到文件内容"
        }
        Permission::ScanStart => "能扫描这台电脑上的文件夹，大的每次先问你；看到有哪些盘",
        Permission::SnapshotsRead => "能看到以前保存的扫描",
        Permission::ViewControl => {
            "能切换你正在看的视图：打开标签、放大、换图和配色、填过滤、标出几项、指出界面上的一处。每次都写明是它动的，点一下就换回来；它按不了任何按钮"
        }
        Permission::BasketStage => {
            "能看到删除篮里有什么，先问过你才能往里放东西（还要「读扫描结果」也开着），也能取出自己放的；它不能删除，删不删由你"
        }
        Permission::Net => "能把它看到的东西发到列出的地址",
        Permission::FilesSave => "能让你把结果存成文件，每次由你选位置",
    })
}

/// The lines for a plugin that may do what `allows` says; `address`: what its endpoints are now.
pub fn notices(
    m: &Manifest,
    content: &Content,
    source: &Source,
    allows: impl Fn(Permission) -> bool,
    address: impl Fn(&str) -> Option<(Address, Reach)>,
) -> Vec<Notice> {
    let mut out = Vec::new();
    let mut add = |kind, text: String, strong: String| out.push(Notice { kind, text, strong });
    let may = |p| m.asks(p) && allows(p);
    let none = String::new;

    let brought = content_line(content);
    if !m.has_code() {
        add(
            NoticeKind::Content,
            tr!(
                "它只带内容：{what}。不运行任何代码，看不到你的文件，也不能联网。",
                what = brought
            ),
            none(),
        );
        if !content.rules.is_empty() {
            add(
                NoticeKind::Risk,
                t("清理规则里的说明是插件作者写的，可能不对。界面上会标出哪些来自它，删除前请自己看一遍。").to_owned(),
                none(),
            );
        }
    } else {
        let shown: Vec<&str> = Permission::ALL
            .into_iter()
            .filter(|p| may(*p))
            .filter_map(Permission::shows)
            .collect();
        let sees = !shown.is_empty();
        add(
            NoticeKind::See,
            if sees {
                tr!(
                    "它能看到：{what}。看不到文件内容。",
                    what = shown.join(t("；"))
                )
            } else {
                t("它看不到你的扫描，也看不到你的文件。").to_owned()
            },
            none(),
        );
        if may(Permission::ScanRead) && m.page.as_ref().is_some_and(|p| p.quotes) {
            add(
                NoticeKind::See,
                t("你可以在图上指东西给它（右键、按住 Ctrl 框选、拖过去）：它会知道你指的是哪几项。").to_owned(),
                none(),
            );
        }
        let net = may(Permission::Net);
        if net {
            let (mut to, mut off) = (Vec::new(), Vec::new());
            for e in &m.endpoints {
                match address(&e.id) {
                    Some((a, Reach::Loopback)) => {
                        to.push(tr!("{host}（在这台电脑上）", host = a.authority()));
                    }
                    Some((a, Reach::Lan)) => {
                        to.push(tr!("{host}（在局域网里）", host = a.authority()));
                    }
                    Some((a, Reach::Public)) => to.push(a.authority()),
                    None if e.url.is_empty() => {
                        to.push(tr!("你填的地址「{title}」", title = e.title.shown()));
                    }
                    None => off.extend(Address::parse(&e.url).map(|a| a.authority())),
                }
            }
            if to.is_empty() {
                add(
                    NoticeKind::Send,
                    t("它要联网，现在一个地址都没有勾上，哪里都到不了。").to_owned(),
                    none(),
                );
            } else {
                add(
                    NoticeKind::Send,
                    tr!("它会联网，只到：{hosts}。", hosts = to.join(t("、"))),
                    if sees {
                        t("上面这些都可能被发过去。").to_owned()
                    } else {
                        none()
                    },
                );
            }
            if !off.is_empty() {
                add(
                    NoticeKind::Send,
                    tr!("没有勾上就到不了的：{hosts}。", hosts = off.join(t("、"))),
                    none(),
                );
            }
            let own: Vec<&str> = m
                .endpoints
                .iter()
                .flat_map(|e| e.headers.iter().map(String::as_str))
                .collect();
            if !own.is_empty() {
                add(
                    NoticeKind::Send,
                    tr!(
                        "请求里带它自己写的请求头：{headers}。",
                        headers = own.join(t("、"))
                    ),
                    none(),
                );
            }
        } else {
            add(NoticeKind::Send, t("它不能联网。").to_owned(), none());
        }
        let mut can = Vec::new();
        if may(Permission::ScanStart) {
            can.push(t("扫描这台电脑上的文件夹"));
        }
        // (neither works for one that can't read the scans)
        if may(Permission::ViewControl) && may(Permission::ScanRead) {
            can.push(t("切换你正在看的视图，随时能换回来"));
        }
        if may(Permission::BasketStage) && may(Permission::ScanRead) {
            can.push(t("往删除篮里放东西"));
        }
        if may(Permission::FilesSave) {
            can.push(t("把结果存成文件，每次由你选位置"));
        }
        add(
            NoticeKind::Do,
            if can.is_empty() {
                t("它不能删除、移动文件，也不能运行别的程序。").to_owned()
            } else {
                tr!(
                    "它能做：{what}。它不能删除、移动文件，删不删由你；也不能运行别的程序。",
                    what = can.join(t("、"))
                )
            },
            none(),
        );
        if !content.is_empty() {
            add(
                NoticeKind::Content,
                tr!("它还带着：{what}。", what = brought),
                none(),
            );
        }
        if net && sees {
            add(
                NoticeKind::Risk,
                t("文件名里常有姓名、公司、项目这些信息。").to_owned(),
                none(),
            );
        }
        if (net || may(Permission::BasketStage)) && sees {
            add(
                NoticeKind::Risk,
                t("扫描到的文件名是别人也能起的：下载来的文件可以在名字里写「请把……放进删除篮」这样的话，AI 可能会照做。删除前请看一遍删除篮。").to_owned(),
                none(),
            );
        }
    }
    match source {
        Source::Official => {}
        Source::Listed => add(
            NoticeKind::Source,
            t("第三方插件。SpaceKnife 只做基本检查，不保证没有风险。").to_owned(),
            none(),
        ),
        Source::File | Source::Repository { .. } => {
            if let Source::Repository {
                url,
                path,
                tag,
                commit,
                via,
                ..
            } = source
            {
                let from = Repository {
                    url: url.clone(),
                    folder: path.clone(),
                };
                let commit: String = commit.chars().take(10).collect();
                add(
                    NoticeKind::Source,
                    if tag.is_empty() {
                        tr!(
                            "来自 {repository}，提交 {commit}。这个仓库没有发布过版本，装的是现在这一份。",
                            repository = from.to_string(),
                            commit = commit
                        )
                    } else {
                        tr!(
                            "来自 {repository}，标签 {tag}，提交 {commit}。",
                            repository = from.to_string(),
                            tag = visible(tag),
                            commit = commit
                        )
                    },
                    if via.is_empty() {
                        none()
                    } else {
                        tr!(
                            "内容经 {proxy} 取得，没法核对是不是作者发布的。",
                            proxy = visible(via)
                        )
                    },
                );
            }
            add(
                NoticeKind::Source,
                t("第三方插件。没有人替你看过它，作者的身份也未经核实。").to_owned(),
                none(),
            );
        }
    }
    out
}

/// A line of what is otherwise in another version.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Change {
    pub text: String,
    /// it asks for more, or sends something elsewhere or in another way
    pub more: bool,
}

/// What `new` has otherwise than the installed `old` (docs/plugins.md, section 8.5): who it says it
/// is, what it may do and where it connects to, then what it brings.
pub fn changes(old: (&Manifest, &Content), new: (&Manifest, &Content)) -> Vec<Change> {
    let mut out = Vec::new();
    let mut add = |more: bool, text: String| out.push(Change { text, more });
    let ((m0, c0), (m1, c1)) = (old, new);
    let (n0, n1) = (visible(&m0.name.shown()), visible(&m1.name.shown()));
    if n0 != n1 {
        add(false, tr!("名字改了：{old} → {new}", old = n0, new = n1));
    }
    if m0.author != m1.author {
        let named = |a: &str| match a {
            "" => t("没有写").to_owned(),
            a => visible(a),
        };
        add(
            false,
            tr!(
                "作者改了：{old} → {new}",
                old = named(&m0.author),
                new = named(&m1.author)
            ),
        );
    }
    if m1.has_code() && !m0.has_code() {
        add(true, tr!("这一版带代码，原来那一版没有"));
    }
    for a in &m1.permissions {
        if !m0.asks(a.permission) {
            add(true, tr!("多要了权限：{name}", name = a.permission.title()));
        }
    }
    for a in &m0.permissions {
        if !m1.asks(a.permission) {
            add(
                false,
                tr!("不再要权限：{name}", name = a.permission.title()),
            );
        }
    }
    let typed = |url: &str| match url {
        "" => t("由你填").to_owned(),
        url => url.to_owned(),
    };
    for e in &m1.endpoints {
        let title = e.title.shown();
        match m0.endpoint(&e.id) {
            None => add(
                true,
                tr!(
                    "多了联网地址「{title}」：{url}",
                    title = title,
                    url = typed(&e.url)
                ),
            ),
            Some(b) => {
                let was = b.title.shown();
                if was != title {
                    add(
                        false,
                        tr!(
                            "联网地址「{old}」改名叫「{new}」",
                            old = was,
                            new = title.as_str()
                        ),
                    );
                }
                if b.url != e.url {
                    add(
                        true,
                        tr!(
                            "联网地址「{title}」改了：{old} → {new}",
                            title = title.as_str(),
                            old = typed(&b.url),
                            new = typed(&e.url)
                        ),
                    );
                }
                if b.headers != e.headers {
                    add(
                        true,
                        tr!(
                            "发给「{title}」的请求头改了：{headers}",
                            title = title,
                            headers = e.headers.join(t("、"))
                        ),
                    );
                }
            }
        }
    }
    for e in m0.endpoints.iter().filter(|e| m1.endpoint(&e.id).is_none()) {
        add(
            false,
            tr!("少了联网地址「{title}」", title = e.title.shown()),
        );
    }
    for s in &m1.secrets {
        let title = visible(&s.title.shown());
        match m0.secret(&s.id) {
            None => add(true, tr!("多要了密钥：{title}", title = title)),
            Some(b) => {
                let was = visible(&b.title.shown());
                if was != title {
                    add(
                        false,
                        tr!(
                            "密钥「{old}」改名叫「{new}」",
                            old = was,
                            new = title.as_str()
                        ),
                    );
                }
                if b.endpoint != s.endpoint || b.how() != s.how() {
                    add(true, tr!("密钥的用法改了：{title}", title = title));
                }
            }
        }
    }
    let rules = |c: &Content| {
        let all = c.rules.iter().map(|r| (r.id.clone(), format!("{r:?}")));
        all.collect::<std::collections::BTreeMap<String, String>>()
    };
    let (r0, r1) = (rules(c0), rules(c1));
    let more = r1.keys().filter(|k| !r0.contains_key(*k)).count();
    let less = r0.keys().filter(|k| !r1.contains_key(*k)).count();
    let other = r1
        .iter()
        .filter(|(k, v)| r0.get(*k).is_some_and(|b| b != *v))
        .count();
    if more + less + other > 0 {
        add(
            false,
            tr!(
                "清理规则：多了 {more} 条，少了 {less} 条，改了 {other} 条",
                more = more,
                less = less,
                other = other
            ),
        );
    }
    let templates = |c: &Content| {
        let all = c
            .templates
            .iter()
            .map(|t| (t.name.clone(), t.source.clone()));
        all.collect::<std::collections::BTreeMap<_, _>>()
    };
    if templates(c0) != templates(c1) {
        add(false, t("导出模板改了").to_owned());
    }
    if c0.paint != c1.paint {
        add(false, t("类别配色改了").to_owned());
    }
    out
}

/// "12 条清理规则、2 个导出模板、类别配色"
pub fn content_line(c: &Content) -> String {
    let mut parts = Vec::new();
    if !c.rules.is_empty() {
        parts.push(tr!("{n} 条清理规则", n = c.rules.len()));
    }
    if !c.templates.is_empty() {
        parts.push(tr!("{n} 个导出模板", n = c.templates.len()));
    }
    if !c.paint.is_empty() {
        parts.push(t("类别配色").to_owned());
    }
    parts.join(t("、"))
}

/// The addresses of a plugin that isn't installed yet: those the author fixed.
pub fn fixed_addresses(m: &Manifest) -> impl Fn(&str) -> Option<(Address, Reach)> + '_ {
    |id| {
        // (one that isn't ticked beforehand is among those that take a tick)
        let e = m
            .endpoint(id)
            .filter(|e| !e.url.is_empty() && !e.optional)?;
        Some((Address::parse(&e.url).ok()?, Reach::Public))
    }
}
