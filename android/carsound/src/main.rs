//! 회사차 도착 알림음 예시를 WAV(44.1kHz 16비트 단음)로 만든다. 2026-11-30.
//! 고른 소리는 app/src/main/res/raw/ 로 복사한다(파일 이름은 영문 소문자만 된다).
//! 2026-11-30 사용자가 B(car_b_rising)를 골라 res/raw/car_arrive.wav 로 넣었다. 소리를 바꾸면 PushService 의 CH_CAR 번호도 올린다.
//! 사용: cargo run --release -- <출력 폴더>

use std::f64::consts::PI;
use std::{env, fs, path::Path};

const RATE: u32 = 44_100;
const PEAK: f64 = 0.85; // 찢어지지 않게 최대 음량을 조금 남긴다

/// 한 음: 시작 초, 주파수, 길이 초, 음량, 배음(배수, 세기)
#[derive(Clone)]
struct Note {
    at: f64,
    hz: f64,
    len: f64,
    gain: f64,
    partials: &'static [(f64, f64)],
}

const BELL: &[(f64, f64)] = &[(1.0, 1.0), (2.0, 0.35), (3.0, 0.12), (4.2, 0.06)];
const MARIMBA: &[(f64, f64)] = &[(1.0, 1.0), (4.0, 0.25), (10.0, 0.05)];
const BEEP: &[(f64, f64)] = &[(1.0, 1.0), (3.0, 0.18), (5.0, 0.06)];

fn render(notes: &[Note], decay: f64) -> Vec<f64> {
    let total = notes.iter().map(|n| n.at + n.len).fold(0.0, f64::max) + 0.05;
    let mut out = vec![0.0; (total * RATE as f64) as usize];
    for n in notes {
        let start = (n.at * RATE as f64) as usize;
        let count = (n.len * RATE as f64) as usize;
        for i in 0..count {
            let t = i as f64 / RATE as f64;
            let attack = (t / 0.006).min(1.0); // 6ms 로 올려 '딱' 소리 방지
            let release = ((n.len - t) / 0.03).clamp(0.0, 1.0); // 끝 30ms 로 내림
            let env = attack * release * (-t * decay).exp();
            let wave: f64 = n.partials.iter()
                .map(|&(mult, amp)| amp * (2.0 * PI * n.hz * mult * t).sin() * (-t * decay * (mult - 1.0) * 0.6).exp())
                .sum();
            out[start + i] += n.gain * env * wave;
        }
    }
    let max = out.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    if max > 0.0 {
        out.iter_mut().for_each(|v| *v *= PEAK / max);
    }
    out
}

fn wav(samples: &[f64]) -> Vec<u8> {
    let data_len = (samples.len() * 2) as u32;
    let mut b = Vec::with_capacity(44 + data_len as usize);
    b.extend_from_slice(b"RIFF");
    b.extend_from_slice(&(36 + data_len).to_le_bytes());
    b.extend_from_slice(b"WAVEfmt ");
    b.extend_from_slice(&16u32.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes()); // PCM
    b.extend_from_slice(&1u16.to_le_bytes()); // 단음
    b.extend_from_slice(&RATE.to_le_bytes());
    b.extend_from_slice(&(RATE * 2).to_le_bytes());
    b.extend_from_slice(&2u16.to_le_bytes());
    b.extend_from_slice(&16u16.to_le_bytes());
    b.extend_from_slice(b"data");
    b.extend_from_slice(&data_len.to_le_bytes());
    for s in samples {
        b.extend_from_slice(&((s.clamp(-1.0, 1.0) * i16::MAX as f64) as i16).to_le_bytes());
    }
    b
}

fn n(at: f64, hz: f64, len: f64, gain: f64, partials: &'static [(f64, f64)]) -> Note {
    Note { at, hz, len, gain, partials }
}

/// A 딩동 두 번: 현관 초인종처럼 '왔다'는 뜻. 미5 → 도5, 쉬고 한 번 더.
fn ding_dong() -> Vec<f64> {
    let pair = |o: f64| [n(o, 659.3, 1.1, 1.0, BELL), n(o + 0.45, 523.3, 1.4, 1.0, BELL)];
    render(&[pair(0.0), pair(1.9)].concat(), 2.2)
}

/// B 올라가는 마림바 네 음: 도-미-솔-도, 두 번. '곧 도착' 같은 밝은 느낌.
fn rising() -> Vec<f64> {
    let run = |o: f64| [
        n(o, 523.3, 0.5, 0.9, MARIMBA), n(o + 0.13, 659.3, 0.5, 0.9, MARIMBA),
        n(o + 0.26, 784.0, 0.5, 0.9, MARIMBA), n(o + 0.39, 1046.5, 0.9, 1.0, MARIMBA),
    ];
    render(&[run(0.0), run(1.3)].concat(), 4.5)
}

/// C 삑삑삑 × 2: 차 경적처럼 짧고 또렷하게(라5 + 도#6 를 겹쳐 경적 느낌). 시끄러운 사무실용.
fn beeps() -> Vec<f64> {
    let mut notes = Vec::new();
    for group in [0.0, 1.2] {
        for k in 0..3 {
            let at = group + k as f64 * 0.22;
            notes.push(n(at, 880.0, 0.14, 1.0, BEEP));
            notes.push(n(at, 1108.7, 0.14, 0.7, BEEP));
        }
    }
    render(&notes, 1.0)
}

fn main() {
    let dir = env::args().nth(1).unwrap_or_else(|| ".".into());
    fs::create_dir_all(&dir).expect("출력 폴더를 만들 수 없음");
    for (name, s) in [("car_a_dingdong", ding_dong()), ("car_b_rising", rising()), ("car_c_beeps", beeps())] {
        let path = Path::new(&dir).join(format!("{name}.wav"));
        fs::write(&path, wav(&s)).expect("파일을 쓸 수 없음");
        println!("{} {:.1}초", path.display(), s.len() as f64 / RATE as f64);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sounds_are_short_and_not_clipped() {
        for s in [ding_dong(), rising(), beeps()] {
            let secs = s.len() as f64 / RATE as f64;
            assert!((1.0..=4.5).contains(&secs), "{secs}");
            assert!(s.iter().all(|v| v.abs() <= PEAK + 1e-9));
            assert!(s.iter().any(|v| v.abs() > PEAK * 0.99), "정규화됨");
        }
    }

    #[test]
    fn wav_header_matches_length() {
        let b = wav(&[0.0; 10]);
        assert_eq!(&b[0..4], b"RIFF");
        assert_eq!(b.len(), 44 + 20);
        assert_eq!(u32::from_le_bytes(b[40..44].try_into().unwrap()), 20);
    }
}
