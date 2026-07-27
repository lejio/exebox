//! Warm-pool capacity math (shared with worker `pool-agent`).

/// Bytes in one GiB (Incus / Linux convention).
pub const GIB: u64 = 1024 * 1024 * 1024;

/// Max sandbox slots: `floor((total_ram − reserve) / env_size)`.
pub fn max_capacity(total_ram_bytes: u64, reserve_gib: u64, env_gib: u64) -> u64 {
    let reserve = reserve_gib.saturating_mul(GIB);
    let slot = env_gib.saturating_mul(GIB);
    if slot == 0 || total_ram_bytes <= reserve {
        return 0;
    }
    (total_ram_bytes - reserve) / slot
}

/// Warm batch size: `max(1, floor(fraction × max))` when max ≥ 1.
pub fn warm_batch(max_slots: u64, fraction: f64) -> u64 {
    if max_slots < 1 {
        return 0;
    }
    let n = (max_slots as f64 * fraction).floor() as u64;
    n.max(1)
}

/// Default reserve / env size / fraction matching Ansible + pool-agent.
pub const DEFAULT_RESERVE_GIB: u64 = 1;
pub const DEFAULT_ENV_GIB: u64 = 1;
pub const DEFAULT_POOL_FRACTION: f64 = 0.25;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capacity_basic() {
        assert_eq!(
            max_capacity(8 * GIB, DEFAULT_RESERVE_GIB, DEFAULT_ENV_GIB),
            7
        );
        assert_eq!(
            max_capacity(2 * GIB, DEFAULT_RESERVE_GIB, DEFAULT_ENV_GIB),
            1
        );
        assert_eq!(
            max_capacity(1 * GIB, DEFAULT_RESERVE_GIB, DEFAULT_ENV_GIB),
            0
        );
        assert_eq!(max_capacity(0, DEFAULT_RESERVE_GIB, DEFAULT_ENV_GIB), 0);
    }

    #[test]
    fn batch_basic() {
        assert_eq!(warm_batch(0, DEFAULT_POOL_FRACTION), 0);
        assert_eq!(warm_batch(1, DEFAULT_POOL_FRACTION), 1);
        assert_eq!(warm_batch(4, DEFAULT_POOL_FRACTION), 1);
        assert_eq!(warm_batch(8, DEFAULT_POOL_FRACTION), 2);
        assert_eq!(warm_batch(3, DEFAULT_POOL_FRACTION), 1);
    }
}
