//! Operations of WebAssembly that Rust has no single one for.

use super::machine::{Answer, failed};

/// A whole number with a sign, which some operations take for one without.
pub trait Whole: Copy {
    fn checked_div(self, by: Self) -> Option<Self>;
    fn checked_div_u(self, by: Self) -> Option<Self>;
    fn checked_rem(self, by: Self) -> Option<Self>;
    fn checked_rem_u(self, by: Self) -> Option<Self>;
}

macro_rules! whole {
    ($($type:ident)*) => {$(
        impl Whole for $type {
            #[inline(always)]
            fn checked_div(self, by: Self) -> Option<Self> {
                $type::checked_div(self, by)
            }
            #[inline(always)]
            fn checked_div_u(self, by: Self) -> Option<Self> {
                self.cast_unsigned().checked_div(by.cast_unsigned()).map(|n| n.cast_signed())
            }
            #[inline(always)]
            fn checked_rem(self, by: Self) -> Option<Self> {
                // The rest of the lowest number by -1 is 0, though its quotient has no place.
                (by != 0).then(|| self.wrapping_rem(by))
            }
            #[inline(always)]
            fn checked_rem_u(self, by: Self) -> Option<Self> {
                self.cast_unsigned().checked_rem(by.cast_unsigned()).map(|n| n.cast_signed())
            }
        }
    )*};
}
whole!(i32 i64);

#[inline(always)]
fn divided<T>(result: Option<T>) -> Answer<T> {
    match result {
        Some(result) => Ok(result),
        None => failed("it divided by zero, or the result has no place"),
    }
}

#[inline(always)]
pub fn div<T: Whole>(a: T, b: T) -> Answer<T> {
    divided(a.checked_div(b))
}
#[inline(always)]
pub fn div_u<T: Whole>(a: T, b: T) -> Answer<T> {
    divided(a.checked_div_u(b))
}
#[inline(always)]
pub fn rem<T: Whole>(a: T, b: T) -> Answer<T> {
    divided(a.checked_rem(b))
}
#[inline(always)]
pub fn rem_u<T: Whole>(a: T, b: T) -> Answer<T> {
    divided(a.checked_rem_u(b))
}

/// The types that a number with a point can be cut to.
pub trait Cut: Sized {
    fn cut(from: f64) -> Option<Self>;
}

macro_rules! cut {
    ($($type:ident)*) => {$(
        impl Cut for $type {
            #[inline]
            #[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss, clippy::cast_sign_loss)]
            #[allow(clippy::cast_lossless)]
            fn cut(from: f64) -> Option<Self> {
                let whole = from.trunc();
                // One more than the largest, which is a power of two: a float has it exactly.
                let end = ($type::MAX / 2 + 1) as f64 * 2.0;
                (whole >= $type::MIN as f64 && whole < end).then_some(whole as $type)
            }
        }
    )*};
}
cut!(i32 u32 i64 u64);

/// The whole part of a number. One that is too large, or none at all, ends the call.
#[inline]
pub fn whole<T: Cut>(from: f64) -> Answer<T> {
    match T::cut(from) {
        Some(whole) => Ok(whole),
        None => failed("a number is too large for a whole one"),
    }
}

/// A number with a point, as the two functions below need it.
pub trait Float: Copy + PartialOrd + std::ops::Add<Output = Self> {
    fn is_negative(self) -> bool;
}
impl Float for f32 {
    fn is_negative(self) -> bool {
        self.is_sign_negative()
    }
}
impl Float for f64 {
    fn is_negative(self) -> bool {
        self.is_sign_negative()
    }
}

/// The smaller one. Unlike Rust's, it gives `NaN` when one is, and -0 is smaller than 0.
#[inline]
pub fn min<T: Float>(a: T, b: T) -> T {
    match a.partial_cmp(&b) {
        Some(std::cmp::Ordering::Less) => a,
        Some(std::cmp::Ordering::Greater) => b,
        Some(std::cmp::Ordering::Equal) => {
            if a.is_negative() {
                a
            } else {
                b
            }
        }
        None => a + b,
    }
}

/// The larger one, with the same rules.
#[inline]
pub fn max<T: Float>(a: T, b: T) -> T {
    match a.partial_cmp(&b) {
        Some(std::cmp::Ordering::Less) => b,
        Some(std::cmp::Ordering::Greater) => a,
        Some(std::cmp::Ordering::Equal) => {
            if a.is_negative() {
                b
            } else {
                a
            }
        }
        None => a + b,
    }
}

/// A vector with the same half twice.
#[inline(always)]
#[must_use]
pub fn twice(half: u64) -> u128 {
    u128::from(half) | u128::from(half) << 64
}

/// A vector with the same quarter four times.
#[inline(always)]
#[must_use]
pub fn fourfold(quarter: u32) -> u128 {
    twice(u64::from(quarter) | u64::from(quarter) << 32)
}

#[inline(always)]
#[must_use]
#[allow(clippy::cast_possible_truncation)]
pub fn quarter<const LANE: u32>(vector: u128) -> u32 {
    (vector >> (LANE * 32)) as u32
}

#[inline(always)]
#[must_use]
#[allow(clippy::cast_possible_truncation)]
pub fn half<const LANE: u32>(vector: u128) -> u64 {
    (vector >> (LANE * 64)) as u64
}

#[inline(always)]
#[must_use]
pub fn with_half<const LANE: u32>(vector: u128, half: u64) -> u128 {
    let place = LANE * 64;
    vector & !(u128::from(u64::MAX) << place) | u128::from(half) << place
}

/// Bytes of two vectors: byte `i` of `LANES` says which one byte `i` of the result is.
#[inline(always)]
#[must_use]
pub fn shuffle<const LANES: u128>(a: u128, b: u128) -> u128 {
    let (a, b, lanes) = (a.to_le_bytes(), b.to_le_bytes(), LANES.to_le_bytes());
    u128::from_le_bytes(std::array::from_fn(|i| {
        let lane = usize::from(lanes[i]);
        if lane < 16 { a[lane] } else { b[lane & 15] }
    }))
}

#[inline(always)]
fn floats(a: u128, b: u128, each: impl Fn(f64, f64) -> f64) -> u128 {
    let one = |a: u64, b: u64| u128::from(each(f64::from_bits(a), f64::from_bits(b)).to_bits());
    one(half::<0>(a), half::<0>(b)) | one(half::<1>(a), half::<1>(b)) << 64
}

#[inline(always)]
#[must_use]
pub fn add_floats(a: u128, b: u128) -> u128 {
    floats(a, b, |a, b| a + b)
}
#[inline(always)]
#[must_use]
pub fn sub_floats(a: u128, b: u128) -> u128 {
    floats(a, b, |a, b| a - b)
}
#[inline(always)]
#[must_use]
pub fn mul_floats(a: u128, b: u128) -> u128 {
    floats(a, b, |a, b| a * b)
}
#[inline(always)]
#[must_use]
pub fn div_floats(a: u128, b: u128) -> u128 {
    floats(a, b, |a, b| a / b)
}

/// The two numbers of 32 bits in the lower half, with 64 bits each.
#[inline(always)]
#[must_use]
#[allow(clippy::cast_possible_truncation)]
pub fn promote(vector: u128) -> u128 {
    let one = |bits: u32| u128::from(f64::from(f32::from_bits(bits)).to_bits());
    one(vector as u32) | one((vector >> 32) as u32) << 64
}
