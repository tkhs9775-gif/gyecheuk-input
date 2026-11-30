//! 회사차 도착 알림 판단 (2026-11-30, Pro 앱 전용).
//! Pro 앱의 운행 서비스(CarService)가 위치를 받을 때마다 `car_step_json` 을 부르고, 돌아온 대로만 움직인다.
//!
//! 규칙
//! 1. 도착 알림(arrive): 회사 반경 밖에 있다가 안으로 들어올 때 한 번. 회사에서 출발할 때(반경 안에서 시작)는 울리지 않는다.
//!    한 번 울린 뒤에는 반경의 1.2배 밖으로 나갔다 와야 다시 울릴 수 있고(경계에서 흔들릴 때 되풀이 방지),
//!    그래도 마지막 알림 뒤 30분 안에는 다시 울리지 않는다.
//! 2. 위치 보내기(pos): 회사 5km 안에서만, 20초에 한 번. 그 밖에서는 위치를 어디에도 보내지 않는다.
//! 3. 자동 종료(end): 회사 150m 안에 3분 머묾(나갔다 온 뒤에만) / 밖에서 반경 안으로 들어온 뒤 20분 내내 반경 안 / 시작 뒤 12시간.
//!    운전자가 [운행 종료]를 잊어도 퇴근 뒤까지 위치를 읽지 않게 하려는 것.
//! 4. 정확도가 300m 보다 나쁜 위치는 버린다(기지국 위치로 경계를 넘은 것처럼 보이는 일 방지). 150m 머묾 판정은 100m 이내 위치만 쓴다.
//!
//! 시각은 모두 폰 시계의 밀리초다. 위치·시각 값은 이 함수 밖으로 저장하지 않는다(상태는 서비스가 메모리에 들고 있다).

use serde::Deserialize;
use serde_json::json;

pub const DEFAULT_RADIUS_M: f64 = 1500.0;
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
const MAX_ACC_M: f64 = 300.0;
const HOME_ACC_M: f64 = 100.0;
pub const GPS_EVERY_MS: i64 = 5 * 1000;

const EARTH_M: f64 = 6_371_000.0;
const ROAD_FACTOR: f64 = 1.3;      // 직선 거리 → 길 거리 어림
const SPEED_UNKNOWN: f64 = 8.3;    // 속도를 모르거나 멈춰 있을 때 시속 30km 로 본다
const SPEED_MIN: f64 = 4.0;
const SPEED_MAX: f64 = 25.0;
const ETA_MAX_MIN: u32 = 99;

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
pub struct Office {
    pub lat: f64,
    pub lng: f64,
    #[serde(default)]
    pub radius: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Default, Deserialize)]
#[serde(default)]
pub struct State {
    pub started: i64,     // 운행 시작 시각
    pub seen: bool,       // 쓸 만한 위치를 한 번이라도 받았다
    pub armed: bool,      // 반경 밖에 있어서, 들어오면 알릴 수 있다
    pub away: bool,       // 회사에서 300m 넘게 떨어진 적이 있다
    pub alert: i64,       // 마지막 도착 알림 시각(0 = 없음)
    pub inside: i64,      // 밖에서 반경 안으로 들어온 시각(0 = 아님, 반경 1.2배 밖으로 나가면 지운다)
    pub home: i64,        // 회사 150m 안에 들어와 머물기 시작한 시각(0 = 아님)
    pub pos: i64,         // 마지막으로 위치를 보낸 시각(0 = 없음)
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
pub struct Fix {
    pub lat: f64,
    pub lng: f64,
    #[serde(default)]
    pub acc: f64,
    #[serde(default)]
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
    let skip = |s: State, end: &'static str| Step { state: s, dist: -1.0, eta: 0, arrive: false, pos: false, end };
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

    Step { state: s, dist, eta: eta_min(dist, fix.speed), arrive, pos, end }
}

#[derive(Deserialize)]
struct StepInput {
    office: Office,
    #[serde(default)]
    state: State,
    fix: Fix,
}

/// 서비스가 부르는 창구. 입력이 깨졌으면 {"ok":false} — 서비스는 아무것도 보내지 않는다.
pub fn car_step_json(input: &str) -> String {
    let Ok(i) = serde_json::from_str::<StepInput>(input) else {
        return json!({ "ok": false }).to_string();
    };
    let r = step(i.office, i.state, i.fix);
    let s = r.state;
    json!({
        "ok": true,
        "state": { "started": s.started, "seen": s.seen, "armed": s.armed, "away": s.away, "alert": s.alert, "inside": s.inside, "home": s.home, "pos": s.pos },
        "dist": if r.dist < 0.0 { -1 } else { r.dist.round() as i64 },
        "eta": r.eta,
        "arrive": r.arrive,
        "pos": r.pos,
        "end": r.end,
    })
    .to_string()
}

/// 서비스가 쓰는 숫자(위치 읽는 간격, 가장 긴 운행 시간). 숫자를 자바에 따로 적지 않으려는 것.
pub fn car_limits_json() -> String {
    json!({ "gpsEveryMs": GPS_EVERY_MS, "maxTripMs": MAX_TRIP_MS, "defaultRadius": DEFAULT_RADIUS_M }).to_string()
}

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
        let lim: serde_json::Value = serde_json::from_str(&car_limits_json()).unwrap();
        assert_eq!(lim["maxTripMs"], MAX_TRIP_MS);
    }
}
