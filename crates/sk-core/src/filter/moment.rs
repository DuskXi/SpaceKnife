//! Points in time of a filter ([`Moment`]) in unix seconds, by the local calendar.

use chrono::{
    DateTime, Datelike, Days, Local, LocalResult, Months, NaiveDate, NaiveDateTime, TimeZone,
};
use sk_protocol::filter_expr::Moment;

/// Unix seconds of a local date and time. A time the clocks skip stands for the first one after
/// it, a time they repeat for its first pass.
fn epoch(mut t: NaiveDateTime) -> i64 {
    for _ in 0..8 {
        match Local.from_local_datetime(&t) {
            LocalResult::Single(x) | LocalResult::Ambiguous(x, _) => return x.timestamp(),
            LocalResult::None => t += chrono::Duration::minutes(30),
        }
    }
    t.and_utc().timestamp()
}

fn midnight(d: NaiveDate) -> i64 {
    epoch(d.and_hms_opt(0, 0, 0).expect("midnight"))
}

fn plus_days(d: NaiveDate, n: i64) -> NaiveDate {
    let by = Days::new(n.unsigned_abs());
    let r = if n < 0 {
        d.checked_sub_days(by)
    } else {
        d.checked_add_days(by)
    };
    r.unwrap_or(d)
}

fn plus_months(d: NaiveDate, n: i32) -> NaiveDate {
    let by = Months::new(n.unsigned_abs());
    let r = if n < 0 {
        d.checked_sub_months(by)
    } else {
        d.checked_add_months(by)
    };
    r.unwrap_or(d)
}

/// `at` in unix seconds, seen from `now`.
pub fn resolve(at: Moment, now: i64) -> i64 {
    let here = match Local.timestamp_opt(now, 0) {
        LocalResult::Single(t) | LocalResult::Ambiguous(t, _) => t.naive_local(),
        LocalResult::None => {
            DateTime::from_timestamp(now, 0).map_or_else(NaiveDateTime::default, |t| t.naive_utc())
        }
    };
    let today = here.date();
    let month = today.with_day(1).unwrap_or(today);
    match at {
        Moment::Civil(s) => DateTime::from_timestamp(s, 0).map_or(s, |t| epoch(t.naive_utc())),
        Moment::Day(n) => midnight(plus_days(today, n.into())),
        Moment::Week(n) => {
            let monday = today.weekday().num_days_from_monday() as i64;
            midnight(plus_days(today, i64::from(n) * 7 - monday))
        }
        Moment::Month(n) => midnight(plus_months(month, n)),
        Moment::Year(n) => midnight(plus_months(month, n * 12 - today.month0() as i32)),
        Moment::Weekday(day, end) => {
            let back = (today.weekday().num_days_from_monday() + 7 - u32::from(day)) % 7;
            midnight(plus_days(today, i64::from(end) - i64::from(back)))
        }
        Moment::MonthOf(m, end) => {
            let back = (today.month() + 12 - u32::from(m)) % 12;
            midnight(plus_months(month, i32::from(end) - back as i32))
        }
        Moment::Ago(0, secs) => now.saturating_sub(secs),
        Moment::Ago(months, secs) => {
            let day = plus_months(today, -months);
            epoch(day.and_time(here.time())).saturating_sub(secs)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(y: i32, m: u32, d: u32, h: u32) -> i64 {
        epoch(
            NaiveDate::from_ymd_opt(y, m, d)
                .unwrap()
                .and_hms_opt(h, 0, 0)
                .unwrap(),
        )
    }

    #[test]
    fn calendar() {
        let now = at(2026, 12, 22, 3); // a Tuesday
        for (m, want) in [
            (Moment::Civil(0), at(1970, 1, 1, 0)),
            (Moment::Day(0), at(2026, 12, 22, 0)),
            (Moment::Day(-1), at(2026, 12, 21, 0)),
            (Moment::Week(0), at(2026, 12, 21, 0)),
            (Moment::Week(1), at(2026, 12, 28, 0)),
            (Moment::Month(0), at(2026, 12, 1, 0)),
            (Moment::Month(1), at(2027, 1, 1, 0)),
            (Moment::Year(0), at(2026, 1, 1, 0)),
            (Moment::Year(-1), at(2025, 1, 1, 0)),
            (Moment::Weekday(1, false), at(2026, 12, 22, 0)),
            (Moment::Weekday(1, true), at(2026, 12, 23, 0)),
            (Moment::Weekday(4, false), at(2026, 12, 18, 0)),
            (Moment::MonthOf(12, false), at(2026, 12, 1, 0)),
            (Moment::MonthOf(12, true), at(2027, 1, 1, 0)),
            (Moment::MonthOf(1, false), at(2026, 1, 1, 0)),
            (Moment::Ago(0, 3600), now - 3600),
            (Moment::Ago(10, 0), at(2026, 2, 22, 3)),
        ] {
            assert_eq!(resolve(m, now), want, "{m:?}");
        }
        let march = at(2026, 3, 31, 1);
        assert_eq!(resolve(Moment::Ago(1, 0), march), at(2026, 2, 28, 1));
        assert_eq!(
            resolve(Moment::MonthOf(12, false), march),
            at(2025, 12, 1, 0)
        );
    }
}
