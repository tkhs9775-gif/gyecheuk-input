//! 도면 화면의 '오늘 잰 것' 가리기(2027-01-02). 화면 연결: web/drawing.js pinsTodayInfo → rust-core.js pinsToday.
//!
//! 규칙:
//! - 계측기 종류(type)가 있는 동그라미만 센다. 종류 없는 동그라미는 맨홀·집수정 같은 글자 표시로 쓴다.
//! - done: 값(text)이 있고 측정일(date)이 오늘.
//! - stale: 값은 있는데 측정일이 오늘이 아님(도면에서 흐리게 보여 오늘 값과 가린다).
//! - 값이 없으면 어느 쪽도 아니다(아직 안 잼).
//!
//! json.rs 가 ai 기능에 묶여 있어 이 모듈도 같이 묶는다(화면 전용 규칙).
#![cfg(feature = "ai")]

use crate::json::{self, Value};
use crate::lock::{read_units, text, unpack};
use crate::valuefix::js_trim;

#[derive(Debug, PartialEq, Default)]
pub struct Today {
    /// 종류 있는 동그라미 수
    pub total: usize,
    pub done: usize,
    /// 지난 값이 보이는 동그라미의 자리(입력 배열에서 몇 번째인지)
    pub stale: Vec<usize>,
}

/// 화면의 `String(p.text || '').trim() !== ''` 와 같다
fn has_value(v: Option<&Value>) -> bool {
    match v {
        Some(Value::Str(s)) => !js_trim(s).is_empty(),
        Some(Value::Num(n)) => *n != 0.0 && !n.is_nan(),
        _ => false,
    }
}

pub fn pins_today(pins: &Value, today: &str) -> Today {
    let mut out = Today::default();
    for (i, p) in pins.as_arr().unwrap_or(&[]).iter().enumerate() {
        if !p.get("type").and_then(Value::as_str).is_some_and(|t| !t.is_empty()) {
            continue;
        }
        out.total += 1;
        if !has_value(p.get("text")) {
            continue;
        }
        if !today.is_empty() && p.get("date").and_then(Value::as_str) == Some(today) {
            out.done += 1;
        } else {
            out.stale.push(i);
        }
    }
    out
}

/// `{"total":3,"done":1,"stale":[2]}`. 망가진 JSON 이면 None
pub fn pins_today_json(pins: &str, today: &str) -> Option<String> {
    let t = pins_today(&json::parse(pins)?, today);
    let stale: Vec<String> = t.stale.iter().map(|i| i.to_string()).collect();
    Some(format!("{{\"total\":{},\"done\":{},\"stale\":[{}]}}", t.total, t.done, stale.join(",")))
}

/// # Safety
/// 묶음 = [동그라미 배열 JSON, 오늘]. 결과 JSON 을 `out` 에 UTF-16 으로 쓰고 글자 수를 돌려준다.
/// -1 = 망가진 입력, -2 = out 이 모자람. `ptr` 은 `units * 2`, `out` 은 `out_cap * 2` 바이트.
#[no_mangle]
pub unsafe extern "C" fn wasm_pins_today(ptr: *const u8, units: usize, out: *mut u8, out_cap: usize) -> i32 {
    let buf = read_units(ptr, units);
    let parts = unpack(&buf);
    let [pins, today] = &parts[..] else { return -1 };
    let (Some(pins), Some(today)) = (text(pins), text(today)) else { return -1 };
    let Some(res) = pins_today_json(&pins, &today) else { return -1 };
    let u: Vec<u16> = res.encode_utf16().collect();
    if out.is_null() || u.len() > out_cap {
        return -2;
    }
    let dst = core::slice::from_raw_parts_mut(out, u.len() * 2);
    for (i, c) in u.iter().enumerate() {
        dst[i * 2..i * 2 + 2].copy_from_slice(&c.to_le_bytes());
    }
    u.len() as i32
}

#[cfg(test)]
mod tests {
    use super::*;

    const PINS: &str = r#"[
        {"id":"a","type":"W","text":"-3.25","date":"2027-01-02"},
        {"id":"b","type":"H","text":"-12.0","date":"2026-12-30"},
        {"id":"c","type":"S","text":"","date":"2026-12-30"},
        {"id":"d","type":"","text":"집수정","date":"2026-12-30"},
        {"id":"e","text":"맨홀"},
        {"id":"f","type":"W","text":"   ","date":"2027-01-02"},
        {"id":"g","type":"C","text":"0.2"}
    ]"#;

    #[test]
    fn counts_only_typed_pins_and_splits_today_from_old() {
        let t = pins_today(&json::parse(PINS).unwrap(), "2027-01-02");
        assert_eq!(t.total, 5, "종류 없는 d·e 는 세지 않는다");
        assert_eq!(t.done, 1, "오늘 값은 a 하나(f 는 빈칸뿐)");
        assert_eq!(t.stale, vec![1, 6], "지난 날짜 b, 날짜 없는 g");
    }

    #[test]
    fn without_today_nothing_is_done() {
        let t = pins_today(&json::parse(PINS).unwrap(), "");
        assert_eq!((t.total, t.done), (5, 0));
        assert_eq!(t.stale, vec![0, 1, 6]);
    }

    #[test]
    fn json_shape_and_broken_input() {
        assert_eq!(pins_today_json(PINS, "2027-01-02").as_deref(), Some(r#"{"total":5,"done":1,"stale":[1,6]}"#));
        assert_eq!(pins_today_json("[]", "2027-01-02").as_deref(), Some(r#"{"total":0,"done":0,"stale":[]}"#));
        assert_eq!(pins_today_json("{}", "2027-01-02").as_deref(), Some(r#"{"total":0,"done":0,"stale":[]}"#), "배열이 아니면 빈 것으로 본다");
        assert_eq!(pins_today_json("[", "2027-01-02"), None);
    }
}
