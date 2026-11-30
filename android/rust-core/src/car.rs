//! 회사차 도착 알림 — 판단은 전부 이 파일이 한다 (2026-11-30). 자바·JS 는 입출력만 한다.
//!   폰(JNI · 직원용·Pro 앱의 CarService: 위치 읽기·알림 띄우기·보내기): `car_start_json` · `car_step_json` · `car_finish_json` · `car_after_post`
//!   중계 서버(wasm text_call 8~10 · worker/src/car.js: KV·FCM): 사무실 기기·회사 위치 / 도착·위치·운행 끝 / 보낸 뒤 정리
//!   화면(wasm text_call 11~14 · web/car.js: 그리기): 운전자 카드 글 / 사무실 화면 큰 글 / 거리 글 / 끝난 까닭 글
//!
//! 규칙
//! 1. 도착 알림(arrive): 회사 반경 밖에 있다가 안으로 들어올 때 한 번. 회사에서 출발할 때(반경 안에서 시작)는 울리지 않는다.
//!    한 번 울린 뒤에는 반경의 1.2배 밖으로 나갔다 와야 다시 울릴 수 있고(경계에서 흔들릴 때 되풀이 방지),
//!    그래도 마지막 알림 뒤 30분 안에는 다시 울리지 않는다.
//! 2. 위치 보내기(pos): 회사 5km 안에서만, 20초에 한 번. 그 밖에서는 위치를 어디에도 보내지 않는다.
//! 3. 자동 종료(end): 회사 150m 안에 3분 머묾(나갔다 온 뒤에만) / 밖에서 반경 안으로 들어온 뒤 20분 내내 반경 안 / 시작 뒤 12시간.
//!    운전자가 [운행 종료]를 잊어도 퇴근 뒤까지 위치를 읽지 않게 하려는 것.
//! 4. 정확도가 100m 보다 나쁜 위치는 버린다(기지국 위치로 경계를 넘은 것처럼 보이는 일 방지 — 기본 반경이 300m 라 2026-11-30 300→100m 로 조임).
//!    150m 머묾 판정도 100m 이내 위치만 쓴다.
//! 반경 기본값 300m(2026-11-30 사용자 결정, 어림 1분 전에 울림). 사무실 화면에서 300m / 500m / 1km 를 고른다.
//!
//! 시각은 모두 폰 시계의 밀리초다. 위치·시각 값은 이 함수 밖으로 저장하지 않는다(상태는 서비스가 메모리에 들고 있다).

pub const DEFAULT_RADIUS_M: f64 = 300.0;
const MIN_RADIUS_M: f64 = 300.0;
const MAX_RADIUS_M: f64 = 5000.0;
const REARM_FACTOR: f64 = 1.2;
const COOLDOWN_MS: i64 = 30 * 60 * 1000;
const TRACK_M: f64 = 5000.0;
const POS_EVERY_MS: i64 = 20 * 1000;
const HOME_M: f64 = 150.0;
const HOME_STAY_MS: i64 = 3 * 60 * 1000;
const AFTER_ARRIVE_END_MS: i64 = 20 * 60 * 1000;
pub const MAX_TRIP_MS: i64 = 12 * 60 * 60 * 1000;
const MAX_ACC_M: f64 = 100.0;
const HOME_ACC_M: f64 = 100.0;
pub const GPS_EVERY_MS: i64 = 5 * 1000;
const NOTE_EVERY_MS: i64 = 15 * 1000;   // 상시 알림의 '회사까지 ○km' 글자를 고치는 간격

const EARTH_M: f64 = 6_371_000.0;
const ROAD_FACTOR: f64 = 1.3;      // 직선 거리 → 길 거리 어림
const SPEED_UNKNOWN: f64 = 8.3;    // 속도를 모르거나 멈춰 있을 때 시속 30km 로 본다
const SPEED_MIN: f64 = 4.0;
const SPEED_MAX: f64 = 25.0;
const ETA_MAX_MIN: u32 = 99;

#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(target_arch = "wasm32"), derive(serde::Deserialize))]
pub struct Office {
    pub lat: f64,
    pub lng: f64,
    #[cfg_attr(not(target_arch = "wasm32"), serde(default))]
    pub radius: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Default)]
#[cfg_attr(not(target_arch = "wasm32"), derive(serde::Deserialize), serde(default))]
pub struct State {
    pub started: i64,     // 운행 시작 시각
    pub seen: bool,       // 쓸 만한 위치를 한 번이라도 받았다
    pub armed: bool,      // 반경 밖에 있어서, 들어오면 알릴 수 있다
    pub away: bool,       // 회사에서 300m 넘게 떨어진 적이 있다
    pub alert: i64,       // 마지막 도착 알림 시각(0 = 없음)
    pub inside: i64,      // 밖에서 반경 안으로 들어온 시각(0 = 아님, 반경 1.2배 밖으로 나가면 지운다)
    pub home: i64,        // 회사 150m 안에 들어와 머물기 시작한 시각(0 = 아님)
    pub pos: i64,         // 마지막으로 위치를 보낸 시각(0 = 없음)
    pub noted: i64,       // 상시 알림 글을 마지막으로 고친 시각(0 = 없음)
}

#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(target_arch = "wasm32"), derive(serde::Deserialize))]
pub struct Fix {
    pub lat: f64,
    pub lng: f64,
    #[cfg_attr(not(target_arch = "wasm32"), serde(default))]
    pub acc: f64,
    #[cfg_attr(not(target_arch = "wasm32"), serde(default))]
    pub speed: f64,
    pub t: i64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Step {
    pub state: State,
    pub dist: f64,            // 회사까지 직선 거리(m). 위치를 버렸으면 -1
    pub eta: u32,             // 도착까지 어림 분
    pub arrive: bool,
    pub pos: bool,
    pub note: bool,           // 상시 알림의 거리 글을 고칠 때다
    pub end: &'static str,    // "" | "arrived" | "timeout"
}

pub fn radius_of(office: Office) -> f64 {
    if office.radius.is_finite() && office.radius > 0.0 { office.radius.clamp(MIN_RADIUS_M, MAX_RADIUS_M) } else { DEFAULT_RADIUS_M }
}

fn valid_place(lat: f64, lng: f64) -> bool {
    lat.is_finite() && lng.is_finite() && lat.abs() <= 90.0 && lng.abs() <= 180.0 && !(lat == 0.0 && lng == 0.0)
}

pub fn distance_m(lat1: f64, lng1: f64, lat2: f64, lng2: f64) -> f64 {
    let (p1, p2) = (lat1.to_radians(), lat2.to_radians());
    let (dp, dl) = ((lat2 - lat1).to_radians(), (lng2 - lng1).to_radians());
    let a = (dp / 2.0).sin().powi(2) + p1.cos() * p2.cos() * (dl / 2.0).sin().powi(2);
    2.0 * EARTH_M * a.sqrt().min(1.0).asin()
}

pub fn eta_min(dist_m: f64, speed_mps: f64) -> u32 {
    if !(dist_m > HOME_M) {
        return 0;
    }
    let v = if speed_mps.is_finite() && speed_mps >= 1.0 { speed_mps.clamp(SPEED_MIN, SPEED_MAX) } else { SPEED_UNKNOWN };
    ((dist_m * ROAD_FACTOR / v / 60.0).ceil() as u32).clamp(1, ETA_MAX_MIN)
}

pub fn step(office: Office, state: State, fix: Fix) -> Step {
    let mut s = state;
    let skip = |s: State, end: &'static str| Step { state: s, dist: -1.0, eta: 0, arrive: false, pos: false, note: false, end };
    if fix.t - s.started >= MAX_TRIP_MS {
        return skip(s, "timeout");
    }
    let acc_ok = fix.acc.is_finite() && fix.acc >= 0.0 && fix.acc <= MAX_ACC_M;
    if !valid_place(office.lat, office.lng) || !valid_place(fix.lat, fix.lng) || !acc_ok {
        return skip(s, "");
    }
    let radius = radius_of(office);
    let dist = distance_m(office.lat, office.lng, fix.lat, fix.lng);

    if !s.seen {
        s.seen = true;
        s.armed = dist > radius;
    } else if !s.armed && dist > radius * REARM_FACTOR {
        s.armed = true;
        s.inside = 0;
    }
    if dist > HOME_M * 2.0 {
        s.away = true;
    }

    let mut arrive = false;
    if s.armed && dist <= radius {
        s.armed = false;
        s.inside = fix.t;
        if s.alert == 0 || fix.t - s.alert >= COOLDOWN_MS {
            arrive = true;
            s.alert = fix.t;
        }
    }

    let mut pos = false;
    if dist <= TRACK_M && (arrive || s.pos == 0 || fix.t - s.pos >= POS_EVERY_MS) {
        s.pos = fix.t;
        pos = !arrive;   // 도착 알림이 위치를 함께 싣고 간다
    }

    let mut end = "";
    if dist <= HOME_M && fix.acc <= HOME_ACC_M && s.away {
        if s.home == 0 {
            s.home = fix.t;
        } else if fix.t - s.home >= HOME_STAY_MS {
            end = "arrived";
        }
    } else {
        s.home = 0;
    }
    if end.is_empty() && s.inside != 0 && fix.t - s.inside >= AFTER_ARRIVE_END_MS && dist <= radius {
        end = "arrived";
    }

    let note = end.is_empty() && (s.noted == 0 || fix.t - s.noted >= NOTE_EVERY_MS);
    if note {
        s.noted = fix.t;
    }
    Step { state: s, dist, eta: eta_min(dist, fix.speed), arrive, pos, note, end }
}

/// 거리 글자: 1000m 부터 km 소수 한 자리(반올림). 폰 알림·서버 알림 글·화면이 모두 이 함수 하나를 쓴다
pub fn km_text(m: f64) -> String {
    if !m.is_finite() {
        return "?".into();
    }
    let whole = (m + 0.5).floor() as i64;
    if whole >= 1000 {
        let tenths = (m / 100.0 + 0.5).floor() as i64;   // 미터로 먼저 반올림하지 않는다(1049.5m 는 1.0km)
        format!("{}.{}km", tenths / 10, tenths % 10)
    } else {
        format!("{whole}m")
    }
}

// ---------- 폰(JNI): 운행 서비스가 부르는 창구. 자바는 위치 읽기·알림 띄우기·보내기만 한다 ----------
#[cfg(not(target_arch = "wasm32"))]
mod phone {
    use super::*;
    use serde::Deserialize;
    use serde_json::{json, Value};

    const ARRIVE_TRIES: u32 = 3;   // 도착 알림은 답을 못 받으면 다시 보낸다(서버가 10분 안 중복을 걸러 준다)
    const RETRY_MS: i64 = 4_000;

    #[derive(Deserialize)]
    struct StartInput {
        #[serde(default)]
        code: String,
        #[serde(default)]
        url: String,
        lat: f64,
        lng: f64,
        #[serde(default)]
        radius: f64,
        now: i64,
    }

    /// 운행 시작. 접속 코드가 없거나 서버 주소가 https 가 아니면 {"ok":false} — 서비스는 시작하지 않는다.
    /// 되면 서비스가 들고 있을 것(회사 위치·첫 상태)과 숫자(위치 읽는 간격·가장 긴 운행 시간)를 준다.
    pub fn car_start_json(input: &str) -> String {
        match serde_json::from_str::<StartInput>(input) {
            Ok(i) if !i.code.is_empty() && i.url.starts_with("https://") => json!({
                "ok": true,
                "office": { "lat": i.lat, "lng": i.lng, "radius": i.radius },
                "state": { "started": i.now },
                "gpsEveryMs": GPS_EVERY_MS,
                "maxTripMs": MAX_TRIP_MS,
            })
            .to_string(),
            _ => json!({ "ok": false }).to_string(),
        }
    }

    // 서버 /car 로 보낼 글
    fn body(code: &str, user: &str, event: &str, t: i64, place: Option<(f64, f64, i64, u32)>) -> String {
        let mut o = json!({ "code": code, "event": event, "user": user, "t": t });
        if let Some((lat, lng, dist, eta)) = place {
            o["lat"] = json!(lat);
            o["lng"] = json!(lng);
            o["dist"] = json!(dist);
            o["eta"] = json!(eta);
        }
        o.to_string()
    }

    #[derive(Deserialize)]
    struct StepInput {
        #[serde(default)]
        code: String,
        #[serde(default)]
        user: String,
        office: Office,
        #[serde(default)]
        state: State,
        fix: Fix,
    }

    /// 위치 하나마다 부른다. 입력이 깨졌으면 {"ok":false} — 서비스는 아무것도 하지 않는다.
    /// send = 서버로 보낼 것({body, tries}) 또는 null · note = 상시 알림에 적을 글(고칠 때가 아니면 "") · end = 운행을 끝낼 까닭("" 이면 계속)
    pub fn car_step_json(input: &str) -> String {
        let Ok(i) = serde_json::from_str::<StepInput>(input) else {
            return json!({ "ok": false }).to_string();
        };
        let r = step(i.office, i.state, i.fix);
        let s = r.state;
        let dist = if r.dist < 0.0 { -1 } else { r.dist.round() as i64 };
        let event = if r.arrive { "arrive" } else if r.pos { "pos" } else { "" };
        let send = if event.is_empty() {
            Value::Null
        } else {
            json!({ "body": body(&i.code, &i.user, event, i.fix.t, Some((i.fix.lat, i.fix.lng, dist, r.eta))), "tries": if r.arrive { ARRIVE_TRIES } else { 1 } })
        };
        json!({
            "ok": true,
            "state": { "started": s.started, "seen": s.seen, "armed": s.armed, "away": s.away, "alert": s.alert, "inside": s.inside, "home": s.home, "pos": s.pos, "noted": s.noted },
            "dist": dist,
            "eta": r.eta,
            "arrive": r.arrive,
            "pos": r.pos,
            "end": r.end,
            "note": if r.note { format!("회사까지 {}", km_text(r.dist)) } else { String::new() },
            "send": send,
        })
        .to_string()
    }

    #[derive(Deserialize)]
    struct FinishInput {
        #[serde(default)]
        code: String,
        #[serde(default)]
        user: String,
        #[serde(default)]
        why: String,
        now: i64,
    }

    /// 운행이 끝날 때 서버에 알릴 것. 서버가 접속 코드를 거절해서 끝난 것(denied)이면 보내지 않는다
    /// — 틀린 코드를 되풀이하면 이 폰의 다른 기능까지 10분 잠긴다.
    pub fn car_finish_json(input: &str) -> String {
        let send = match serde_json::from_str::<FinishInput>(input) {
            Ok(i) if i.why != "denied" => json!({ "body": body(&i.code, &i.user, "end", i.now, None), "tries": 1 }),
            _ => Value::Null,
        };
        json!({ "send": send }).to_string()
    }

    /// 서버 답(상태 번호, 못 닿았으면 0)을 보고 다음에 할 일:
    /// -1 = 접속 코드를 거절(403)·잠김(429) → 운행을 끝낸다 · 0 = 그만 보낸다 · 양수 = 그 ms 만큼 쉬고 다시 보낸다
    pub fn car_after_post(status: i32, attempt: i32, tries: i32) -> i64 {
        if status == 403 || status == 429 {
            return -1;
        }
        if (status > 0 && status < 500) || attempt >= tries {
            return 0;
        }
        RETRY_MS * attempt.max(1) as i64
    }
}
#[cfg(not(target_arch = "wasm32"))]
pub use phone::{car_after_post, car_finish_json, car_start_json, car_step_json};

// ---------- 중계 서버·화면(wasm text_call 8~14, ai.rs 가 넘겨 준다). JS 는 KV·FCM·그리기만 한다 ----------
// 글자열로만 주고받는다. 숫자 칸은 JS 가 String(숫자)로, 숫자가 아니면 'NaN' 을 넣는다(여기서 걸러진다).
#[cfg(feature = "ai")]
mod desk {
    use super::*;
    use crate::json::{self, Value};

    const MAX_LOG: usize = 50;
    const MAX_OFFICE_DEVICES: usize = 10;
    const MAX_USER_UNITS: usize = 40;
    const MAX_DIST_M: f64 = 1_000_000.0;
    // 같은 사람의 도착 알림이 이 안에 또 오면(폰이 답을 못 받아 다시 보낸 것) 다시 울리지 않는다. 진짜 재도착은 폰이 30분 뒤에야 보낸다
    const DEDUPE_MS: f64 = 10.0 * 60.0 * 1000.0;
    const STALE_MS: f64 = 2.0 * 60.0 * 1000.0;       // 이만큼 새 위치가 없으면 '신호 없음'으로 본다
    const END_SHOW_MS: f64 = 10.0 * 60.0 * 1000.0;   // 운행이 끝난 까닭을 카드에 보여 주는 시간

    fn num(s: &str) -> f64 {
        s.parse().unwrap_or(f64::NAN)
    }
    // JS Math.round 와 같다(반은 위로)
    fn js_round(v: f64) -> f64 {
        (v + 0.5).floor()
    }
    // 소수 다섯 자리 ≈ 1m
    fn round5(v: f64) -> f64 {
        js_round(v * 1e5) / 1e5
    }
    fn fnum(v: Option<f64>) -> String {
        v.map_or_else(|| "null".to_string(), |x| format!("{x}"))
    }
    // 알림 주소(FCM 토큰) 모양. index.js validToken 과 같다
    fn valid_token(t: &str) -> bool {
        t.len() > 20 && t.len() <= 400 && t.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b':' | b'-'))
    }
    // 이름: 제어 문자를 빼고 앞뒤 공백을 떼고 40자(UTF-16)까지
    fn clean_user(v: &str) -> String {
        let kept: String = v.chars().filter(|&c| c >= ' ' && c != '\u{7f}').collect();
        let trimmed = kept.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}');
        let mut units = 0;
        trimmed
            .chars()
            .take_while(|c| {
                units += c.len_utf16();
                units <= MAX_USER_UNITS
            })
            .collect()
    }

    // KV car:office — 회사 위치·반경·사무실 기기(주소, 이름, 넣은 시각)
    struct Desk {
        lat: Option<f64>,
        lng: Option<f64>,
        radius: f64,
        devices: Vec<(String, String, f64)>,
    }

    fn load_desk(raw: &str) -> Desk {
        let v = json::parse(raw).unwrap_or(Value::Null);
        let n = |k: &str| v.get(k).and_then(Value::as_num);
        let devices = v.get("devices").and_then(Value::as_arr).unwrap_or(&[]);
        Desk {
            lat: n("lat"),
            lng: n("lng"),
            radius: n("radius").unwrap_or(DEFAULT_RADIUS_M),
            devices: devices
                .iter()
                .filter_map(|d| {
                    let user = d.get("user").and_then(Value::as_str).unwrap_or("");
                    Some((d.get("token")?.as_str()?.to_string(), user.to_string(), d.get("at").and_then(Value::as_num).unwrap_or(0.0)))
                })
                .collect(),
        }
    }

    fn desk_json(d: &Desk) -> String {
        let devices = Value::Arr(
            d.devices
                .iter()
                .map(|(token, user, at)| Value::obj([("token", Value::Str(token.clone())), ("user", Value::Str(user.clone())), ("at", Value::Num(*at))]))
                .collect(),
        );
        format!("{{\"lat\":{},\"lng\":{},\"radius\":{},\"devices\":{}}}", fnum(d.lat), fnum(d.lng), d.radius as i64, devices.to_json())
    }

    fn bad(error: &str) -> Vec<String> {
        vec!["400".into(), format!("{{\"ok\":false,\"error\":\"{error}\"}}"), String::new()]
    }

    /// 8 — /car/office: [op, token, user, lat, lng, radius('' = 그대로), car:office, car:log, now] → [상태 번호, 답, car:office 에 쓸 글('' = 안 씀)]
    /// 답에는 기기 주소를 넣지 않는다 — 몇 대인지와 이 기기가 들어 있는지만.
    fn office_op(a: &[String]) -> Vec<String> {
        let [op, token, user, lat, lng, radius, office_raw, log_raw, now] = a else {
            return bad("bad_input");
        };
        let mut d = load_desk(office_raw);
        let mut save = String::new();
        match op.as_str() {
            "join" | "leave" => {
                if !valid_token(token) {
                    return bad("bad_token");
                }
                d.devices.retain(|x| x.0 != *token);
                if op == "join" {
                    if d.devices.len() >= MAX_OFFICE_DEVICES {
                        return bad("too_many");
                    }
                    d.devices.push((token.clone(), clean_user(user), num(now)));
                }
                save = desk_json(&d);
            }
            "place" => {
                let (la, ln) = (num(lat), num(lng));
                if !valid_place(la, ln) {
                    return bad("bad_place");
                }
                if !radius.is_empty() {
                    let r = num(radius);
                    if !(r >= MIN_RADIUS_M && r <= MAX_RADIUS_M) {
                        return bad("bad_radius");
                    }
                    d.radius = js_round(r);
                }
                d.lat = Some(round5(la));
                d.lng = Some(round5(ln));
                save = desk_json(&d);
            }
            "get" => {}
            _ => return bad("bad_op"),
        }
        let log = match json::parse(log_raw) {
            Some(v @ Value::Arr(_)) => v.to_json(),
            _ => "[]".to_string(),
        };
        let reply = format!(
            "{{\"ok\":true,\"office\":{{\"lat\":{},\"lng\":{},\"radius\":{},\"devices\":{}}},\"joined\":{},\"log\":{log},\"now\":{}}}",
            fnum(d.lat),
            fnum(d.lng),
            d.radius as i64,
            d.devices.len(),
            d.devices.iter().any(|x| x.0 == *token),
            num(now) as i64,
        );
        vec!["200".into(), reply, save]
    }

    /// 9 — /car: [event, user, lat, lng, dist, eta, car:office, car:log(도착일 때만 읽어서 준다), now]
    ///   → [상태 번호, 답('' = 아래 알림을 보낸 뒤 10 번으로 답을 만든다), car:log 에 쓸 글('' = 안 씀), 제목, 글, 우선순위, 유효 시간, 알림에 실을 값(JSON), 받을 기기 주소…]
    /// 이동 중 위치(pos)는 넘기기만 하고 어디에도 쓰지 않는다. 도착(arrive)만 기록에 남긴다(누가·언제·거리).
    fn event(a: &[String]) -> Vec<String> {
        let [event, user, lat, lng, dist, eta, office_raw, log_raw, now] = a else {
            return bad("bad_input");
        };
        let kind = match event.as_str() {
            "arrive" => "car",
            "pos" => "carpos",
            "end" => "carend",
            _ => return bad("bad_event"),
        };
        let user = Some(clean_user(user)).filter(|u| !u.is_empty()).unwrap_or_else(|| "회사차".to_string());
        let now = num(now);
        let mut place = String::new();   // 알림에 싣는 위치 칸(JSON 조각). 운행 끝에는 없다
        let (mut dist_m, mut eta_min) = (0.0, 0.0);
        if event != "end" {
            let (la, ln, di) = (num(lat), num(lng), num(dist));
            if !valid_place(la, ln) || !(di >= 0.0 && di <= MAX_DIST_M) {
                return bad("bad_place");
            }
            dist_m = js_round(di);
            let e = num(eta);
            eta_min = if e.is_finite() { js_round(e).clamp(0.0, ETA_MAX_MIN as f64) } else { 0.0 };
            place = format!(",\"lat\":{},\"lng\":{},\"dist\":{},\"eta\":{}", round5(la), round5(ln), dist_m as i64, eta_min as i64);
        }
        let mut save_log = String::new();
        if event == "arrive" {
            // ponytail: 두 대가 같은 순간에 도착하면 기록 한 줄이 빠질 수 있다(읽고 쓰는 사이 틈). 차가 여러 대로 늘면 Durable Object 로 바꾼다
            let mut log = match json::parse(log_raw) {
                Some(Value::Arr(rows)) => rows,
                _ => Vec::new(),
            };
            let again = |x: &Value| x.get("user").and_then(Value::as_str) == Some(user.as_str()) && x.get("t").and_then(Value::as_num).is_some_and(|t| now - t < DEDUPE_MS);
            if log.iter().any(again) {
                return vec!["200".into(), "{\"ok\":true,\"duplicate\":true,\"sent\":0}".into(), String::new()];
            }
            log.push(Value::obj([("t", Value::Num(now)), ("user", Value::Str(user.clone())), ("dist", Value::Num(dist_m)), ("eta", Value::Num(eta_min))]));
            let extra = log.len().saturating_sub(MAX_LOG);
            log.drain(..extra);
            save_log = Value::Arr(log).to_json();
        }
        let desk = load_desk(office_raw);
        if desk.devices.is_empty() {
            return vec!["200".into(), "{\"ok\":true,\"sent\":0,\"devices\":0}".into(), save_log];
        }
        let (title, text) = match event.as_str() {
            "arrive" => ("🚗 회사차 곧 도착", format!("{user} · 회사까지 {} · 약 {}분", km_text(dist_m), eta_min as i64)),
            "pos" => ("회사차 위치", user.clone()),
            _ => ("회사차 운행 종료", user.clone()),
        };
        // 도착 알림은 급하게, 10분 늦으면 소용없다. 위치는 조용히, 1분 지나면 버린다
        let (priority, ttl) = if event == "arrive" { ("HIGH", "600s") } else { ("NORMAL", "60s") };
        let extra = format!("{{\"kind\":\"{kind}\",\"who\":{},\"ts\":\"{}\"{place}}}", Value::Str(user.clone()).to_json(), now as i64);
        let mut out = vec!["200".into(), String::new(), save_log, title.into(), text, priority.into(), ttl.into(), extra];
        out.extend(desk.devices.into_iter().map(|d| d.0));
        out
    }

    /// 10 — 알림을 보낸 뒤: [car:office(9 번에 준 그대로), 기기별 결과(ok·gone·error)…] → [상태 번호, 답, car:office 에 쓸 글('' = 안 씀)]
    /// 앱을 지운 사무실 기기(gone)는 목록에서 뺀다.
    fn after_push(a: &[String]) -> Vec<String> {
        let Some((office_raw, results)) = a.split_first() else {
            return bad("bad_input");
        };
        let mut d = load_desk(office_raw);
        let mut save = String::new();
        if results.len() == d.devices.len() && results.iter().any(|r| r == "gone") {
            let mut i = 0;
            d.devices.retain(|_| {
                i += 1;
                results[i - 1] != "gone"
            });
            save = desk_json(&d);
        }
        let sent = results.iter().filter(|r| *r == "ok").count();
        vec!["200".into(), format!("{{\"ok\":true,\"sent\":{sent},\"devices\":{}}}", results.len()), save]
    }

    // 운행이 끝난(또는 시작하지 못한) 까닭을 사람에게 보일 글
    fn end_text(why: &str) -> &'static str {
        match why {
            "manual" => "운행을 끝냈습니다",
            "arrived" => "회사에 도착해 운행이 끝났습니다",
            "timeout" => "12시간이 지나 운행이 끝났습니다",
            "denied" => "접속 코드가 바뀌어 운행이 멈췄습니다. 앱을 다시 열어 주세요",
            "no_location" => "위치를 읽을 수 없어 시작하지 못했습니다. 휴대폰 위치(GPS)를 켜 주세요",
            "error" => "운행을 시작하지 못했습니다. 앱을 다시 열고 눌러 주세요",
            "killed" => "휴대폰이 앱을 꺼서 운행이 멈췄습니다. [배터리 절약에서 이 앱 빼기]를 눌러 주세요",
            _ => "",
        }
    }

    /// 11 — 운전자 카드: [운행 중 '1', 회사까지 m(모르면 -1), 마지막으로 고친 시각, 끝난 까닭, now] → [상태 글, 색, 끝난 까닭 글]
    fn card_text(a: &[String]) -> Option<Vec<String>> {
        let [running, dist, at, why, now] = a else {
            return None;
        };
        let (dist, at, now) = (num(dist), num(at), num(now));
        let ended = if running != "1" && now - at < END_SHOW_MS { end_text(why) } else { "" };
        let (text, tone) = if running != "1" {
            (if ended.is_empty() { "운행 전" } else { "운행 끝" }.to_string(), "")
        } else if dist < 0.0 {
            ("운행 중 · 위치 찾는 중".to_string(), "warn")
        } else if now - at > STALE_MS {
            ("운행 중 · 위치를 못 받는 중".to_string(), "warn")
        } else {
            (format!("운행 중 · 회사까지 {}", km_text(dist)), "ok")
        };
        Some(vec![text, tone.into(), ended.into()])
    }

    /// 12 — 사무실 화면의 큰 글: [마지막으로 받은 알림 종류('' = 없음), 누구, 회사까지 m, 분, 받은 시각, now, 받은 시각 글] → [글, 색]
    fn now_text(a: &[String]) -> Option<Vec<String>> {
        let [kind, who, dist, eta, ts, now, clock] = a else {
            return None;
        };
        let (dist, ts, now) = (num(dist), num(ts), num(now));
        let (text, tone) = if kind.is_empty() {
            ("운행 중인 차가 없습니다".to_string(), "")
        } else if kind == "carend" {
            (format!("{who} · 운행 종료 ({clock})"), "")
        } else if now - ts > STALE_MS {
            (format!("{who} · {}분 전 위치 · 새 신호 없음", js_round((now - ts) / 60000.0) as i64), "warn")
        } else if !(dist > HOME_M) {
            (format!("{who} · 도착"), "ok")
        } else {
            (format!("{who} · 회사까지 {} · 약 {eta}분", km_text(dist)), if kind == "car" { "alert" } else { "ok" })
        };
        Some(vec![text, tone.into()])
    }

    /// ai.rs text_call 이 8~14 를 넘겨 준다. None = 인자 수가 틀림
    pub fn text_op(op: u32, a: &[String]) -> Option<Vec<String>> {
        match op {
            8 => Some(office_op(a)),
            9 => Some(event(a)),
            10 => Some(after_push(a)),
            11 => card_text(a),
            12 => now_text(a),
            13 => Some(vec![km_text(num(a.first()?))]),            // 거리 글: [m]
            14 => Some(vec![end_text(a.first()?).to_string()]),   // 끝난 까닭 글: [why]
            _ => None,
        }
    }
}
#[cfg(feature = "ai")]
pub use desk::text_op;

#[cfg(test)]
mod tests {
    use super::*;

    const OFFICE: Office = Office { lat: 37.5, lng: 127.0, radius: 1500.0 };
    const M_PER_DEG_LAT: f64 = 111_194.9;
    const MIN: i64 = 60 * 1000;

    // 회사에서 정북으로 d 미터 떨어진 곳
    fn at(d: f64, t: i64) -> Fix {
        Fix { lat: OFFICE.lat + d / M_PER_DEG_LAT, lng: OFFICE.lng, acc: 10.0, speed: 10.0, t }
    }

    // (거리, 시각) 을 차례로 넣고 단계별 결과를 돌려준다
    fn run(path: &[(f64, i64)]) -> Vec<Step> {
        let mut s = State { started: 0, ..State::default() };
        path.iter()
            .map(|&(d, t)| {
                let r = step(OFFICE, s, at(d, t));
                s = r.state;
                r
            })
            .collect()
    }

    fn arrivals(steps: &[Step]) -> usize {
        steps.iter().filter(|r| r.arrive).count()
    }

    #[test]
    fn distance_matches_known_length() {
        let d = distance_m(37.5, 127.0, 37.51, 127.0);
        assert!((d - 1111.9).abs() < 1.0, "{d}");
        assert!(distance_m(37.5, 127.0, 37.5, 127.0) < 0.001);
    }

    #[test]
    fn coming_in_from_outside_alerts_once() {
        let r = run(&[(8000.0, 0), (4000.0, MIN), (1600.0, 2 * MIN), (1400.0, 3 * MIN), (900.0, 4 * MIN), (300.0, 5 * MIN)]);
        assert_eq!(arrivals(&r), 1);
        assert!(r[3].arrive, "반경을 넘는 순간에 울린다");
        assert_eq!(r[3].dist.round(), 1400.0);
    }

    #[test]
    fn leaving_the_office_does_not_alert_but_coming_back_does() {
        let r = run(&[(20.0, 0), (800.0, MIN), (1400.0, 2 * MIN), (3000.0, 3 * MIN), (1400.0, 40 * MIN)]);
        assert!(!r[0].arrive && !r[1].arrive && !r[2].arrive && !r[3].arrive);
        assert!(r[4].arrive);
    }

    #[test]
    fn start_just_outside_radius_still_alerts() {
        let r = run(&[(1600.0, 0), (1200.0, MIN)]);
        assert!(r[1].arrive);
    }

    #[test]
    fn boundary_jitter_alerts_once() {
        let path: Vec<(f64, i64)> = (0..40).map(|i| (if i % 2 == 0 { 1510.0 } else { 1490.0 }, i * 5000)).collect();
        assert_eq!(arrivals(&run(&path)), 1);
    }

    #[test]
    fn re_entry_within_thirty_minutes_is_silent_then_alerts_again() {
        let r = run(&[(3000.0, 0), (1000.0, MIN), (3000.0, 10 * MIN), (1000.0, 20 * MIN), (3000.0, 25 * MIN), (1000.0, 32 * MIN)]);
        assert!(r[1].arrive);
        assert!(!r[3].arrive, "19분 뒤 재진입은 조용히");
        assert!(r[5].arrive, "31분 뒤 재진입은 다시 알림");
    }

    #[test]
    fn position_is_sent_only_near_the_office_and_every_twenty_seconds() {
        let r = run(&[(9000.0, 0), (6000.0, 5000), (4900.0, 10_000), (4800.0, 15_000), (4700.0, 25_000), (4500.0, 31_000)]);
        let sent: Vec<bool> = r.iter().map(|x| x.pos).collect();
        assert_eq!(sent, [false, false, true, false, false, true]);
    }

    #[test]
    fn arrive_carries_the_position_itself() {
        let r = run(&[(1600.0, 0), (1400.0, 30_000)]);
        assert!(r[1].arrive && !r[1].pos);
        assert_eq!(r[1].state.pos, 30_000);
    }

    #[test]
    fn poor_accuracy_fix_is_ignored() {
        let s = State { started: 0, ..State::default() };
        let bad = Fix { acc: 800.0, ..at(1000.0, MIN) };
        let r = step(OFFICE, step(OFFICE, s, at(3000.0, 0)).state, bad);
        assert!(!r.arrive && !r.pos && r.dist < 0.0);
        assert!(r.state.armed, "버린 위치는 상태를 바꾸지 않는다");
        let nan = Fix { lat: f64::NAN, ..at(1000.0, MIN) };
        assert!(!step(OFFICE, r.state, nan).arrive);
    }

    #[test]
    fn default_300m_radius_alerts_at_300m_and_drops_fixes_worse_than_100m() {
        let office = Office { radius: 0.0, ..OFFICE };
        let mut s = State { started: 0, ..State::default() };
        s = step(office, s, at(2000.0, 0)).state;
        let near = step(office, s, at(500.0, MIN));
        assert!(!near.arrive, "500m 는 아직");
        let vague = step(office, near.state, Fix { acc: 150.0, ..at(250.0, 2 * MIN) });
        assert!(!vague.arrive && vague.dist < 0.0, "정확도 150m 위치는 버린다");
        let inside = step(office, vague.state, Fix { acc: 90.0, ..at(290.0, 2 * MIN) });
        assert!(inside.arrive, "300m 안으로 들어오면 울린다");
    }

    #[test]
    fn staying_at_the_office_ends_the_trip_only_after_having_left() {
        // 주차장에서 [운행 시작]만 누르고 5분 서 있어도 끝나지 않는다
        let waiting = run(&[(20.0, 0), (20.0, 2 * MIN), (20.0, 5 * MIN)]);
        assert!(waiting.iter().all(|r| r.end.is_empty()));
        // 나갔다 돌아와 3분 머물면 끝난다
        let back = run(&[(20.0, 0), (3000.0, 10 * MIN), (1000.0, 20 * MIN), (50.0, 23 * MIN), (40.0, 25 * MIN), (40.0, 26 * MIN + 1)]);
        assert_eq!(back[4].end, "");
        assert_eq!(back[5].end, "arrived");
    }

    #[test]
    fn parked_nearby_ends_twenty_minutes_after_the_alert() {
        let r = run(&[(3000.0, 0), (1000.0, MIN), (400.0, 5 * MIN), (400.0, 20 * MIN), (400.0, 21 * MIN + 1)]);
        assert_eq!(r[3].end, "");
        assert_eq!(r[4].end, "arrived");
    }

    #[test]
    fn passing_by_does_not_end_the_trip() {
        let r = run(&[(3000.0, 0), (1000.0, MIN), (6000.0, 30 * MIN)]);
        assert_eq!(r[2].end, "");
    }

    #[test]
    fn coming_back_quietly_restarts_the_twenty_minute_count() {
        // 알림 뒤 다시 나갔다가 25분에 돌아옴(30분 안이라 조용히). 그 순간 끝나지 않고, 들어온 뒤 20분을 다시 센다
        let r = run(&[(3000.0, 0), (1000.0, MIN), (3000.0, 10 * MIN), (1000.0, 25 * MIN), (1000.0, 44 * MIN), (1000.0, 45 * MIN)]);
        assert!(!r[3].arrive);
        assert_eq!(r[3].end, "");
        assert_eq!(r[4].end, "");
        assert_eq!(r[5].end, "arrived");
    }

    #[test]
    fn trip_times_out_after_twelve_hours() {
        let r = run(&[(8000.0, 0), (8000.0, MAX_TRIP_MS - 1), (8000.0, MAX_TRIP_MS)]);
        assert_eq!(r[1].end, "");
        assert_eq!(r[2].end, "timeout");
    }

    #[test]
    fn radius_is_clamped_and_defaults() {
        assert_eq!(radius_of(Office { radius: 0.0, ..OFFICE }), DEFAULT_RADIUS_M);
        assert_eq!(radius_of(Office { radius: f64::NAN, ..OFFICE }), DEFAULT_RADIUS_M);
        assert_eq!(radius_of(Office { radius: 50.0, ..OFFICE }), MIN_RADIUS_M);
        assert_eq!(radius_of(Office { radius: 90_000.0, ..OFFICE }), MAX_RADIUS_M);
    }

    #[test]
    fn eta_is_rough_minutes() {
        assert_eq!(eta_min(100.0, 10.0), 0);
        assert_eq!(eta_min(1400.0, 10.0), 4);          // 1400m × 1.3 ÷ 10m/s = 182초
        assert_eq!(eta_min(1400.0, 0.0), 4);           // 멈춰 있으면 시속 30km 로
        assert_eq!(eta_min(1400.0, f64::NAN), 4);
        assert_eq!(eta_min(900_000.0, 10.0), ETA_MAX_MIN);
    }

    #[test]
    fn json_window_round_trips_state_and_rejects_garbage() {
        let first = car_step_json(r#"{"office":{"lat":37.5,"lng":127.0,"radius":1500},"state":{"started":0},"fix":{"lat":37.53,"lng":127.0,"acc":8,"speed":12,"t":1000}}"#);
        let v: serde_json::Value = serde_json::from_str(&first).unwrap();
        assert_eq!(v["ok"], true);
        assert_eq!(v["state"]["armed"], true);
        assert_eq!(v["pos"], true);          // 3.3km — 5km 안
        let next = format!(r#"{{"office":{{"lat":37.5,"lng":127.0,"radius":1500}},"state":{},"fix":{{"lat":37.51,"lng":127.0,"acc":8,"t":61000}}}}"#, v["state"]);
        let w: serde_json::Value = serde_json::from_str(&car_step_json(&next)).unwrap();
        assert_eq!(w["arrive"], true);
        assert_eq!(w["dist"], 1112);
        assert_eq!(serde_json::from_str::<serde_json::Value>(&car_step_json("{")).unwrap()["ok"], false);
        assert_eq!(serde_json::from_str::<serde_json::Value>(&car_step_json(r#"{"office":{},"fix":{}}"#)).unwrap()["ok"], false);
    }

    fn j(s: &str) -> serde_json::Value {
        serde_json::from_str(s).unwrap()
    }

    #[test]
    fn start_needs_code_and_https() {
        let ok = j(&car_start_json(r#"{"code":"c","url":"https://x","user":"이","lat":37.5,"lng":127.0,"radius":1500,"now":7}"#));
        assert_eq!(ok["ok"], true);
        assert_eq!(ok["state"]["started"], 7);
        assert_eq!(ok["office"]["radius"], 1500.0);
        assert_eq!(ok["maxTripMs"], MAX_TRIP_MS);
        assert_eq!(ok["gpsEveryMs"], GPS_EVERY_MS);
        for bad in [r#"{"code":"","url":"https://x","lat":1,"lng":1,"now":1}"#, r#"{"code":"c","url":"http://x","lat":1,"lng":1,"now":1}"#, r#"{"code":"c","url":"https://x","now":1}"#, "{"] {
            assert_eq!(j(&car_start_json(bad))["ok"], false, "{bad}");
        }
    }

    #[test]
    fn step_says_what_to_send_and_what_to_write_on_the_note() {
        let input = |state: &str, lat: f64, t: i64| format!(r#"{{"code":"c","user":"이지형","office":{{"lat":37.5,"lng":127.0,"radius":1500}},"state":{state},"fix":{{"lat":{lat},"lng":127.0,"acc":8,"speed":10,"t":{t}}}}}"#);
        // 8.9km: 5km 밖 → 보낼 것 없음, 상시 알림 글만
        let far = j(&car_step_json(&input(r#"{"started":0}"#, 37.58, 1000)));
        assert_eq!(far["send"], serde_json::Value::Null);
        assert_eq!(far["note"], "회사까지 8.9km");
        // 3초 뒤: 글을 고칠 때가 아니다(15초마다)
        let soon = j(&car_step_json(&input(&far["state"].to_string(), 37.58, 4000)));
        assert_eq!(soon["note"], "");
        assert_ne!(j(&car_step_json(&input(&soon["state"].to_string(), 37.58, 16_000)))["note"], "");
        // 반경 안으로: 도착 알림은 3번까지, 위치·거리·분을 싣는다
        let inside = j(&car_step_json(&input(&soon["state"].to_string(), 37.51, 61_000)));
        assert_eq!(inside["send"]["tries"], 3);
        assert_eq!(j(inside["send"]["body"].as_str().unwrap()), serde_json::json!({ "code": "c", "event": "arrive", "user": "이지형", "t": 61_000, "lat": 37.51, "lng": 127.0, "dist": 1112, "eta": 3 }));
        // 20초 뒤 위치: 한 번만 보낸다
        let pos = j(&car_step_json(&input(&inside["state"].to_string(), 37.505, 81_000)));
        assert_eq!(pos["send"]["tries"], 1);
        assert_eq!(j(pos["send"]["body"].as_str().unwrap())["event"], "pos");
    }

    #[test]
    fn finish_tells_the_server_unless_the_code_was_refused() {
        let end = j(&car_finish_json(r#"{"code":"c","user":"이","why":"arrived","now":9}"#));
        assert_eq!(j(end["send"]["body"].as_str().unwrap()), serde_json::json!({ "code": "c", "event": "end", "user": "이", "t": 9 }));
        assert_eq!(end["send"]["tries"], 1);
        assert_eq!(j(&car_finish_json(r#"{"code":"c","user":"이","why":"denied","now":9}"#))["send"], serde_json::Value::Null);
    }

    #[test]
    fn after_post_retries_only_when_the_server_was_unreachable() {
        assert_eq!(car_after_post(200, 1, 3), 0);
        assert_eq!(car_after_post(400, 1, 3), 0);      // 우리 잘못 — 다시 보내도 같다
        assert_eq!(car_after_post(403, 1, 3), -1);
        assert_eq!(car_after_post(429, 2, 3), -1);
        assert_eq!(car_after_post(0, 1, 3), 4_000);    // 못 닿음 → 4초, 8초 쉬고 다시
        assert_eq!(car_after_post(503, 2, 3), 8_000);
        assert_eq!(car_after_post(0, 3, 3), 0);        // 세 번째도 실패면 그만
        assert_eq!(car_after_post(0, 1, 1), 0);        // 위치·운행 끝은 한 번만
    }

    #[test]
    fn km_text_rounds_half_up() {
        for (m, want) in [(0.0, "0m"), (999.4, "999m"), (999.5, "1.0km"), (1049.0, "1.0km"), (1049.5, "1.0km"), (1050.0, "1.1km"), (1150.0, "1.2km"), (1412.0, "1.4km"), (12_345.0, "12.3km")] {
            assert_eq!(km_text(m), want, "{m}");
        }
        assert_eq!(km_text(f64::NAN), "?");
    }

    #[cfg(feature = "ai")]
    mod desk_tests {
        use super::super::text_op;

        const TABLET: &str = "office-tablet:aaaaaaaaaaaaaaaaaaaaaaaa";
        const PHONE: &str = "office-phone:bbbbbbbbbbbbbbbbbbbbbbbbb";

        fn call(op: u32, args: &[&str]) -> Vec<String> {
            text_op(op, &args.iter().map(|s| s.to_string()).collect::<Vec<_>>()).unwrap()
        }
        fn office() -> String {
            format!(r#"{{"lat":37.5,"lng":127,"radius":1500,"devices":[{{"token":"{TABLET}","user":"사무실","at":1}},{{"token":"{PHONE}","user":"","at":2}}]}}"#)
        }

        #[test]
        fn office_join_place_get() {
            assert_eq!(call(8, &["boom", "", "", "", "", "", "", "", "5"])[1], r#"{"ok":false,"error":"bad_op"}"#);
            assert_eq!(call(8, &["join", "short", "", "", "", "", "", "", "5"])[1], r#"{"ok":false,"error":"bad_token"}"#);
            let joined = call(8, &["join", TABLET, " 사무실\u{7} ", "NaN", "NaN", "", "", "", "5"]);
            assert_eq!(joined[0], "200");
            assert_eq!(joined[2], format!(r#"{{"lat":null,"lng":null,"radius":300,"devices":[{{"token":"{TABLET}","user":"사무실","at":5}}]}}"#));
            assert_eq!(joined[1], r#"{"ok":true,"office":{"lat":null,"lng":null,"radius":300,"devices":1},"joined":true,"log":[],"now":5}"#);
            // 같은 기기가 또 들어오면 한 대 그대로. 답에 기기 주소는 없다
            let twice = call(8, &["join", TABLET, "사무실", "NaN", "NaN", "", &joined[2], "", "6"]);
            assert!(twice[1].contains(r#""devices":1"#) && !twice[1].contains(TABLET), "{}", twice[1]);
            // 회사 위치: 소수 다섯 자리. 반경은 줄 때만 바꾼다
            let placed = call(8, &["place", "", "", "37.500004999", "127.000004", "2000", &twice[2], "", "7"]);
            assert!(placed[2].starts_with(r#"{"lat":37.5,"lng":127,"radius":2000,"#), "{}", placed[2]);
            let kept = call(8, &["place", "", "", "37.512346", "127.012346", "", &placed[2], "", "8"]);
            assert!(kept[2].starts_with(r#"{"lat":37.51235,"lng":127.01235,"radius":2000,"#), "{}", kept[2]);
            assert!(kept[1].contains(r#""joined":false"#), "{}", kept[1]);
            for (lat, lng, radius, error) in [("95", "127", "", "bad_place"), ("0", "0", "", "bad_place"), ("NaN", "127", "", "bad_place"), ("37.5", "127", "100", "bad_radius"), ("37.5", "127", "9000", "bad_radius"), ("37.5", "127", "NaN", "bad_radius")] {
                assert_eq!(call(8, &["place", "", "", lat, lng, radius, "", "", "9"])[1], format!(r#"{{"ok":false,"error":"{error}"}}"#));
            }
            // 열한 번째 기기는 받지 않는다
            let mut ten = String::new();
            for i in 0..10 {
                ten = call(8, &["join", &format!("{TABLET}{i}"), "", "NaN", "NaN", "", &ten, "", "1"])[2].clone();
            }
            assert_eq!(call(8, &["join", PHONE, "", "NaN", "NaN", "", &ten, "", "1"])[1], r#"{"ok":false,"error":"too_many"}"#);
            assert!(call(8, &["leave", &format!("{TABLET}3"), "", "NaN", "NaN", "", &ten, "", "1"])[1].contains(r#""devices":9"#));
        }

        #[test]
        fn arrive_logs_once_and_tells_office_devices() {
            let r = call(9, &["arrive", "이지형", "37.512346", "127.012346", "1412.4", "3.6", &office(), "", "1700000000000"]);
            assert_eq!(r[..2], ["200", ""]);
            assert_eq!(r[2], r#"[{"t":1700000000000,"user":"이지형","dist":1412,"eta":4}]"#);
            assert_eq!(r[3..7], ["🚗 회사차 곧 도착", "이지형 · 회사까지 1.4km · 약 4분", "HIGH", "600s"]);
            assert_eq!(r[7], r#"{"kind":"car","who":"이지형","ts":"1700000000000","lat":37.51235,"lng":127.01235,"dist":1412,"eta":4}"#);
            assert_eq!(r[8..], [TABLET, PHONE]);
            // 9분 뒤 같은 사람의 도착: 다시 울리지 않고 기록도 그대로
            assert_eq!(call(9, &["arrive", "이지형", "37.51", "127.01", "1412", "4", &office(), &r[2], "1700000540000"]), ["200", r#"{"ok":true,"duplicate":true,"sent":0}"#, ""]);
            // 다른 사람, 또는 10분 뒤는 새 도착
            assert_eq!(call(9, &["arrive", "박", "37.51", "127.01", "900", "2", &office(), &r[2], "1700000540000"])[1], "");
            assert_eq!(call(9, &["arrive", "이지형", "37.51", "127.01", "900", "2", &office(), &r[2], "1700000600000"])[1], "");
            // 사무실 기기가 없으면 기록만 남긴다. 이름이 비면 '회사차'
            let nobody = call(9, &["arrive", " ", "37.51", "127.01", "900", "2", "", &r[2], "1700000700000"]);
            assert_eq!(nobody[1], r#"{"ok":true,"sent":0,"devices":0}"#);
            assert!(nobody[2].ends_with(r#",{"t":1700000700000,"user":"회사차","dist":900,"eta":2}]"#), "{}", nobody[2]);
            // 기록은 50건까지
            let mut log = String::new();
            for i in 0..60_i64 {
                log = call(9, &["arrive", &format!("u{i}"), "37.51", "127.01", "900", "2", "", &log, &(1_700_000_000_000 + i).to_string()])[2].clone();
            }
            assert_eq!(log.matches(r#""user""#).count(), 50);
            assert!(log.starts_with(r#"[{"t":1700000000010,"user":"u10""#), "{}", &log[..60]);
        }

        #[test]
        fn position_and_end_are_quiet_and_never_logged() {
            let pos = call(9, &["pos", "이지형", "37.51", "127.01", "640", "2", &office(), "", "5"]);
            assert_eq!(pos[2..7], ["", "회사차 위치", "이지형", "NORMAL", "60s"]);
            let end = call(9, &["end", "이지형", "NaN", "NaN", "NaN", "NaN", &office(), "", "5"]);
            assert_eq!(end[2..8], ["", "회사차 운행 종료", "이지형", "NORMAL", "60s", r#"{"kind":"carend","who":"이지형","ts":"5"}"#]);
            assert_eq!(call(9, &["boom", "", "", "", "", "", "", "", "5"])[1], r#"{"ok":false,"error":"bad_event"}"#);
            for (lat, lng, dist) in [("NaN", "127", "10"), ("37.5", "127", "-1"), ("37.5", "127", "NaN"), ("95", "127", "10"), ("37.5", "127", "1000001")] {
                assert_eq!(call(9, &["pos", "", lat, lng, dist, "1", &office(), "", "5"])[1], r#"{"ok":false,"error":"bad_place"}"#, "{lat} {lng} {dist}");
            }
        }

        #[test]
        fn gone_devices_are_dropped_after_the_push() {
            assert_eq!(call(10, &[&office(), "ok", "error"]), ["200", r#"{"ok":true,"sent":1,"devices":2}"#, ""]);
            let r = call(10, &[&office(), "gone", "ok"]);
            assert_eq!(r[1], r#"{"ok":true,"sent":1,"devices":2}"#);
            assert_eq!(r[2], format!(r#"{{"lat":37.5,"lng":127,"radius":1500,"devices":[{{"token":"{PHONE}","user":"","at":2}}]}}"#));
        }

        #[test]
        fn screen_texts() {
            let now = 1_700_000_000_000_i64;
            let card = |running: &str, dist: &str, ago: i64, why: &str| call(11, &[running, dist, &(now - ago).to_string(), why, &now.to_string()]);
            assert_eq!(card("0", "-1", now, ""), ["운행 전", "", ""]);
            assert_eq!(card("1", "-1", 0, ""), ["운행 중 · 위치 찾는 중", "warn", ""]);
            assert_eq!(card("1", "3210", 1000, ""), ["운행 중 · 회사까지 3.2km", "ok", ""]);
            assert_eq!(card("1", "3210", 5 * 60_000, ""), ["운행 중 · 위치를 못 받는 중", "warn", ""]);
            assert_eq!(card("0", "-1", 1000, "manual"), ["운행 끝", "", "운행을 끝냈습니다"]);
            assert_eq!(card("0", "-1", 11 * 60_000, "manual"), ["운행 전", "", ""]);
            assert_eq!(card("0", "-1", 1000, "mystery"), ["운행 전", "", ""]);
            let big = |kind: &str, dist: &str, ago: i64| call(12, &[kind, "이지형", dist, "4", &(now - ago).to_string(), &now.to_string(), "11/30 10:05"]);
            assert_eq!(call(12, &["", "", "NaN", "0", "0", "1", ""]), ["운행 중인 차가 없습니다", ""]);
            assert_eq!(big("carpos", "1412", 0), ["이지형 · 회사까지 1.4km · 약 4분", "ok"]);
            assert_eq!(big("car", "1412", 0), ["이지형 · 회사까지 1.4km · 약 4분", "alert"]);
            assert_eq!(big("carpos", "40", 0), ["이지형 · 도착", "ok"]);
            assert_eq!(big("carpos", "1412", 5 * 60_000), ["이지형 · 5분 전 위치 · 새 신호 없음", "warn"]);
            assert_eq!(big("carend", "NaN", 0), ["이지형 · 운행 종료 (11/30 10:05)", ""]);
            assert_eq!(call(13, &["1412"]), ["1.4km"]);
            assert!(call(14, &["killed"])[0].contains("배터리 절약"));
        }
    }
}
