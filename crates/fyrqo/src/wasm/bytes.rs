//! Vectors of sixteen bytes. Duoryn's texts and tables are read with these, so they are what most calls spend their time
//! in. The compiler finds no vector instructions for a loop over the bytes of a `u128`, so they are named here.

#[cfg(target_arch = "x86_64")]
mod own {
    use std::arch::x86_64::*;

    #[inline(always)]
    #[allow(clippy::cast_possible_truncation)]
    fn vector(of: u128) -> __m128i {
        // SAFETY: SSE2 is a part of x86-64, so every processor of this target has it.
        unsafe { _mm_set_epi64x(((of >> 64) as u64).cast_signed(), (of as u64).cast_signed()) }
    }
    #[inline(always)]
    fn number(of: __m128i) -> u128 {
        // SAFETY: as in `vector`.
        let (low, high) = unsafe { (_mm_cvtsi128_si64(of), _mm_cvtsi128_si64(_mm_unpackhi_epi64(of, of))) };
        u128::from(low.cast_unsigned()) | u128::from(high.cast_unsigned()) << 64
    }

    macro_rules! two {
        ($($name:ident $instruction:ident)*) => {$(
            #[inline(always)]
            pub fn $name(a: u128, b: u128) -> u128 {
                // SAFETY: as in `vector`.
                number(unsafe { $instruction(vector(a), vector(b)) })
            }
        )*};
    }
    two!(equal_bytes _mm_cmpeq_epi8 greater_bytes _mm_cmpgt_epi8 min_bytes _mm_min_epu8 add_bytes _mm_add_epi8);

    #[inline(always)]
    pub fn bitmask(of: u128) -> i32 {
        // SAFETY: as in `vector`.
        unsafe { _mm_movemask_epi8(vector(of)) }
    }
}

#[cfg_attr(target_arch = "x86_64", allow(dead_code))]
mod any {
    //! Whole words: the seven low bits of each byte are added apart from the highest one, so none reaches the next byte.
    const LOW: u128 = u128::from_ne_bytes([0x7f; 16]);
    const HIGH: u128 = !LOW;

    /// All bits of each byte whose highest one is set.
    #[inline(always)]
    fn spread(high: u128) -> u128 {
        let ones = (high & HIGH) >> 7;
        // `0x80 - 1` is `0x7f`, and a byte without the bit takes nothing.
        (ones << 7) | ((ones << 7) - ones)
    }

    #[inline(always)]
    pub fn equal_bytes(a: u128, b: u128) -> u128 {
        let other = a ^ b;
        spread(!(((other & LOW) + LOW) | other))
    }
    /// Whether each byte of `a` is at least that of `b`, in the highest bit.
    #[inline(always)]
    fn at_least(a: u128, b: u128) -> u128 {
        let low = (a & LOW | HIGH) - (b & LOW);
        (a & !b) | (!(a ^ b) & low)
    }
    #[inline(always)]
    pub fn greater_bytes(a: u128, b: u128) -> u128 {
        // With the other highest bit the numbers with a sign have the order of those without.
        spread(!at_least(b ^ HIGH, a ^ HIGH))
    }
    #[inline(always)]
    pub fn min_bytes(a: u128, b: u128) -> u128 {
        let second = spread(at_least(a, b));
        (b & second) | (a & !second)
    }
    #[inline(always)]
    pub fn add_bytes(a: u128, b: u128) -> u128 {
        ((a & LOW) + (b & LOW)) ^ ((a ^ b) & HIGH)
    }
    #[inline(always)]
    #[allow(clippy::cast_possible_truncation, clippy::cast_possible_wrap)]
    pub fn bitmask(of: u128) -> i32 {
        // The product brings the bit of byte `i` to bit `56 + i`.
        let half = |of: u64| (((of & HIGH as u64) >> 7).wrapping_mul(0x0102_0408_1020_4080) >> 56) as i32;
        half(of as u64) | half((of >> 64) as u64) << 8
    }
}

#[cfg(not(target_arch = "x86_64"))]
use any as own;
pub use own::{add_bytes, bitmask, equal_bytes, greater_bytes, min_bytes};

#[cfg(test)]
mod tests {
    use super::*;

    type Two = fn(u128, u128) -> u128;

    #[test]
    fn both_ways_are_what_each_byte_alone_gives() {
        let one = |a: u128, b: u128, each: fn(u8, u8) -> u8| {
            let (a, b) = (a.to_le_bytes(), b.to_le_bytes());
            u128::from_le_bytes(std::array::from_fn(|i| each(a[i], b[i])))
        };
        let equal = |a, b| one(a, b, |a, b| if a == b { 0xff } else { 0 });
        let greater = |a, b| one(a, b, |a, b| if a.cast_signed() > b.cast_signed() { 0xff } else { 0 });
        // Every pair of bytes, beside others that could reach over.
        let mut seed = 1_u128;
        for a in 0..=255_u8 {
            for b in 0..=255_u8 {
                seed = seed.wrapping_mul(0x2360_ed05_1fc6_5da4_4385_df64_9fcc_f645).wrapping_add(99);
                let (mut x, mut y) = (seed.to_le_bytes(), seed.rotate_left(41).to_le_bytes());
                let at = usize::from(a ^ b) % 16;
                (x[at], y[at]) = (a, b);
                let (x, y) = (u128::from_le_bytes(x), u128::from_le_bytes(y));
                for equals in [equal_bytes as Two, any::equal_bytes] {
                    assert_eq!(equals(x, y), equal(x, y));
                    assert_eq!(equals(x, x), u128::MAX);
                }
                for greaters in [greater_bytes as Two, any::greater_bytes] {
                    assert_eq!(greaters(x, y), greater(x, y));
                }
                for lowest in [min_bytes as Two, any::min_bytes] {
                    assert_eq!(lowest(x, y), one(x, y, u8::min));
                }
                for sum in [add_bytes as Two, any::add_bytes] {
                    assert_eq!(sum(x, y), one(x, y, u8::wrapping_add));
                }
                let bits = (0..16).fold(0, |bits, i| bits | i32::from(x.to_le_bytes()[i] >> 7) << i);
                assert_eq!((bitmask(x), any::bitmask(x)), (bits, bits));
            }
        }
    }
}
