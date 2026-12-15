//! 일정 [동선](2026-12-14): 사무실에서 출발해 그날 현장을 돌고 사무실로 돌아올 때 어떤 순서가 가장 짧은지 고른다.
//! 2026-12-15: 돌아오는 길(마지막 현장 → 사무실)도 거리에 넣는다. 돌아오는 시간은 오후 교통이 달라 여기서 안 내고, 폰 [🏢 사무실로] 버튼이 그때 따로 구한다.
//! 폰은 wasm text_call op 11 로, PC 도 같은 wasm 을 쓴다. 도로 거리·시간·통행료는 카카오 길찾기(worker /bldg kind=route)가 낸다.
//! ponytail: 순서는 직선거리로 정한다. 도로 사정(강·고속도로)으로 직선과 순서가 달라질 수 있다 → 필요하면 카카오 다중 목적지로 거리표를 받아 바꾼다.

use crate::nearby::distance_m;

/// 이만큼까지는 모든 순서를 다 따져 본다(8! = 40320). 넘으면 가까운 곳부터 고른 뒤 2-opt 로 다듬는다
const EXACT_MAX: usize = 8;

fn path_len(start: (f64, f64), pts: &[(f64, f64)], order: &[usize]) -> f64 {
    let mut at = start;
    let mut sum = 0.0;
    for &i in order {
        sum += distance_m(at.0, at.1, pts[i].0, pts[i].1);
        at = pts[i];
    }
    sum + distance_m(at.0, at.1, start.0, start.1)
}

/// 돌아오면 거꾸로 돌아도 거리가 같다 → 같으면 첫 현장이 가까운 쪽(가까운 곳부터)
fn first_leg(start: (f64, f64), pts: &[(f64, f64)], order: &[usize]) -> f64 {
    order.first().map_or(0.0, |&i| distance_m(start.0, start.1, pts[i].0, pts[i].1))
}

fn exact(start: (f64, f64), pts: &[(f64, f64)]) -> Vec<usize> {
    let mut cur: Vec<usize> = (0..pts.len()).collect();
    let mut best = cur.clone();
    let mut best_len = path_len(start, pts, &cur);
    // 사전식 다음 순열
    loop {
        let Some(i) = (1..cur.len()).rev().find(|&i| cur[i - 1] < cur[i]) else { break };
        let j = (i..cur.len()).rev().find(|&j| cur[j] > cur[i - 1]).unwrap_or(i);
        cur.swap(i - 1, j);
        cur[i..].reverse();
        let len = path_len(start, pts, &cur);
        let tie = (len - best_len).abs() <= 1e-6 && first_leg(start, pts, &cur) < first_leg(start, pts, &best) - 1e-6;
        if len < best_len - 1e-6 || tie {
            best_len = len.min(best_len);
            best = cur.clone();
        }
    }
    best
}

fn greedy_2opt(start: (f64, f64), pts: &[(f64, f64)]) -> Vec<usize> {
    let mut left: Vec<usize> = (0..pts.len()).collect();
    let mut order = Vec::with_capacity(pts.len());
    let mut at = start;
    while !left.is_empty() {
        let (k, _) = left
            .iter()
            .enumerate()
            .map(|(k, &i)| (k, distance_m(at.0, at.1, pts[i].0, pts[i].1)))
            .fold((0, f64::INFINITY), |b, x| if x.1 < b.1 { x } else { b });
        let i = left.remove(k);
        at = pts[i];
        order.push(i);
    }
    let mut improved = true;
    while improved {
        improved = false;
        for a in 0..order.len() {
            for b in a + 1..order.len() {
                let mut cand = order.clone();
                cand[a..=b].reverse();
                if path_len(start, pts, &cand) < path_len(start, pts, &order) - 1e-6 {
                    order = cand;
                    improved = true;
                }
            }
        }
    }
    order
}

/// 들르는 순서(pts 의 순번). 좌표가 이상한 점이 있으면 None
pub fn best_order(start: (f64, f64), pts: &[(f64, f64)]) -> Option<Vec<usize>> {
    let ok = |p: &(f64, f64)| p.0.is_finite() && p.1.is_finite() && (-90.0..=90.0).contains(&p.0) && (-180.0..=180.0).contains(&p.1);
    if !ok(&start) || !pts.iter().all(ok) {
        return None;
    }
    Some(if pts.len() <= EXACT_MAX { exact(start, pts) } else { greedy_2opt(start, pts) })
}

/// 공지(연차·휴가 등): 계획서 MEMO 칸에서 왔거나 제목에 이런 말이 든 일정 — 가는 곳이 아니다(schedule-parse.js isNotice 와 같은 말들)
const NOTICE_WORDS: [&str; 7] = ["연차", "반차", "휴가", "휴무", "공지", "병가", "경조"];

/// 일정 제목 끝 '(윤)' 같은 담당 한 글자를 떼어 (현장, 담당). 담당이 없으면 ""
pub fn split_person(title: &str) -> (String, String) {
    let t = title.trim();
    if let Some(body) = t.strip_suffix(')') {
        if let Some(open) = body.rfind('(') {
            let inner = body[open + 1..].trim();
            let mut cs = inner.chars();
            if let (Some(c), None) = (cs.next(), cs.next()) {
                if ('가'..='힣').contains(&c) {
                    return (body[..open].trim().to_string(), c.to_string());
                }
            }
        }
    }
    (t.to_string(), String::new())
}

/// 그날 일정 [(제목, 비고)] → 들를 곳 [(현장, 담당)]: 공지 빼고, 같은 현장은 한 번만(담당이 붙은 쪽을 남김), 처음 나온 순서
pub fn day_stops(items: &[(String, String)]) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for (title, memo) in items {
        if memo.trim() == "MEMO" || NOTICE_WORDS.iter().any(|w| title.contains(w)) {
            continue;
        }
        let (site, person) = split_person(title);
        if site.is_empty() {
            continue;
        }
        match out.iter_mut().find(|(s, _)| *s == site) {
            Some(found) if found.1.is_empty() => found.1 = person,
            Some(_) => {}
            None => out.push((site, person)),
        }
    }
    out
}

/// text_call 입구: [제목, 비고, 제목, 비고, …] → ["현장\t담당", …]
pub fn stops_text(args: &[String]) -> Option<Vec<String>> {
    if !args.len().is_multiple_of(2) {
        return None;
    }
    let items: Vec<(String, String)> = args.chunks_exact(2).map(|p| (p[0].clone(), p[1].clone())).collect();
    Some(day_stops(&items).into_iter().map(|(s, p)| format!("{s}\t{p}")).collect())
}

fn parse_pt(s: &str) -> Option<(f64, f64)> {
    let (a, b) = s.split_once(',')?;
    Some((a.trim().parse().ok()?, b.trim().parse().ok()?))
}

/// text_call 입구: [출발 "위도,경도", 현장 "위도,경도\n…"] → 들르는 순서 ["2","0","1"]
pub fn order_text(start: &str, pts: &str) -> Option<Vec<String>> {
    let start = parse_pt(start)?;
    let pts: Vec<(f64, f64)> = if pts.trim().is_empty() { Vec::new() } else { pts.split('\n').map(parse_pt).collect::<Option<_>>()? };
    Some(best_order(start, &pts)?.into_iter().map(|i| i.to_string()).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    const OFFICE: (f64, f64) = (37.5112, 127.0325);

    #[test]
    fn 한_줄로_늘어선_현장은_가까운_것부터() {
        let pts = [(37.5112, 127.10), (37.5112, 127.05), (37.5112, 127.20)];
        assert_eq!(best_order(OFFICE, &pts).unwrap(), vec![1, 0, 2]);
    }

    #[test]
    fn 빈_목록과_한_곳() {
        assert_eq!(best_order(OFFICE, &[]).unwrap(), Vec::<usize>::new());
        assert_eq!(best_order(OFFICE, &[(37.5, 127.0)]).unwrap(), vec![0]);
    }

    #[test]
    fn 이상한_좌표는_거절() {
        assert!(best_order(OFFICE, &[(f64::NAN, 127.0)]).is_none());
        assert!(best_order((99.0, 0.0), &[(37.5, 127.0)]).is_none());
    }

    #[test]
    fn 많은_현장은_근사지만_모든_곳을_한_번씩() {
        let pts: Vec<(f64, f64)> = (0..12).map(|i| (37.45 + (i as f64 * 7.0 % 11.0) * 0.01, 126.9 + (i as f64 * 5.0 % 13.0) * 0.02)).collect();
        let mut o = best_order(OFFICE, &pts).unwrap();
        let got = path_len(OFFICE, &pts, &o);
        o.sort_unstable();
        assert_eq!(o, (0..12).collect::<Vec<_>>());
        assert!(got <= path_len(OFFICE, &pts, &(0..12).collect::<Vec<_>>()) + 1e-6);
    }

    #[test]
    fn 완전탐색이_탐욕보다_나쁘지_않다() {
        let pts = [(37.52, 127.06), (37.48, 127.03), (37.50, 127.10), (37.55, 127.00), (37.47, 127.12), (37.53, 127.09)];
        let e = path_len(OFFICE, &pts, &exact(OFFICE, &pts));
        let g = path_len(OFFICE, &pts, &greedy_2opt(OFFICE, &pts));
        assert!(e <= g + 1e-6);
    }

    #[test]
    fn 돌아오는_길까지_세면_먼_곳을_마지막에_두지_않는다() {
        // 편도로 가장 짧은 순서는 1→2→0(돌아오면 약 14.6km)이지만
        // 돌아오는 길까지 세면 1→0→2(12.8km)가 짧다(좌표는 무작위로 찾아 파이썬으로 확인, 2026-12-15)
        let pts = [(37.521, 127.095), (37.526, 127.046), (37.502, 127.055)];
        assert_eq!(best_order(OFFICE, &pts).unwrap(), vec![1, 0, 2]);
    }

    #[test]
    fn 담당_떼기() {
        assert_eq!(split_person("역삼동 667-6 근린생활시설 신축공사(윤)"), ("역삼동 667-6 근린생활시설 신축공사".into(), "윤".into()));
        assert_eq!(split_person("구로동 청년주택 신축공사(성지기초) (홍)"), ("구로동 청년주택 신축공사(성지기초)".into(), "홍".into()));
        assert_eq!(split_person("신원의료재단 사옥신축공사(광명시 하안동)"), ("신원의료재단 사옥신축공사(광명시 하안동)".into(), "".into()));
        assert_eq!(split_person("방배동 828-26 캡빔 (이) "), ("방배동 828-26 캡빔".into(), "이".into()));
        assert_eq!(split_person("평택 가재지구 현장"), ("평택 가재지구 현장".into(), "".into()));
    }

    #[test]
    fn 그날_들를_곳() {
        let it = |t: &str, m: &str| (t.to_string(), m.to_string());
        let items = [
            it("역삼동 철거현장", "계측관리"),
            it("홍정규 과장 - 2026년 11월 10일 연차", "MEMO"),
            it("윤성령 과장 연차", ""),
            it("역삼동 철거현장(윤)", "계측관리"),
            it("양재동 DMS사옥 신축공사(이)", "계측관리"),
            it("양재동 DMS사옥 신축공사(홍)", ""),
        ];
        assert_eq!(day_stops(&items), vec![("역삼동 철거현장".into(), "윤".into()), ("양재동 DMS사옥 신축공사".into(), "이".into())]);
        assert_eq!(stops_text(&["A(윤)".into(), "".into()]).unwrap(), vec!["A\t윤"]);
        assert!(stops_text(&["A".into()]).is_none());
    }

    #[test]
    fn 글_입구() {
        // 두 곳은 어느 쪽부터 가도 돌아오면 같은 거리 → 가까운 곳부터
        assert_eq!(order_text("37.5112,127.0325", "37.5112,127.10\n37.5112,127.05").unwrap(), vec!["1", "0"]);
        assert_eq!(order_text("37.5112,127.0325", "37.5112,127.05\n37.5112,127.10").unwrap(), vec!["0", "1"]);
        assert_eq!(order_text("37.5,127", "").unwrap(), Vec::<String>::new());
        assert!(order_text("x", "37.5,127").is_none());
        assert!(order_text("37.5,127", "37.5,127\n엉터리").is_none());
    }
}
