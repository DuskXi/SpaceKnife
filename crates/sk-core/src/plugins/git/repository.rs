//! The address of a repository as a user types it, and as it is kept and compared.

use std::fmt;

use crate::i18n::t;
use crate::plugins::address::{Address, Reach};
use crate::tr;

/// Hosts that take a repository's name in any case for the same one.
const ANY_CASE: [&str; 4] = ["github.com", "gitee.com", "gitlab.com", "codeberg.org"];

/// `https://github.com/lenny/tools#plugins/ai`: a repository, and the plugin's folder in it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Repository {
    /// scheme, host and path, without `.git` and slashes at the end
    pub url: String,
    /// "" for the top
    pub folder: String,
}

impl Repository {
    /// The error is for the user. `local` lets tests use a server on this computer.
    pub fn parse(text: &str, local: bool) -> Result<Repository, String> {
        let text = text.trim();
        let (url, folder) = text.split_once('#').unwrap_or((text, ""));
        let a = Address::parse(url)?;
        if !(a.https || local && a.ip().is_some_and(|ip| ip.is_loopback())) {
            return Err(tr!("仓库地址要以 https:// 开头"));
        }
        let url = a.url();
        let url = url.strip_suffix(".git").unwrap_or(&url).to_owned();
        // one repository, one spelling: `to%6fls` is `tools` to the host, and another text here
        if url.contains(['%', ';']) {
            return Err(tr!("仓库地址里不能有 % 和 ;，也不能有英文以外的字"));
        }
        if url.matches('/').count() < 3 {
            return Err(tr!(
                "这不是仓库的地址：要写到仓库那一级，例如 https://github.com/lenny/tools"
            ));
        }
        let folder = folder.trim_matches('/');
        let plain = |s: &str| {
            !s.is_empty()
                && s != "."
                && s != ".."
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-+@()= ".contains(&b))
        };
        if folder.len() > 180 || !(folder.is_empty() || folder.split('/').all(plain)) {
            return Err(tr!("# 后面要写插件在仓库里的文件夹，例如 #plugins/ai"));
        }
        Ok(Repository {
            url,
            folder: folder.to_owned(),
        })
    }

    /// Whether the user's proxy to GitHub is for it.
    pub fn on_github(&self) -> bool {
        self.address()
            .is_ok_and(|a| a.https && a.host == "github.com" && a.port == 443)
    }

    pub fn address(&self) -> Result<Address, String> {
        Address::parse(&self.url)
    }

    /// The same text, the same repository and folder, however they were typed.
    pub fn owner(&self) -> String {
        owner(&self.url, &self.folder)
    }

    /// Where a request for this repository was sent on to: the same one by another spelling (`.git`
    /// added, another case), or None: elsewhere. `service` is what was asked for below it.
    pub fn moved_to(&self, location: &str, service: &str) -> Moved {
        let to = location.split('?').next().unwrap_or("");
        let Some(to) = to.strip_suffix(service) else {
            return Moved::Elsewhere(String::new());
        };
        // (without a host: on the same one)
        let whole = match (to.strip_prefix('/'), self.address()) {
            (Some(path), Ok(a)) if !path.starts_with('/') => {
                let scheme = if a.https { "https" } else { "http" };
                format!("{scheme}://{}/{path}", a.authority())
            }
            _ => to.to_owned(),
        };
        let local = self
            .address()
            .is_ok_and(|a| a.ip().is_some_and(|ip| ip.is_loopback()));
        let Ok(there) = Repository::parse(&whole, local) else {
            return Moved::Elsewhere(String::new());
        };
        let host = |r: &Repository| r.address().map(|a| (a.https, a.authority())).ok();
        if host(&there) != host(self) {
            Moved::Elsewhere(there.url)
        } else if owner(&there.url, "") == owner(&self.url, "") {
            Moved::Same(whole)
        } else {
            Moved::Renamed(there.url)
        }
    }
}

/// The setting for a proxy to GitHub: "" for none, else an `https://` address that takes GitHub's
/// whole address after it. As it is kept; the error is for the user.
pub fn proxy(text: &str, local: bool) -> Result<String, String> {
    let text = text.trim();
    if text.is_empty() {
        return Ok(String::new());
    }
    let a = Address::parse(text)?;
    if !(a.https || local && a.ip().is_some_and(|ip| ip.is_loopback())) {
        return Err(tr!("反代的地址要以 https:// 开头"));
    }
    if a.host == "github.com" {
        return Err(tr!("这里填反代的地址，不是 GitHub 的"));
    }
    Ok(format!("{}/", a.url()))
}

/// What a redirect says.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Moved {
    /// the same repository: ask there (as written)
    Same(String),
    /// another repository on the same host: renamed, or somebody else's by now
    Renamed(String),
    /// another host, or nothing that can be read
    Elsewhere(String),
}

/// What an id installed from a repository belongs to.
pub fn owner(url: &str, folder: &str) -> String {
    let any_case = Address::parse(url).is_ok_and(|a| ANY_CASE.contains(&a.host.as_str()));
    let url = if any_case {
        url.to_lowercase()
    } else {
        url.to_owned()
    };
    format!("repository {url}#{folder}")
}

/// Whether a repository may be asked at a machine of this kind.
pub fn may_ask(a: &Address, reach: Reach, local: bool) -> bool {
    match reach {
        Reach::Public => a.https,
        Reach::Loopback => local,
        Reach::Lan => false,
    }
}

impl fmt::Display for Repository {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.url)?;
        if !self.folder.is_empty() {
            write!(f, "#{}", self.folder)?;
        }
        Ok(())
    }
}

/// How a repository that was sent elsewhere is told to the user.
pub fn moved_text(to: &str) -> String {
    if to.is_empty() {
        t("仓库的主机把请求转到了别处，没有跟过去").to_owned()
    } else {
        tr!(
            "这个仓库现在在 {url}。可能只是改了名，也可能换了主人：确定要用就填这个新地址",
            url = to
        )
    }
}
