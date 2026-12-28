//! The bytes of a file as the details need them: the two ends that are there already, and a few
//! pages more, counted.

/// Bytes read at once.
pub const PAGE: usize = 4096;
/// Pages read of a file beyond its two ends, at most: 64 KB.
pub const PAGES: usize = 16;

/// Bytes looked at in one file, over and over again included, at most. Files as programs write them
/// take a tenth of it; one whose directories point at each other would go on much longer.
pub const WORK: usize = 4 << 20;
/// What a look at a few bytes counts for: finding them costs more than copying them.
const LOOK: usize = 64;

/// Reads up to so many bytes at a place in the file; fewer at its end or when it can't.
pub type Fetch<'a> = dyn FnMut(u64, usize) -> Vec<u8> + 'a;

pub struct Source<'a> {
    size: u64,
    head: &'a [u8],
    tail: &'a [u8],
    fetch: &'a mut Fetch<'a>,
    pages: Vec<(u64, Vec<u8>)>,
    left: usize,
    work: usize,
    stop: Option<&'a dyn Fn() -> bool>,
}

impl<'a> Source<'a> {
    /// `head` and `tail` as in [`crate::Sample`].
    pub fn new(sample: &crate::Sample<'a>, fetch: &'a mut Fetch<'a>) -> Source<'a> {
        Source {
            size: sample.size,
            head: sample.head,
            tail: sample.tail,
            fetch,
            pages: Vec::new(),
            left: PAGES,
            work: 0,
            stop: None,
        }
    }

    /// Asked now and then whether to go on: no more bytes once it says true, and what was found so
    /// far is all there is.
    pub fn stopping(mut self, stop: &'a dyn Fn() -> bool) -> Source<'a> {
        self.stop = Some(stop);
        self
    }

    /// Bytes looked at so far, as [`WORK`] counts them.
    pub fn work(&self) -> usize {
        self.work.min(WORK)
    }

    pub fn size(&self) -> u64 {
        self.size
    }

    pub fn sample(&self) -> crate::Sample<'a> {
        crate::Sample {
            head: self.head,
            tail: self.tail,
            size: self.size,
        }
    }

    /// Pages read so far beyond the two ends.
    pub fn read_pages(&self) -> usize {
        PAGES - self.left
    }

    /// The bytes from `at` on, up to `len`: fewer at the end of the file and where the pages run
    /// out. `len` is held to 64 KB.
    pub fn upto(&mut self, at: u64, len: usize) -> Vec<u8> {
        let mut out = Vec::new();
        if at >= self.size {
            return out;
        }
        let len = (len.min(PAGE * PAGES) as u64).min(self.size - at) as usize;
        while out.len() < len {
            let from = at + out.len() as u64;
            let want = len - out.len();
            let Some(piece) = self.piece(from, want) else {
                break;
            };
            out.extend_from_slice(&piece);
        }
        out
    }

    /// Exactly `N` bytes at `at`.
    pub fn exactly<const N: usize>(&mut self, at: u64) -> Option<[u8; N]> {
        self.upto(at, N).try_into().ok()
    }

    /// Some of the bytes at `from`, at least one; None when they can't be had.
    fn piece(&mut self, from: u64, want: usize) -> Option<Vec<u8>> {
        if self.work >= WORK {
            return None;
        }
        let before = self.work >> 16;
        self.work += LOOK + want.min(PAGE);
        // every 64 KB, some 50 µs
        if self.work >> 16 != before && self.stop.is_some_and(|s| s()) {
            self.work = WORK;
            return None;
        }
        let within = |part: &[u8], start: u64| -> Option<Vec<u8>> {
            let skip = usize::try_from(from.checked_sub(start)?).ok()?;
            let rest = part.get(skip..).filter(|r| !r.is_empty())?;
            Some(rest[..rest.len().min(want)].to_vec())
        };
        if let Some(p) = within(self.head, 0) {
            return Some(p);
        }
        let end = self.size.checked_sub(self.tail.len() as u64)?;
        if let Some(p) = within(self.tail, end) {
            return Some(p);
        }
        let number = from / PAGE as u64;
        let start = number * PAGE as u64;
        if !self.pages.iter().any(|(n, _)| *n == number) {
            self.left = self.left.checked_sub(1)?;
            let mut page = (self.fetch)(start, PAGE);
            page.truncate(PAGE);
            self.pages.push((number, page));
        }
        let (_, page) = self.pages.iter().find(|(n, _)| *n == number)?;
        within(page, start)
    }

    pub(crate) fn le16(&mut self, at: u64) -> Option<u16> {
        self.exactly(at).map(u16::from_le_bytes)
    }
    pub(crate) fn le32(&mut self, at: u64) -> Option<u32> {
        self.exactly(at).map(u32::from_le_bytes)
    }
    pub(crate) fn le64(&mut self, at: u64) -> Option<u64> {
        self.exactly(at).map(u64::from_le_bytes)
    }
    pub(crate) fn be16(&mut self, at: u64) -> Option<u16> {
        self.exactly(at).map(u16::from_be_bytes)
    }
    pub(crate) fn be32(&mut self, at: u64) -> Option<u32> {
        self.exactly(at).map(u32::from_be_bytes)
    }
    pub(crate) fn be64(&mut self, at: u64) -> Option<u64> {
        self.exactly(at).map(u64::from_be_bytes)
    }
}
