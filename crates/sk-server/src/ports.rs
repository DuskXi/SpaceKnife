//! Ports that the system picks. Browsers refuse to connect to some, whoever listens there: those of old
//! services. The system picks from 49152 on as a rule, where there are none of them; but a Windows can be
//! set to pick from 1024 on (`netsh int ipv4 show dynamicport tcp`). At such a port the interface
//! wouldn't reach the backend, and the check of the plugins' walls would take the browser's own refusal
//! for a wall.

use std::io;

/// Those from 1024 on; the system picks no others. As they stand (December 2026) in WebKit
/// (Source/WTF/wtf/URL.cpp, `blockedPortList`), Firefox (netwerk/base/nsIOService.cpp, `gBadPortList`)
/// and the Fetch standard ("bad port"); Chromium (net/base/port_util.cc, `kRestrictedPorts`) has the
/// same but for 4190 and 6679. Also in apps/electron-shell/src/shared/ports.ts and tools/ports.mjs
/// (tools/tests/ports.test.mjs holds them together).
pub const REFUSED: [u16; 19] = [
    1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669,
    6679, 6697, 10080,
];

/// How many ports are asked for at most.
const TRIES: usize = 32;

/// Whether browsers don't connect to a port.
pub fn refused(port: u16) -> bool {
    REFUSED.contains(&port)
}

/// The ports that come first, as if the system had picked them: for the tests, and only in a debug build
/// (`SPACEKNIFE_PROBE_PORTS=6666,6000`).
pub fn first() -> Vec<u16> {
    let given = match cfg!(debug_assertions) {
        true => std::env::var("SPACEKNIFE_PROBE_PORTS").unwrap_or_default(),
        false => String::new(),
    };
    given.split(',').filter_map(|p| p.parse().ok()).collect()
}

/// What `open` opens at a port that the system picks (0): the first that browsers connect to. The others
/// are kept until then, or the same could come again. `first`: [`first`].
pub fn picked<T>(
    first: &[u16],
    open: impl Fn(u16) -> io::Result<T>,
    port: impl Fn(&T) -> io::Result<u16>,
) -> io::Result<T> {
    let mut held = Vec::new();
    for n in 0..TRIES {
        let it = open(first.get(n).copied().unwrap_or(0))?;
        if !refused(port(&it)?) {
            return Ok(it);
        }
        held.push(it);
    }
    Err(io::Error::new(
        io::ErrorKind::AddrNotAvailable,
        "the system picks only ports that browsers refuse to connect to",
    ))
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::rc::Rc;

    use super::*;

    #[test]
    fn a_port_that_browsers_refuse_is_not_taken() {
        // each stays taken until one is found, and is given back then
        let (taken, asked) = (Rc::new(()), RefCell::new(Vec::new()));
        let open = |port| {
            asked.borrow_mut().push((port, Rc::strong_count(&taken)));
            Ok((if port == 0 { 49152 } else { port }, taken.clone()))
        };
        let got = picked(&[6665, 6666, 10080], open, |it| Ok(it.0)).unwrap();
        assert_eq!(got.0, 49152);
        assert_eq!(*asked.borrow(), [(6665, 1), (6666, 2), (10080, 3), (0, 4)]);
        assert_eq!(Rc::strong_count(&taken), 2, "only the one that was found");
        assert!(!refused(49152) && refused(6000));
        // there is an end to it, and an error of the system is one
        let none = picked(&[], |_| Ok(6666), |p| Ok(*p)).unwrap_err();
        assert_eq!(none.kind(), io::ErrorKind::AddrNotAvailable);
        assert!(picked(&[], |_| Err::<(), _>(io::Error::other("no")), |()| Ok(1)).is_err());
    }
}
