pub(crate) fn format_bytes(bytes: u64) -> String {
    const KB: u64 = 1_000;
    const MB: u64 = 1_000_000;
    const GIB: u64 = 1 << 30;
    for (label, unit, remainder_label, remainder_unit) in [
        ("EiB", 1 << 60, "PiB", 1 << 50),
        ("PiB", 1 << 50, "TiB", 1 << 40),
        ("TiB", 1 << 40, "GiB", GIB),
        ("GiB", GIB, "MB", MB),
    ] {
        if bytes < unit {
            continue;
        }
        let whole = bytes / unit;
        let remainder = bytes % unit / remainder_unit;
        return if remainder == 0 {
            format!("{whole} {label}")
        } else {
            format!("{whole} {label} {remainder} {remainder_label}")
        };
    }
    if bytes < KB {
        return format!("{bytes} B");
    }
    let (unit, label) = if bytes >= MB - KB / 20 {
        (MB, "MB")
    } else {
        (KB, "KB")
    };
    let tenths = (bytes * 10 + unit / 2) / unit;
    let whole = tenths / 10;
    let fraction = tenths % 10;
    if fraction == 0 {
        format!("{whole} {label}")
    } else {
        format!("{whole}.{fraction} {label}")
    }
}
