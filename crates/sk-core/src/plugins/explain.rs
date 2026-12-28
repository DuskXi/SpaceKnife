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
        Permission::ScanStart => "能扫描这台电脑上的文件夹，看到有哪些盘",
        Permission::SnapshotsRead => "能看到以前保存的扫描",
        Permission::BasketStage => "能看到删除篮里有什么，也能往里放东西；它不能删除，删不删由你",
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
        let net = may(Permission::Net);
        if net {
            let to: Vec<String> = m
                .endpoints
                .iter()
                .map(|e| match address(&e.id) {
                    Some((a, Reach::Loopback)) => {
                        tr!("{host}（在这台电脑上）", host = a.authority())
                    }
                    Some((a, Reach::Lan)) => tr!("{host}（在局域网里）", host = a.authority()),
                    Some((a, Reach::Public)) => a.authority(),
                    None => tr!("你填的地址「{title}」", title = e.title.shown()),
                })
                .collect();
            add(
                NoticeKind::Send,
                tr!("它会联网，只到：{hosts}。", hosts = to.join(t("、"))),
                if sees {
                    t("上面这些都可能被发过去。").to_owned()
                } else {
                    none()
                },
            );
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
        if may(Permission::BasketStage) {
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
                verified,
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
                    if *verified || tag.is_empty() {
                        none()
                    } else {
                        t("没有核对过是不是作者发布的那一份。").to_owned()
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
        let e = m.endpoint(id).filter(|e| !e.url.is_empty())?;
        Some((Address::parse(&e.url).ok()?, Reach::Public))
    }
}
