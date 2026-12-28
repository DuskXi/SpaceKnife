//! Where a plugin may send requests (docs/plugins.md, sections 7.1 and 7.2): an address the author
//! fixed or the user typed, a path below it, and what kind of machine may be behind it. The
//! connection itself is the server's (`sk_server::plugins::net`): it resolves a name, looks at every
//! address with [`reach_of`], and connects to one it looked at.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use serde::{Deserialize, Serialize};
use url::{Host, Url};

use crate::i18n::t;
use crate::tr;

/// What kind of machine an address is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum Reach {
    Public,
    /// this computer
    Loopback,
    /// the local network
    Lan,
}

/// The kind of an IP address; None for those no request goes to: link-local (a cloud machine's
/// metadata among them), multicast, unspecified, reserved.
pub fn reach_of(ip: IpAddr) -> Option<Reach> {
    match ip {
        IpAddr::V4(v4) => reach_of_v4(v4),
        IpAddr::V6(v6) => reach_of_v6(v6),
    }
}

fn reach_of_v4(ip: Ipv4Addr) -> Option<Reach> {
    let [a, b, c, _] = ip.octets();
    match (a, b, c) {
        (127, ..) => Some(Reach::Loopback),
        (10, ..) | (172, 16..=31, _) | (192, 168, _) | (100, 64..=127, _) => Some(Reach::Lan),
        // "this" network, link-local, protocol assignments, documentation, multicast, reserved
        (0, ..)
        | (169, 254, _)
        | (192, 0, 0 | 2)
        | (198, 51, 100)
        | (203, 0, 113)
        | (224.., ..) => None,
        // 198.18/15 (benchmarks) is what proxies that take over the whole system give every name
        // they stand in for: the public one behind it
        _ => Some(Reach::Public),
    }
}

fn reach_of_v6(ip: Ipv6Addr) -> Option<Reach> {
    if ip == Ipv6Addr::LOCALHOST {
        return Some(Reach::Loopback);
    }
    let s = ip.segments();
    // an IPv4 address in it is what the packets reach in the end
    let inner = |hi: u16, lo: u16| {
        let ([a, b], [c, d]) = (hi.to_be_bytes(), lo.to_be_bytes());
        reach_of_v4(Ipv4Addr::new(a, b, c, d))
    };
    match s {
        [0, 0, 0, 0, 0, 0xffff, hi, lo] => inner(hi, lo), // mapped
        [0, 0, 0, 0, 0, 0, ..] => None,                   // unspecified, compatible (old)
        [0x64, 0xff9b, 0, 0, 0, 0, hi, lo] => inner(hi, lo), // NAT64
        [0x64, 0xff9b, 1, ..] => None,                    // NAT64 of a local network
        [0x2002, hi, lo, ..] => inner(hi, lo),            // 6to4
        [0x2001, 0, ..] => None,                          // Teredo
        [0x2001, 0xdb8, ..] => None,                      // documentation
        // fc00::/18 is not in use (local networks have fd00::/8); proxies stand in for names with
        // it as with 198.18/15
        [0xfc00, second, ..] if second & 0xc000 == 0 => Some(Reach::Public),
        [first, ..] if first & 0xfe00 == 0xfc00 => Some(Reach::Lan),
        // 2000::/3 is what is in use as public; the rest is link-local, multicast, not assigned
        [first, ..] if first & 0xe000 == 0x2000 => Some(Reach::Public),
        _ => None,
    }
}

/// An address requests may go below: scheme, host, port and the start of the path, as they are
/// compared and sent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Address {
    pub https: bool,
    /// a name in lower case (punycode), or an IP address (IPv6 without brackets)
    pub host: String,
    pub port: u16,
    /// "" or "/v1": no slash at the end
    prefix: String,
}

impl Address {
    /// One the user typed, or the manifest's. The error is for the user.
    pub fn parse(text: &str) -> Result<Address, String> {
        let text = text.trim();
        let bad = |why: &'static str| Err(tr!("这个地址不行：{why}", why = t(why)));
        if text.len() > 300
            || text
                .chars()
                .any(|c| c.is_control() || c.is_whitespace() || c == '\\')
        {
            return bad("太长，或者有空格、反斜杠");
        }
        let Ok(url) = Url::parse(text) else {
            return bad("要写成 https://… 或 http://… 的样子");
        };
        let https = match url.scheme() {
            "https" => true,
            "http" => false,
            _ => return bad("要以 https:// 或 http:// 开头"),
        };
        if !url.username().is_empty() || url.password().is_some() {
            return bad("不能带用户名和密码");
        }
        if url.query().is_some() || url.fragment().is_some() {
            return bad("不能带 ? 或 # 后面的部分");
        }
        let host = match url.host() {
            Some(Host::Domain(d)) => d.trim_end_matches('.').to_owned(),
            Some(Host::Ipv4(ip)) => ip.to_string(),
            Some(Host::Ipv6(ip)) => ip.to_string(),
            None => return bad("没有主机名"),
        };
        let prefix = url.path().trim_end_matches('/').to_owned();
        if host.is_empty() || !path_ok(&prefix) {
            return bad("路径里有 ..、// 或者编码过的分隔符");
        }
        Ok(Address {
            https,
            host,
            port: url
                .port_or_known_default()
                .unwrap_or(if https { 443 } else { 80 }),
            prefix,
        })
    }

    /// The IP address the host is, when it isn't a name.
    pub fn ip(&self) -> Option<IpAddr> {
        self.host.parse().ok()
    }

    /// `host` or `host:port`, for the user and the `Host` header.
    pub fn authority(&self) -> String {
        let host = match self.ip() {
            Some(IpAddr::V6(ip)) => format!("[{ip}]"),
            _ => self.host.clone(),
        };
        let usual = if self.https { 443 } else { 80 };
        if self.port == usual {
            host
        } else {
            format!("{host}:{}", self.port)
        }
    }

    /// `https://api.example.com/v1`
    pub fn url(&self) -> String {
        let scheme = if self.https { "https" } else { "http" };
        format!("{scheme}://{}{}", self.authority(), self.prefix)
    }

    /// The path and query of a request to `path` (`chat/completions?x=1`) below this address; None
    /// when it would leave it, or could be read as leaving it.
    pub fn below(&self, path: &str) -> Option<String> {
        let (p, query) = path
            .split_once('?')
            .map_or((path, None), |(p, q)| (p, Some(q)));
        let p = p.strip_prefix('/').unwrap_or(p);
        let whole = if p.is_empty() && !self.prefix.is_empty() {
            self.prefix.clone()
        } else {
            format!("{}/{p}", self.prefix)
        };
        let clean = |s: &str| {
            s.bytes()
                .all(|b| b.is_ascii_graphic() && b != b'#' && b != b'\\')
        };
        if path.len() > 4000 || !clean(path) || !path_ok(&whole) {
            return None;
        }
        Some(match query {
            Some(q) => format!("{whole}?{q}"),
            None => whole,
        })
    }

    /// The path of a request for a whole other address behind this one, as a proxy takes it:
    /// `/https://github.com/a/b.git/info/refs?x=1`.
    pub fn before(&self, url: &str) -> Option<String> {
        let clean = url
            .bytes()
            .all(|b| b.is_ascii_graphic() && b != b'#' && b != b'\\');
        (clean && url.len() < 4000).then(|| format!("{}/{url}", self.prefix))
    }

    /// Whether a machine of this kind may be asked at this address. `http` stays in the house, and
    /// only where nobody outside decides which machine that is: the owner of `nas.example.com` could
    /// point it at the router later. (With `https` the certificate says who it is.)
    pub fn allows(&self, reach: Reach) -> bool {
        self.https || (reach != Reach::Public && self.local_name())
    }

    /// An IP address, or a name only this computer or the local network gives a meaning.
    pub fn local_name(&self) -> bool {
        const LOCAL: [&str; 7] = [
            "localhost",
            "local",
            "lan",
            "home",
            "internal",
            "localdomain",
            "home.arpa",
        ];
        self.ip().is_some()
            || !self.host.contains('.')
            || LOCAL
                .iter()
                .any(|l| self.host.strip_suffix(l).is_some_and(|h| h.ends_with('.')))
    }
}

/// No step out of a path, in any spelling a server may undo: `..`, `%2e.`, `//`, an encoded
/// separator.
fn path_ok(path: &str) -> bool {
    let low = path.to_ascii_lowercase();
    if ["%2f", "%5c", "%00", "%25"].iter().any(|x| low.contains(x)) || low.contains("//") {
        return false;
    }
    // `;` too: `..;/` is a step up to some servers
    low.replace("%2e", ".")
        .split('/')
        .all(|s| !matches!(s.split(';').next(), Some("." | "..")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reach(ip: &str) -> Option<Reach> {
        reach_of(ip.parse().unwrap())
    }

    #[test]
    fn kinds_of_machines() {
        for ip in [
            "127.0.0.1",
            "127.9.9.9",
            "::1",
            "::ffff:127.0.0.1",
            "64:ff9b::7f00:1",
            "2002:7f00:1::",
        ] {
            assert_eq!(reach(ip), Some(Reach::Loopback), "{ip}");
        }
        for ip in [
            "10.0.0.1",
            "172.16.0.1",
            "172.31.255.1",
            "192.168.1.5",
            "100.64.0.1",
            "fd00::5",
            "fc00:4000::1",
            "::ffff:192.168.1.5",
            "2002:c0a8:101::1",
        ] {
            assert_eq!(reach(ip), Some(Reach::Lan), "{ip}");
        }
        for ip in [
            "1.1.1.1",
            "172.32.0.1",
            "100.128.0.1",
            "198.18.0.7",
            "fc00::7",
            "2606:4700::1111",
            "::ffff:1.1.1.1",
            "64:ff9b::101:101",
        ] {
            assert_eq!(reach(ip), Some(Reach::Public), "{ip}");
        }
        for ip in [
            "0.0.0.0",
            "0.1.2.3",
            "169.254.169.254",
            "224.0.0.1",
            "239.1.1.1",
            "255.255.255.255",
            "240.0.0.1",
            "192.0.2.1",
            "::",
            "fe80::1",
            "ff02::1",
            "::ffff:169.254.169.254",
            "::7f00:1",
            "2001::1",
            "64:ff9b:1::1",
            "64:ff9b::a9fe:a9fe",
            "fec0::1",
        ] {
            assert_eq!(reach(ip), None, "{ip}");
        }
    }

    #[test]
    fn addresses_as_typed() {
        let url = |s: &str| Address::parse(s).map(|a| a.url());
        assert_eq!(
            url(" https://api.example.com/v1/ ").as_deref(),
            Ok("https://api.example.com/v1")
        );
        assert_eq!(
            url("HTTPS://API.Example.com").as_deref(),
            Ok("https://api.example.com")
        );
        assert_eq!(
            url("http://localhost:11434").as_deref(),
            Ok("http://localhost:11434")
        );
        assert_eq!(
            url("https://example.com:443/a").as_deref(),
            Ok("https://example.com/a")
        );
        assert_eq!(
            url("https://例子.测试/v1").as_deref(),
            Ok("https://xn--fsqu00a.xn--0zwm56d/v1")
        );
        // every way to write an address of this computer comes out as that
        for same in [
            "http://2130706433",
            "http://0x7f.1",
            "http://0177.0.0.1",
            "http://127.1",
            "http://127.0.0.1",
        ] {
            assert_eq!(
                Address::parse(same).unwrap().ip(),
                Some(Ipv4Addr::LOCALHOST.into()),
                "{same}"
            );
        }
        assert_eq!(
            url("http://[::1]:8080/x").as_deref(),
            Ok("http://[::1]:8080/x")
        );
        for bad in [
            "",
            "api.example.com",
            "ftp://a.b",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "https://u:p@a.b/",
            "https://u@a.b/",
            "https://a.b/?x=1",
            "https://a.b/#x",
            "https://a.b/%2e%2e/c%2fd",
            "https://a.b/a//b",
            "https://a b/",
            "https:\\\\a.b",
            "https://",
            "https://a.b/a%2Fb",
        ] {
            assert!(url(bad).is_err(), "{bad}: {:?}", url(bad));
        }
    }

    #[test]
    fn requests_stay_below() {
        let a = Address::parse("https://api.example.com/v1").unwrap();
        assert_eq!(
            a.below("chat/completions").as_deref(),
            Some("/v1/chat/completions")
        );
        assert_eq!(
            a.below("/chat?x=a%2Fb&y=..").as_deref(),
            Some("/v1/chat?x=a%2Fb&y=..")
        );
        assert_eq!(a.below("").as_deref(), Some("/v1"));
        assert_eq!(
            Address::parse("https://a.b").unwrap().below("").as_deref(),
            Some("/")
        );
        for out in [
            "../admin",
            "a/../../b",
            "%2e%2e/admin",
            ".%2E/admin",
            "..%2fadmin",
            "a/..",
            "./a",
            "a//b",
            "//evil.test/",
            "/../x",
            "a\\..\\b",
            "..;/admin",
            "a%00",
            "%252e%252e/x",
            "a b",
            "a\r\nHost: x",
            "a#b",
            "é",
        ] {
            assert_eq!(a.below(out), None, "{out}");
        }
    }

    #[test]
    fn plain_http_stays_in_the_house() {
        let (s, p) = (
            Address::parse("https://a.b").unwrap(),
            Address::parse("http://nas.local").unwrap(),
        );
        assert!(s.allows(Reach::Public) && s.allows(Reach::Lan));
        assert!(!p.allows(Reach::Public) && p.allows(Reach::Loopback) && p.allows(Reach::Lan));
        // http where someone outside says which machine the name is (3-06)
        for (host, ok) in [
            ("192.168.1.5", true),
            ("[fd00::5]", true),
            ("nas", true),
            ("nas.local", true),
            ("a.nas.home.arpa", true),
            ("localhost", true),
            ("nas.example.com", false),
            ("local.example.com", false),
            ("notlocal", true),
            ("evillan.com", false),
            ("fritz.box", false),
        ] {
            let a = Address::parse(&format!("http://{host}:8080")).unwrap();
            assert_eq!(a.allows(Reach::Lan), ok, "{host}");
            let s = Address::parse(&format!("https://{host}")).unwrap();
            assert!(s.allows(Reach::Lan), "{host}");
        }
    }
}
