//! 홈 화면 현장 날씨(기상청 공식). 판단은 전부 여기, worker(weather.js)는 받아 오기만, 화면(web/weather.js)은 그리기만.
//! - 일자료: 공공데이터포털 '기상청 지상(ASOS) 일자료'. 어제까지만 나온다 → 어제·최근 7일 강수, 어제 기온.
//! - 지금 기온: '기상청 단기예보 초단기실황'(5km 격자). 키가 그 서비스에 신청돼 있지 않으면 빈 글이 오고, 그때는 어제 기온만 보인다.
//! 관측소 표는 지반지도 태블릿 exe 내장 표(docs/spec/weather.md)와 같은 9곳. 그 밖 지역은 가장 가까운 곳을 쓰고 거리를 보여 준다.
//! ponytail: 관측소 9곳(수도권). 지방 현장이 생기면 표에 줄을 더한다.

use crate::json::{self, Value};

const STATIONS: [(&str, &str, f64, f64); 9] = [
    ("108", "서울", 37.5714, 126.9658),
    ("112", "인천", 37.4777, 126.6249),
    ("119", "수원", 37.2575, 126.983),
    ("98", "동두천", 37.9019, 127.0607),
    ("99", "파주", 37.8859, 126.7665),
    ("201", "강화", 37.7074, 126.4463),
    ("202", "양평", 37.4886, 127.4945),
    ("203", "이천", 37.264, 127.4842),
    ("101", "춘천", 37.9026, 127.7357),
];
const DAYS: i64 = 7;
const KST_MS: i64 = 9 * 3600 * 1000;
const NCST_READY_MIN: i64 = 40; // 초단기실황은 매시 정시 자료가 40분쯤 뒤에 나온다

fn dist_km(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let r = |d: f64| d.to_radians();
    let a = (r(lat2 - lat1) / 2.0).sin().powi(2) + r(lat1).cos() * r(lat2).cos() * (r(lon2 - lon1) / 2.0).sin().powi(2);
    6371.0 * 2.0 * a.sqrt().asin()
}

/// 기상청 동네예보 격자(람베르트 정각원추). 기상청 공개 변환식 그대로
pub fn grid(lat: f64, lon: f64) -> (i64, i64) {
    use core::f64::consts::PI;
    let (re, slat1, slat2, olon, olat) = (6371.00877 / 5.0, 30f64.to_radians(), 60f64.to_radians(), 126f64.to_radians(), 38f64.to_radians());
    let t = |x: f64| (PI * 0.25 + x * 0.5).tan();
    let sn = (slat1.cos() / slat2.cos()).ln() / (t(slat2) / t(slat1)).ln();
    let sf = t(slat1).powf(sn) * slat1.cos() / sn;
    let ro = re * sf / t(olat).powf(sn);
    let ra = re * sf / t(lat.to_radians()).powf(sn);
    let mut theta = lon.to_radians() - olon;
    if theta > PI { theta -= 2.0 * PI }
    if theta < -PI { theta += 2.0 * PI }
    theta *= sn;
    ((ra * theta.sin() + 43.0 + 0.5).floor() as i64, (ro - ra * theta.cos() + 136.0 + 0.5).floor() as i64)
}

// 1970-01-01부터 날 수 → (년, 월, 일)
fn civil(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

fn ymd(days: i64) -> String {
    let (y, m, d) = civil(days);
    format!("{y:04}{m:02}{d:02}")
}

/// 요청 계획: [관측소 번호, 이름, 거리 km, 시작일, 끝일(어제), nx, ny, 실황 기준일, 기준시각]. 좌표가 이상하면 None
pub fn plan(lat: f64, lon: f64, now_ms: i64) -> Option<Vec<String>> {
    if !(33.0..=39.0).contains(&lat) || !(124.0..=132.0).contains(&lon) {
        return None; // 한국 밖(또는 0,0)이면 엉뚱한 관측소를 고르지 않는다
    }
    let (id, name, d) = STATIONS
        .iter()
        .map(|(id, name, a, o)| (*id, *name, dist_km(lat, lon, *a, *o)))
        .min_by(|a, b| a.2.total_cmp(&b.2))?;
    let kst_ms = now_ms + KST_MS;
    let today = kst_ms.div_euclid(86_400_000);
    let (nx, ny) = grid(lat, lon);
    let base_min = (kst_ms.div_euclid(60_000) - NCST_READY_MIN).div_euclid(60) * 60; // 40분 전 시각을 정시로 내림
    let (bday, bhour) = (base_min.div_euclid(1440), base_min.rem_euclid(1440) / 60);
    Some(vec![
        id.into(),
        name.into(),
        format!("{:.1}", d),
        ymd(today - DAYS),
        ymd(today - 1),
        nx.to_string(),
        ny.to_string(),
        ymd(bday),
        format!("{bhour:02}00"),
    ])
}

fn items(raw: &str) -> Result<Vec<Value>, String> {
    let v = json::parse(raw).ok_or("기상청 응답을 읽지 못했습니다")?;
    let resp = v.get("response").ok_or("기상청 응답을 읽지 못했습니다")?;
    let code = resp.get("header").and_then(|h| h.get("resultCode")).and_then(Value::as_str).unwrap_or("");
    if code != "00" {
        let msg = resp.get("header").and_then(|h| h.get("resultMsg")).and_then(Value::as_str).unwrap_or("");
        return Err(format!("기상청 오류 {code} {msg}").trim().to_string());
    }
    let list = resp.get("body").and_then(|b| b.get("items")).and_then(|i| i.get("item"));
    Ok(match list {
        Some(Value::Arr(a)) => a.iter().map(clone_obj).collect(),
        Some(one @ Value::Obj(_)) => vec![clone_obj(one)], // 한 건이면 배열이 아니게 오는 경우
        _ => Vec::new(),
    })
}

fn clone_obj(v: &Value) -> Value {
    match v {
        Value::Obj(kv) => Value::Obj(kv.iter().map(|(k, v)| (k.clone(), Value::Str(v.as_str().unwrap_or("").to_string()))).collect()),
        _ => Value::Null,
    }
}

// 빈 글(비 안 온 날 sumRn "")은 0, 숫자가 아니면 None
fn num(item: &Value, key: &str, empty_zero: bool) -> Option<f64> {
    let s = item.get(key)?.as_str()?.trim();
    if s.is_empty() {
        return empty_zero.then_some(0.0);
    }
    s.parse().ok()
}

fn mm(v: f64) -> String {
    let s = format!("{:.1}", v);
    s.strip_suffix(".0").map(str::to_string).unwrap_or(s)
}

fn sky(pty: &str) -> &'static str {
    match pty {
        "1" | "5" => "🌧 비 · ",
        "2" | "6" => "🌨 비/눈 · ",
        "3" | "7" => "❄ 눈 · ",
        _ => "",
    }
}

/// 화면 글: ["ok", 큰 글, 작은 글, 기록 한 줄, 일자료 저장해도 됨 '1', 실황 저장해도 됨 '1'] 또는 ["err", 안내]
pub fn view(asos: &str, ncst: &str, station: &str, dist: &str) -> Vec<String> {
    let days = match items(asos) {
        Ok(d) if !d.is_empty() => d,
        Ok(_) => return vec!["err".into(), format!("{station} 관측소 최근 자료가 없습니다")],
        Err(e) => return vec!["err".into(), e],
    };
    let last = days.last().unwrap_or(&Value::Null);
    let yday_rain = num(last, "sumRn", true).unwrap_or(0.0);
    let week: f64 = days.iter().filter_map(|d| num(d, "sumRn", true)).sum();
    let (avg, min, max) = (num(last, "avgTa", false), num(last, "minTa", false), num(last, "maxTa", false));

    let now = items(ncst).ok().filter(|n| !n.is_empty());
    let cat = |c: &str| {
        now.as_ref()?.iter().find(|i| i.get("category").and_then(Value::as_str) == Some(c))?.get("obsrValue")?.as_str().map(str::to_string)
    };
    let now_t = cat("T1H").and_then(|t| t.parse::<f64>().ok());
    let yday = match (avg, min, max) {
        (Some(a), Some(lo), Some(hi)) => format!("어제 {}°C ({}~{})", mm(a), mm(lo), mm(hi)),
        (Some(a), ..) => format!("어제 {}°C", mm(a)),
        _ => String::new(),
    };
    let main = match now_t {
        Some(t) => format!("{}지금 {}°C", sky(&cat("PTY").unwrap_or_default()), mm(t)),
        None if !yday.is_empty() => format!("🌡 {yday}"),
        None => "🌡 기상청 관측".into(),
    };
    let mut sub = format!("기상청 {station} 관측소({dist}km) · 어제 강수 {}mm · 최근 7일 {}mm", mm(yday_rain), mm(week));
    if now_t.is_some() && !yday.is_empty() {
        sub.push_str(&format!(" · {yday}"));
    }
    let record = format!("어제 강수 {}mm · 7일 {}mm{} · 기상청 {station}", mm(yday_rain), mm(week), avg.map(|a| format!(" · 어제 {}°C", mm(a))).unwrap_or_default());
    vec!["ok".into(), main, sub, record, "1".into(), if now.is_some() { "1" } else { "0" }.into()]
}

#[cfg(test)]
mod tests {
    use super::*;

    const ASOS: &str = r#"{"response":{"header":{"resultCode":"00","resultMsg":"NORMAL_SERVICE"},"body":{"items":{"item":[
        {"tm":"2026-11-25","avgTa":"2.4","minTa":"-4.4","maxTa":"7.7","sumRn":""},
        {"tm":"2026-11-30","avgTa":"3.0","minTa":"-1.0","maxTa":"8.0","sumRn":"12.5"},
        {"tm":"2026-12-01","avgTa":"4.9","minTa":"0.2","maxTa":"9.0","sumRn":"0.0"}]}}}}"#;
    const NCST: &str = r#"{"response":{"header":{"resultCode":"00","resultMsg":"NORMAL_SERVICE"},"body":{"items":{"item":[
        {"category":"PTY","obsrValue":"1"},{"category":"RN1","obsrValue":"0.5"},{"category":"T1H","obsrValue":"5.1"}]}}}}"#;
    const NOT_REG: &str = "<OpenAPI_ServiceResponse><cmmMsgHeader><returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg></cmmMsgHeader></OpenAPI_ServiceResponse>";

    #[test]
    fn grid_matches_kma_table() {
        assert_eq!(grid(37.5714, 126.9658), (60, 127)); // 서울 종로(기상청 격자표)
        assert_eq!(grid(37.4777, 126.6249), (54, 125)); // 인천
    }

    #[test]
    fn plan_picks_nearest_station_and_kst_dates() {
        let now = 1_796_173_740_000_i64; // 2026-12-02T01:09:00Z = 10:09 KST
        let p = plan(37.5125, 127.0350, now).unwrap(); // 논현동
        assert_eq!(&p[..2], ["108", "서울"]);
        assert_eq!(&p[3..5], ["20261125", "20261201"]);
        assert_eq!(&p[7..], ["20261202", "0900"]); // 10:09 → 40분 전 09:29 → 09시 자료
        let p = plan(37.26, 127.03, now).unwrap();
        assert_eq!(p[1], "수원");
        // 00:20 KST → 전날 23시 자료, 어제 = 12-01
        let p = plan(37.5, 127.0, now - (9 * 60 + 49) * 60_000).unwrap(); // 10:09 - 9:49 = 00:20 KST
        assert_eq!(&p[7..], ["20261201", "2300"]);
        assert_eq!(p[4], "20261201");
        assert!(plan(0.0, 0.0, now).is_none());
        assert!(plan(f64::NAN, 127.0, now).is_none());
    }

    #[test]
    fn view_with_nowcast() {
        let v = view(ASOS, NCST, "서울", "4.2");
        assert_eq!(v[0], "ok");
        assert_eq!(v[1], "🌧 비 · 지금 5.1°C");
        assert_eq!(v[2], "기상청 서울 관측소(4.2km) · 어제 강수 0mm · 최근 7일 12.5mm · 어제 4.9°C (0.2~9)");
        assert_eq!(v[3], "어제 강수 0mm · 7일 12.5mm · 어제 4.9°C · 기상청 서울");
        assert_eq!(&v[4..], ["1", "1"]);
        assert!(v[3].chars().count() <= 80);
    }

    #[test]
    fn view_without_nowcast_uses_yesterday() {
        let v = view(ASOS, NOT_REG, "서울", "4.2");
        assert_eq!(v[1], "🌡 어제 4.9°C (0.2~9)");
        assert_eq!(v[2], "기상청 서울 관측소(4.2km) · 어제 강수 0mm · 최근 7일 12.5mm");
        assert_eq!(&v[4..], ["1", "0"]);
        assert_eq!(view(ASOS, "", "서울", "1")[0], "ok");
    }

    #[test]
    fn view_errors() {
        assert_eq!(view(NOT_REG, "", "서울", "1")[0], "err");
        let e = view(r#"{"response":{"header":{"resultCode":"03","resultMsg":"NO_DATA"}}}"#, "", "서울", "1");
        assert_eq!(e, ["err", "기상청 오류 03 NO_DATA"]);
        let e = view(r#"{"response":{"header":{"resultCode":"00"},"body":{"items":""}}}"#, "", "강화", "1");
        assert_eq!(e[1], "강화 관측소 최근 자료가 없습니다");
    }
}
