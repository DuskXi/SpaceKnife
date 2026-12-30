//! Dates of the Everything-compatible syntax: reading them, and the one spelling of each point in
//! time. Everything is by the calendar; the engine resolves it in local time.

use crate::filter_expr::Moment;

const DAY: i64 = 86400;

/// A stretch of time `[from, before)`; None: open on that side.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Span {
    pub from: Option<Moment>,
    pub before: Option<Moment>,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum BadDate {
    /// not a date; the text could become one when `true`
    No(bool),
    /// day and month cannot be told apart: the readings, as YYYY-MM-DD
    Ambiguous(Vec<String>),
    /// `2days`: neither clearly newer nor older; the spelling to use
    Relative(String),
}

const MONTHS: [&str; 12] = [
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
];
const DAYS: [&str; 7] = [
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
];
/// Words for this / the previous / the next one, the first of each being the one written.
const WHICH: [(&str, i32); 7] = [
    ("this", 0),
    ("current", 0),
    ("last", -1),
    ("past", -1),
    ("prev", -1),
    ("next", 1),
    ("coming", 1),
];
/// (spellings, months, seconds); the first spelling of each is the one written.
const UNITS: [(&[&str], i32, i64); 7] = [
    (&["year", "years"], 12, 0),
    (&["month", "months"], 1, 0),
    (&["week", "weeks"], 0, 7 * DAY),
    (&["day", "days"], 0, DAY),
    (&["hour", "hours"], 0, 3600),
    (&["min", "mins", "minute", "minutes"], 0, 60),
    (&["sec", "secs", "second", "seconds"], 0, 1),
];

/// Constants offered after `dm:`.
pub(super) const OFFERED: &[&str] = &[
    "today",
    "yesterday",
    "thisweek",
    "lastweek",
    "thismonth",
    "lastmonth",
    "thisyear",
    "lastyear",
    "last7days",
    "last30days",
    "last1year",
    "unknown",
];

// --------------------------------------------------------------------------- calendar

fn leap(y: i64) -> bool {
    y % 4 == 0 && (y % 100 != 0 || y % 400 == 0)
}

fn month_days(y: i64, m: i64) -> i64 {
    match m {
        2 => 28 + i64::from(leap(y)),
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// Days from 1970-01-01 to the given date.
fn days(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

/// (year, month, day) of a number of days from 1970-01-01.
fn civil(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y, m, doy - (153 * mp + 2) / 5 + 1)
}

fn civil_span(from: i64, before: i64) -> Span {
    Span {
        from: Some(Moment::Civil(from)),
        before: Some(Moment::Civil(before)),
    }
}

fn year(y: i64) -> Span {
    civil_span(days(y, 1, 1) * DAY, days(y + 1, 1, 1) * DAY)
}

fn month(y: i64, m: i64) -> Option<Span> {
    if y < 1 || !(1..=12).contains(&m) {
        return None;
    }
    let first = days(y, m, 1);
    Some(civil_span(first * DAY, (first + month_days(y, m)) * DAY))
}

fn day(y: i64, m: i64, d: i64) -> Option<i64> {
    (y >= 1 && (1..=12).contains(&m) && (1..=month_days(y, m)).contains(&d))
        .then(|| days(y, m, d) * DAY)
}

// --------------------------------------------------------------------------- reading

fn digits(s: &str, lens: std::ops::RangeInclusive<usize>) -> Option<i64> {
    (lens.contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit())).then(|| s.parse().ok())?
}

fn full_year(s: &str) -> Option<i64> {
    digits(s, 4..=4).filter(|&y| y >= 1)
}

/// `hh`, `hh:mm`, `hh:mm:ss` or `hhmm`, `hhmmss` → (start, length) in seconds of the day.
fn clock(s: &str) -> Option<(i64, i64)> {
    let parts: Vec<&str> = if s.contains(':') {
        s.split(':').collect()
    } else if s.is_ascii() {
        match s.len() {
            2 => vec![s],
            4 => vec![&s[..2], &s[2..]],
            6 => vec![&s[..2], &s[2..4], &s[4..]],
            _ => return None,
        }
    } else {
        return None;
    };
    if parts.len() > 3 {
        return None;
    }
    let mut at = 0;
    for (p, (limit, unit)) in parts.iter().zip([(24, 3600), (60, 60), (60, 1)]) {
        let v = digits(p, 2..=2).filter(|&v| v < limit)?;
        at += v * unit;
    }
    Some((at, [3600, 60, 1][parts.len() - 1]))
}

/// Whether more characters could turn `s` into a date.
fn could_be(s: &str) -> bool {
    if s.is_empty() {
        return true;
    }
    let b = s.as_bytes();
    if b.iter().all(u8::is_ascii_digit) {
        return s.len() < 8;
    }
    if b[0].is_ascii_digit() {
        let y = b.iter().take_while(|c| c.is_ascii_digit()).count();
        let shape = s
            .bytes()
            .all(|c| c.is_ascii_digit() || b"-/T:".contains(&c));
        return shape && y == 4 && !b[b.len() - 1].is_ascii_digit()
            || shape
                && s.rsplit(['T', ':'])
                    .next()
                    .is_some_and(|last| s.contains('T') && last.len() == 1)
            || shape && y <= 2 && s.contains('/') && s.len() < 7;
    }
    let words = ["today", "yesterday", "tomorrow", "unknown"]
        .iter()
        .chain(&MONTHS)
        .chain(&DAYS)
        .any(|w| w.starts_with(s));
    let which = WHICH.iter().any(|(w, offset)| {
        w.starts_with(s)
            || s.strip_prefix(w).is_some_and(|rest| {
                let n = rest.bytes().take_while(u8::is_ascii_digit).count();
                (n == 0 || *offset != 0)
                    && UNITS
                        .iter()
                        .any(|(names, ..)| names.iter().any(|u| u.starts_with(&rest[n..])))
            })
    });
    words || which
}

/// A date (lower case except the `T`): its stretch of time.
pub(super) fn parse(text: &str) -> Result<Span, BadDate> {
    let s = text.to_ascii_lowercase().replacen(
        't',
        "T",
        usize::from(text.starts_with(|c: char| c.is_ascii_digit())),
    );
    if s.starts_with(|c: char| c.is_ascii_digit()) {
        return literal(&s);
    }
    constant(&s).ok_or_else(|| BadDate::No(could_be(&s)))
}

fn literal(s: &str) -> Result<Span, BadDate> {
    let bad = || BadDate::No(could_be(s));
    // a number and a unit
    let n = s.bytes().take_while(u8::is_ascii_digit).count();
    let unit = s[n..].to_ascii_lowercase();
    if UNITS
        .iter()
        .any(|(names, ..)| names.contains(&unit.as_str()))
    {
        return Err(BadDate::Relative(format!("last{}{unit}", &s[..n])));
    }
    let (date, time) = match s.split_once('T') {
        Some((d, t)) => (d, Some(t)),
        None => (s, None),
    };
    let whole = |at: Option<i64>| -> Result<Span, BadDate> {
        let at = at.ok_or_else(bad)?;
        match time {
            None => Ok(civil_span(at, at + DAY)),
            Some(t) => {
                let (start, len) = clock(t).ok_or_else(bad)?;
                Ok(civil_span(at + start, at + start + len))
            }
        }
    };
    let sep = if date.contains('-') { '-' } else { '/' };
    let parts: Vec<&str> = date.split(sep).collect();
    match parts.as_slice() {
        [d] if d.len() == 8 => {
            let v = digits(d, 8..=8).ok_or_else(bad)?;
            whole(day(v / 10000, v / 100 % 100, v % 100))
        }
        [ym] if ym.len() == 6 && time.is_none() => {
            let v = digits(ym, 6..=6).ok_or_else(bad)?;
            month(v / 100, v % 100).ok_or_else(bad)
        }
        [y] if time.is_none() => Ok(year(full_year(y).ok_or_else(bad)?)),
        [a, b] if time.is_none() => {
            let (y, m) = match (full_year(a), full_year(b)) {
                (Some(y), _) => (y, digits(b, 1..=2)),
                (None, Some(y)) if sep == '/' => (y, digits(a, 1..=2)),
                _ => return Err(bad()),
            };
            m.and_then(|m| month(y, m)).ok_or_else(bad)
        }
        [a, b, c] => {
            if let Some(y) = full_year(a) {
                let (m, d) = (digits(b, 1..=2), digits(c, 1..=2));
                return whole(m.zip(d).and_then(|(m, d)| day(y, m, d)));
            }
            let (Some(a), Some(b), Some(y)) = (digits(a, 1..=2), digits(b, 1..=2), full_year(c))
            else {
                return Err(bad());
            };
            let mut readings: Vec<String> = [(a, b), (b, a)]
                .into_iter()
                .filter(|&(m, d)| day(y, m, d).is_some())
                .map(|(m, d)| format!("{y:04}-{m:02}-{d:02}"))
                .collect();
            readings.dedup();
            if readings.is_empty() {
                return Err(BadDate::No(false));
            }
            Err(BadDate::Ambiguous(readings))
        }
        _ => Err(bad()),
    }
}

fn constant(s: &str) -> Option<Span> {
    let span = |a, b| {
        Some(Span {
            from: Some(a),
            before: Some(b),
        })
    };
    for (w, n) in [("today", 0), ("yesterday", -1), ("tomorrow", 1)] {
        if s == w {
            return span(Moment::Day(n), Moment::Day(n + 1));
        }
    }
    let named = |list: &[&str]| {
        list.iter()
            .position(|w| s == *w || (s.len() == 3 && w.starts_with(s)))
            .map(|i| i as u8)
    };
    if let Some(m) = named(&MONTHS) {
        return span(Moment::MonthOf(m + 1, false), Moment::MonthOf(m + 1, true));
    }
    if let Some(d) = named(&DAYS) {
        return span(Moment::Weekday(d, false), Moment::Weekday(d, true));
    }
    for (which, n) in WHICH {
        let Some(rest) = s.strip_prefix(which) else {
            continue;
        };
        match rest {
            "week" => return span(Moment::Week(n), Moment::Week(n + 1)),
            "month" => return span(Moment::Month(n), Moment::Month(n + 1)),
            "year" => return span(Moment::Year(n), Moment::Year(n + 1)),
            _ => {}
        }
        let len = rest.bytes().take_while(u8::is_ascii_digit).count();
        if n == 0 || len == 0 || len > 9 {
            continue;
        }
        let count: i64 = rest[..len].parse().ok()?;
        for (names, months, secs) in UNITS {
            if !names.contains(&&rest[len..]) {
                continue;
            }
            // at most 1000 years
            let far = if months > 0 {
                count * i64::from(months) > 12_000
            } else {
                count * secs > 365_000 * DAY
            };
            if far {
                return None;
            }
            let m = count as i32 * months;
            return if n < 0 {
                Some(Span {
                    from: Some(Moment::Ago(m, count * secs)),
                    before: None,
                })
            } else {
                span(Moment::Ago(0, 0), Moment::Ago(-m, -count * secs))
            };
        }
    }
    None
}

// --------------------------------------------------------------------------- order

/// The order of two points in time where it does not depend on the day.
pub(super) fn compare(a: Moment, b: Moment) -> Option<std::cmp::Ordering> {
    use Moment::*;
    match (a, b) {
        (Civil(a), Civil(b)) => Some(a.cmp(&b)),
        (Day(a), Day(b)) | (Week(a), Week(b)) | (Month(a), Month(b)) | (Year(a), Year(b)) => {
            Some(a.cmp(&b))
        }
        (Weekday(d, a), Weekday(e, b)) if d == e => Some(a.cmp(&b)),
        (MonthOf(m, a), MonthOf(n, b)) if m == n => Some(a.cmp(&b)),
        // further back is earlier
        (Ago(0, a), Ago(0, b)) => Some(b.cmp(&a)),
        (Ago(a, 0), Ago(b, 0)) => Some(b.cmp(&a)),
        _ => None,
    }
}

// --------------------------------------------------------------------------- spelling

/// The name of a stretch of time.
pub(super) fn name_of(from: Moment, before: Moment) -> Option<String> {
    match (from, before) {
        (Moment::Civil(a), Moment::Civil(b)) => FORMS
            .iter()
            .any(|f| f(a) == Some(b))
            .then(|| civil_text(a, b - a)),
        (Moment::Ago(0, 0), Moment::Ago(..)) => ending(before),
        _ => starting(from).filter(|name| ending(before).as_ref() == Some(name)),
    }
}

/// End of the year, month, day, hour, minute, second starting at a time (None: none starts there).
const FORMS: [fn(i64) -> Option<i64>; 6] = [
    |t| {
        let (y, m, d) = civil(t.div_euclid(DAY));
        (t.rem_euclid(DAY) == 0 && m == 1 && d == 1).then(|| days(y + 1, 1, 1) * DAY)
    },
    |t| {
        let (y, m, d) = civil(t.div_euclid(DAY));
        (t.rem_euclid(DAY) == 0 && d == 1).then(|| t + month_days(y, m) * DAY)
    },
    |t| (t.rem_euclid(DAY) == 0).then_some(t + DAY),
    |t| (t.rem_euclid(3600) == 0).then_some(t + 3600),
    |t| (t.rem_euclid(60) == 0).then_some(t + 60),
    |t| Some(t + 1),
];

fn civil_text(t: i64, len: i64) -> String {
    let (y, m, d) = civil(t.div_euclid(DAY));
    let s = t.rem_euclid(DAY);
    if len > 31 * DAY {
        format!("{y:04}")
    } else if len > DAY {
        format!("{y:04}-{m:02}")
    } else if len == DAY {
        format!("{y:04}-{m:02}-{d:02}")
    } else {
        let mut out = format!("{y:04}-{m:02}-{d:02}T{:02}", s / 3600);
        if len < 3600 {
            out.push_str(&format!(":{:02}", s / 60 % 60));
        }
        if len < 60 {
            out.push_str(&format!(":{:02}", s % 60));
        }
        out
    }
}

fn which(n: i32, what: &str) -> Option<String> {
    ["last", "this", "next"]
        .get(usize::try_from(n + 1).ok()?)
        .map(|w| format!("{w}{what}"))
}

fn back(months: i32, secs: i64) -> String {
    let (names, m, s) = UNITS
        .iter()
        .find(|(_, m, s)| {
            if months != 0 {
                *m > 0 && months % *m == 0
            } else {
                *s > 0 && secs % *s == 0 && (secs != 0 || *s == 1)
            }
        })
        .expect("a month and a second divide everything");
    let n = if months != 0 {
        i64::from(months / m)
    } else {
        secs / s
    };
    format!("{n}{}", names[usize::from(n != 1)])
}

/// The largest stretch of time that has a name and starts at `at`.
pub(super) fn starting(at: Moment) -> Option<String> {
    match at {
        // years have four digits: what follows 9999 has no name
        Moment::Civil(t) if civil(t.div_euclid(DAY)).0 > 9999 => None,
        Moment::Civil(t) => FORMS
            .iter()
            .find_map(|f| f(t))
            .map(|end| civil_text(t, end - t)),
        Moment::Day(n) => ["yesterday", "today", "tomorrow"]
            .get(usize::try_from(n + 1).ok()?)
            .map(|s| (*s).to_owned()),
        Moment::Week(n) => which(n, "week"),
        Moment::Month(n) => which(n, "month"),
        Moment::Year(n) => which(n, "year"),
        Moment::Weekday(d, false) => Some(DAYS[usize::from(d % 7)].to_owned()),
        Moment::MonthOf(m, false) => Some(MONTHS[usize::from((m + 11) % 12)].to_owned()),
        Moment::Weekday(_, true) | Moment::MonthOf(_, true) => None,
        Moment::Ago(m, s) if m > 0 || (m == 0 && s >= 0) => Some(format!("last{}", back(m, s))),
        Moment::Ago(..) => None,
    }
}

/// The largest stretch of time that has a name and ends at `at`.
pub(super) fn ending(at: Moment) -> Option<String> {
    match at {
        Moment::Civil(t) => {
            let (y, m, _) = civil(t.div_euclid(DAY));
            let last_month = if m == 1 {
                days(y - 1, 12, 1)
            } else {
                days(y, m - 1, 1)
            };
            [
                days(y - 1, 1, 1) * DAY,
                last_month * DAY,
                t - DAY,
                t - 3600,
                t - 60,
                t - 1,
            ]
            .into_iter()
            .zip(FORMS)
            .find(|(start, form)| form(*start) == Some(t))
            .map(|(start, _)| civil_text(start, t - start))
        }
        Moment::Day(n) => starting(Moment::Day(n - 1)),
        Moment::Week(n) => starting(Moment::Week(n - 1)),
        Moment::Month(n) => starting(Moment::Month(n - 1)),
        Moment::Year(n) => starting(Moment::Year(n - 1)),
        Moment::Weekday(d, true) => starting(Moment::Weekday(d, false)),
        Moment::MonthOf(m, true) => starting(Moment::MonthOf(m, false)),
        Moment::Weekday(_, false) | Moment::MonthOf(_, false) => None,
        Moment::Ago(m, s) if m < 0 || (m == 0 && s < 0) => Some(format!("next{}", back(-m, -s))),
        Moment::Ago(..) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn literals_and_constants_read_back() {
        for s in [
            "2024",
            "2024-02",
            "2024-02-29",
            "2024-05-01T10",
            "2024-05-01T10:30",
            "2024-05-01T10:30:59",
            "1970-01-01",
            "today",
            "yesterday",
            "tomorrow",
            "thisweek",
            "lastmonth",
            "nextyear",
            "monday",
            "december",
            "may",
            "next2days",
            "next1month",
        ] {
            let p = parse(s).unwrap_or_else(|e| panic!("{s}: {e:?}"));
            assert_eq!(
                name_of(p.from.unwrap(), p.before.unwrap()).as_deref(),
                Some(s)
            );
        }
        for s in [
            "last2weeks",
            "last10mins",
            "last1hour",
            "last18months",
            "last1year",
            "last0secs",
        ] {
            let p = parse(s).unwrap();
            assert_eq!(
                (starting(p.from.unwrap()).as_deref(), p.before),
                (Some(s), None)
            );
        }
        for (a, b) in [
            ("2024/5/1", "2024-05-01"),
            ("20240501", "2024-05-01"),
            ("202405", "2024-05"),
            ("5/2024", "2024-05"),
            ("20240501T1030", "2024-05-01T10:30"),
            ("2024-05-01t10:30", "2024-05-01T10:30"),
            ("prevweek", "lastweek"),
            ("comingweek", "nextweek"),
            ("currentyear", "thisyear"),
            ("last14days", "last2weeks"),
            ("past12months", "last1year"),
            ("last90minutes", "last5400seconds"),
            ("Dec", "december"),
            ("FRI", "friday"),
        ] {
            assert_eq!(parse(a), parse(b), "{a}");
        }
    }

    #[test]
    fn not_dates() {
        for (s, more) in [
            ("20", true),
            ("2024-", true),
            ("2024-05-", true),
            ("2024-13", false),
            ("2024-02-30", false),
            ("2023-02-29", false),
            ("tod", true),
            ("last", true),
            ("last2w", true),
            ("last2", true),
            ("abc", false),
            ("2024-05-01T25", false),
            ("weekly", false),
            ("this2weeks", false),
            ("", true),
            ("13/2024", false),
        ] {
            assert_eq!(parse(s), Err(BadDate::No(more)), "{s}");
        }
        assert_eq!(parse("2days"), Err(BadDate::Relative("last2days".into())));
        assert_eq!(
            parse("3Months"),
            Err(BadDate::Relative("last3months".into()))
        );
        let two = vec!["2024-03-04".to_owned(), "2024-04-03".to_owned()];
        assert_eq!(parse("03/04/2024"), Err(BadDate::Ambiguous(two)));
        assert_eq!(
            parse("13/05/2024"),
            Err(BadDate::Ambiguous(vec!["2024-05-13".into()]))
        );
    }

    #[test]
    fn every_second_has_a_spelling() {
        for t in [
            0,
            1,
            60,
            3600,
            86399,
            86400,
            951_782_400,
            951_868_800,
            1_704_067_200,
            4_102_444_799,
            -1,
        ] {
            let m = Moment::Civil(t);
            assert_eq!(parse(&starting(m).unwrap()).unwrap().from, Some(m), "{t}");
            assert_eq!(parse(&ending(m).unwrap()).unwrap().before, Some(m), "{t}");
        }
        assert_eq!(
            ending(Moment::Civil(days(2025, 1, 1) * DAY)).as_deref(),
            Some("2024")
        );
        assert_eq!(
            ending(Moment::Civil(days(2024, 6, 1) * DAY)).as_deref(),
            Some("2024-05")
        );
        for z in (-800_000..800_000).step_by(97) {
            let (y, m, d) = civil(z);
            assert_eq!(days(y, m, d), z);
        }
    }
}
