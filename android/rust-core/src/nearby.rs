//! [주변] 탭(2026-12-03): 현장에서 반경 안에 있는 곳(주차장·맛집)을 가까운 순으로 고른다.
//! 폰은 wasm text_call op 8 로, PC(pc-app-rs)는 이 crate 를 직접 불러 같은 함수를 쓴다.

const EARTH_R_M: f64 = 6_371_008.8;

/// 두 위경도 사이 거리(m, 하버사인)
pub fn distance_m(lat1: f64, lng1: f64, lat2: f64, lng2: f64) -> f64 {
    let (p1, p2) = (lat1.to_radians(), lat2.to_radians());
    let dp = p2 - p1;
    let dl = (lng2 - lng1).to_radians();
    let h = (dp / 2.0).sin().powi(2) + p1.cos() * p2.cos() * (dl / 2.0).sin().powi(2);
    2.0 * EARTH_R_M * h.sqrt().min(1.0).asin()
}

fn valid(lat: f64, lng: f64) -> bool {
    lat.is_finite() && lng.is_finite() && (-90.0..=90.0).contains(&lat) && (-180.0..=180.0).contains(&lng) && !(lat == 0.0 && lng == 0.0)
}

/// 반경 안의 (원래 순번, 거리 m), 가까운 순. 좌표가 없거나 이상한 점(0,0 포함)은 뺀다
pub fn within(lat: f64, lng: f64, radius_m: f64, pts: &[Option<(f64, f64)>]) -> Vec<(usize, f64)> {
    if !valid(lat, lng) || !(radius_m > 0.0) {
        return Vec::new();
    }
    let mut out: Vec<(usize, f64)> = pts
        .iter()
        .enumerate()
        .filter_map(|(i, p)| {
            let (a, b) = (*p)?;
            if !valid(a, b) {
                return None;
            }
            let d = distance_m(lat, lng, a, b);
            (d <= radius_m).then_some((i, d))
        })
        .collect();
    out.sort_by(|x, y| x.1.total_cmp(&y.1).then(x.0.cmp(&y.0)));
    out
}

/// 카카오 주차장마다 같은 주차장으로 볼 공공자료 줄(max_m 안에서 가장 가까운 것, 한 줄은 한 번만 짝).
/// 카카오는 이름·위치는 많지만 요금이 없고, 공공자료는 요금이 있다 → 짝이 되면 요금을 붙인다.
pub fn pair(kakao: &[(f64, f64)], public: &[(f64, f64)], max_m: f64) -> Vec<Option<usize>> {
    let mut cand: Vec<(f64, usize, usize)> = Vec::new();
    for (k, &(a, b)) in kakao.iter().enumerate() {
        for (p, &(c, d)) in public.iter().enumerate() {
            let m = distance_m(a, b, c, d);
            if m <= max_m {
                cand.push((m, k, p));
            }
        }
    }
    cand.sort_by(|x, y| x.0.total_cmp(&y.0));
    let mut out = vec![None; kakao.len()];
    let mut used = vec![false; public.len()];
    for (_, k, p) in cand {
        if out[k].is_none() && !used[p] {
            out[k] = Some(p);
            used[p] = true;
        }
    }
    out
}

fn parse_pts(s: &str) -> Vec<(f64, f64)> {
    s.split('\n')
        .filter_map(|l| {
            let (a, b) = l.split_once(',')?;
            Some((a.trim().parse().ok()?, b.trim().parse().ok()?))
        })
        .collect()
}

/// text_call 입구: [카카오 "위도,경도\n…", 공공 "위도,경도\n…", 거리 m] → 카카오 순서대로 짝 공공 순번(없으면 "")
pub fn pair_text(kakao: &str, public: &str, max_m: &str) -> Option<Vec<String>> {
    let max_m: f64 = max_m.parse().ok()?;
    Some(pair(&parse_pts(kakao), &parse_pts(public), max_m).into_iter().map(|p| p.map(|i| i.to_string()).unwrap_or_default()).collect())
}

/// 현장 이름에서 주소로 쓸 앞부분: 괄호·'번지'를 빼고, 번지 숫자까지 또는 공사 말 앞까지.
/// "강남구 청담동 59번지 신축공사(청담동 59)" → "강남구 청담동 59". (2026-12-02 PC bldg.rs 에서 옮김 — 폰·PC 공용)
pub fn address_from_site(site: &str) -> String {
    let mut s = String::new();
    let mut depth = 0;
    for c in site.chars() {
        match c {
            '(' | '（' => depth += 1,
            ')' | '）' => depth = (depth - 1).max(0),
            _ if depth == 0 => s.push(c),
            _ => {}
        }
    }
    let s = s.replace("번지", " ");
    const WORK: [&str; 8] = ["신축", "공사", "현장", "증축", "철거", "리모델링", "개발", "건물"];
    let mut out: Vec<&str> = Vec::new();
    for tok in s.split_whitespace() {
        if WORK.iter().any(|w| tok.contains(w)) {
            break;
        }
        out.push(tok);
        let lot = tok.trim_start_matches('산');
        if lot.chars().next().is_some_and(|c| c.is_ascii_digit()) && lot.chars().all(|c| c.is_ascii_digit() || c == '-') {
            break;
        }
    }
    out.join(" ")
}

/// text_call 입구: [위도, 경도, 반경 m, "위도,경도\n위도,경도…"(못 읽는 줄 = 좌표 없음)] → ["순번:거리m", …]
pub fn text(lat: &str, lng: &str, radius: &str, pts: &str) -> Option<Vec<String>> {
    let (lat, lng, radius) = (lat.parse().ok()?, lng.parse().ok()?, radius.parse().ok()?);
    let pts: Vec<Option<(f64, f64)>> = pts
        .split('\n')
        .map(|l| {
            let (a, b) = l.split_once(',')?;
            Some((a.trim().parse().ok()?, b.trim().parse().ok()?))
        })
        .collect();
    Some(within(lat, lng, radius, &pts).into_iter().map(|(i, d)| format!("{i}:{}", d.round() as i64)).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    // 서울시청(37.5663, 126.9779) 기준
    const C: (f64, f64) = (37.5663, 126.9779);

    #[test]
    fn distance_known() {
        // 위도 0.001도 ≈ 111.2m
        let d = distance_m(C.0, C.1, C.0 + 0.001, C.1);
        assert!((d - 111.2).abs() < 0.5, "{d}");
        assert_eq!(distance_m(C.0, C.1, C.0, C.1), 0.0);
    }

    #[test]
    fn filters_and_sorts() {
        let pts = [
            Some((C.0 + 0.004, C.1)), // 약 445m
            Some((C.0 + 0.001, C.1)), // 약 111m
            None,                     // 좌표 없음
            Some((C.0 + 0.005, C.1)), // 약 556m → 500m 밖
            Some((0.0, 0.0)),         // 빈 좌표
            Some((f64::NAN, C.1)),
        ];
        let r = within(C.0, C.1, 500.0, &pts);
        assert_eq!(r.iter().map(|x| x.0).collect::<Vec<_>>(), vec![1, 0]);
    }

    #[test]
    fn bad_center_or_radius_is_empty() {
        let pts = [Some(C)];
        assert!(within(f64::NAN, C.1, 500.0, &pts).is_empty());
        assert!(within(C.0, C.1, 0.0, &pts).is_empty());
        assert!(within(C.0, C.1, -1.0, &pts).is_empty());
    }

    #[test]
    fn pair_nearest_once() {
        let k = [(C.0, C.1), (C.0 + 0.0001, C.1), (C.0 + 0.01, C.1)]; // 0m, 11m, 1.1km
        let p = [(C.0 + 0.00005, C.1)]; // 둘 다 6m 쯤 — 더 가까운 쪽 하나만 짝
        assert_eq!(pair(&k, &p, 30.0), vec![Some(0), None, None]);
        assert_eq!(pair_text("37.5663,126.9779\n37.6,126.9779", "37.5663,126.9779", "30").unwrap(), vec!["0", ""]);
        assert!(pair_text("", "", "x").is_none());
    }

    #[test]
    fn address_guess() {
        assert_eq!(address_from_site("강남구 청담동 59번지 신축공사(청담동 59)"), "강남구 청담동 59");
        assert_eq!(address_from_site("논현동 신축건물 현장"), "논현동");
        assert_eq!(address_from_site("서초구 방배동 산12-3 철거공사"), "서초구 방배동 산12-3");
        assert_eq!(address_from_site("역삼동 737"), "역삼동 737");
    }

    #[test]
    fn text_entry() {
        let pts = format!("{},{}\n\nx,y\n{},{}", C.0 + 0.001, C.1, C.0, C.1);
        let r = text(&C.0.to_string(), &C.1.to_string(), "500", &pts).unwrap();
        assert_eq!(r, vec!["3:0", "0:111"]);
        assert!(text("x", "1", "500", "").is_none());
        assert_eq!(text("37.5", "127", "500", "").unwrap(), Vec::<String>::new());
    }
}
