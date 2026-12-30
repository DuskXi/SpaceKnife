//! The priority of a thread, and the processor time it has used.

/// From now on this thread only gets what others leave: work nobody waits for at the screen.
/// Its reads and writes are not slowed down. Failing is no harm (it then runs like the others).
pub fn stand_back() {
    #[cfg(windows)]
    // SAFETY: the pseudo handle of this thread needs no closing.
    unsafe {
        use windows_sys::Win32::System::Threading::{
            GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL,
        };
        SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
    }
    #[cfg(any(target_os = "linux", target_os = "android"))]
    // SAFETY: plain calls; on Linux a niceness belongs to a thread, named by its id.
    unsafe {
        libc::setpriority(
            libc::PRIO_PROCESS as _,
            libc::syscall(libc::SYS_gettid) as _,
            10,
        );
    }
    #[cfg(target_vendor = "apple")]
    // SAFETY: sets the class of this thread.
    unsafe {
        libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_UTILITY, 0);
    }
}

/// The processor time this thread has used since it began, ns; 0 when the system does not say. On
/// Windows it goes in clock ticks (some 15 ms): of use for a thread that lives long.
pub fn used_ns() -> u64 {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::FILETIME;
        use windows_sys::Win32::System::Threading::{GetCurrentThread, GetThreadTimes};
        let zero = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let (mut born, mut gone, mut kernel, mut user) = (zero, zero, zero, zero);
        // SAFETY: the four are writable; the pseudo handle needs no closing.
        let ok = unsafe {
            GetThreadTimes(
                GetCurrentThread(),
                &mut born,
                &mut gone,
                &mut kernel,
                &mut user,
            )
        };
        let of = |t: FILETIME| (u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime);
        if ok == 0 {
            0
        } else {
            (of(kernel) + of(user)) * 100
        }
    }
    #[cfg(unix)]
    {
        let mut ts = libc::timespec {
            tv_sec: 0,
            tv_nsec: 0,
        };
        // SAFETY: ts is writable.
        let ok = unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut ts) } == 0;
        if ok {
            ts.tv_sec as u64 * 1_000_000_000 + ts.tv_nsec as u64
        } else {
            0
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    #[test]
    fn counts_work_and_not_waiting() {
        std::thread::spawn(|| {
            super::stand_back();
            let a = super::used_ns();
            std::thread::sleep(Duration::from_millis(120));
            let b = super::used_ns();
            assert!(b - a < 60_000_000, "asleep: {}", b - a);
            let t = Instant::now();
            // (by its own count: the machine may be busy)
            while super::used_ns() - b < 100_000_000 {
                assert!(t.elapsed() < Duration::from_secs(60));
                std::hint::black_box((0..10_000u64).sum::<u64>());
            }
        })
        .join()
        .unwrap();
    }
}
