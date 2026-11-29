//! 음성으로 말한 계측값 풀이(2026-11-29). 받아쓴 글(worker /stt, Whisper) → 어느 동그라미에 무슨 값인지.
//! 화면 연결: web/voice.js → rust-core.js voiceParse(ai.rs text_call op 7). 값은 사람이 확인 카드의 [넣기]를 눌러야 들어간다.
//!
//! 말하는 꼴: [종류] [번호][번] [-N단] 값…
//!   "W1 3.38" · "수위 2번 마이너스 7.44" · "L2-2단 2300, 2305, 2310" · (동그라미를 연 채) "3.38"
//!
//! 원칙: 애매하면 값을 내지 않는다(UNCLEAR → 다시 말하게). 틀린 값이 들어가는 것보다 한 번 더 말하는 편이 낫다.
//! - 값은 아라비아 숫자로 받아쓴 것만 받는다. 인식기는 또렷이 들었을 때 숫자를 아라비아 숫자로 적는다(2026-11-29 실측: 조용한 소리
//!   32개 전부). 한글로 적힌 숫자('삼 점 삼 팔'·'이천 오백')는 어디서 끊기는지·조사 '이' 인지 숫자 2 인지 글자만으로 알 수 없어
//!   받지 않는다(바깥 검토 3회에서 틀린 값이 나온 길이 전부 여기였다). 한글 숫자는 '이번'·'삼단'처럼 번·단 바로 앞에서만 받는다.
//! - 모르는 낱말·기호가 하나라도 섞이면 UNCLEAR. 소음 속에서 '15.03' 이 '15점 영상', '2310' 이 '2300식' 으로 들린 실측.
//!   범위·후보를 뜻하는 기호(~ / : ·)와 '점' 도 모르는 낱말이다.
//! - 쉼표는 값과 값 사이를 가른다. 숫자 사이에 붙은 쉼표는 '2,507'(앞 한 자리 + 세 자리) 꼴만 천 단위로 보고,
//!   '250,252' 처럼 천 단위인지 값 둘인지 모르는 것은 UNCLEAR.
//! - 단위·말끝 낱말('톤'·'미터'·'입니다'·'요')은 값의 끝이다. 그 앞의 수는 값이지 번호가 아니다('하중 2톤 …' 의 2 는 L2 가 아니다).
//!   단위는 수 바로 뒤에서만 단위다('M1' 의 M 은 모르는 글자). '값' 뒤의 수도 값이다('하중계 값 2' 의 2 는 번호가 아니다).
//!   '이요'·'이고' 는 숫자에 바로 붙었을 때만 말끝이다('3.38이요'). 띄어 적힌 '이요' 는 숫자 2 일 수도 있다.
//!   번·단 뒤의 조사('1번이'·'2단은')는 어절 끝에서만 버린다('1번이톤' 의 '이' 는 숫자 2 일 수도 있다).
//! - 수와 수 사이에 낀 점·말줄임표('1 . 5'·'1. 38'·'1.. 38'·'1…38')는 소수점이 갈라져 적힌 것일 수 있어 UNCLEAR. 문장 끝 마침표만 버린다.
//! - 종류를 말했으면 번호도 들려야 한다('W, 마이너스 3.38' 은 번호를 놓친 것 — 열린 동그라미에 넣지 않는다).
//! - 번호는 부호 없는 정수만.
//! - 단: 'N단' · '다시 N' 은 어디서나 단. 번호에 붙여 쓴 '-N'(1~9, '2-1')은 단이 있는 종류(하중계 L·변형률계 S)에서만 단이고,
//!   그 단의 동그라미가 없으면 NOT_FOUND(값 -N 으로 넣지 않는다). '2번 -1'·띄어 쓴 '2 -1'·단위가 붙은 '2-1톤' 의 '-' 는 빼기 부호다.
//! - '-' 를 빼기 부호로 받는 자리는 값 목록의 맨 앞과 쉼표·단위 바로 뒤뿐이다('2-1 2300' 을 값 2, -1 로 읽지 않는다).
//! - 값 개수: 하중계(L) 3개까지, 그 밖 1개. 넘으면 MANY.
//! - 부호는 말한 그대로. 수위·굴착고의 자동 음수는 화면 규칙(drawing.js negateIfPlainNumber)이 붙인다.
//!
//! 한계: 숫자로 또렷이 들린 틀린 값('2498' → '2458')은 여기서 못 잡는다 — 확인 카드에 전회 값과 같이 보여 사람이 본다.
//! 번호 없이 '종류 + 정수'만 말하면 그 정수는 번호다('하중계 2, 2502' → L2 에 2502). 번호만 말하면(값 없음) 그 동그라미를 연다.

use crate::pin_value_cells;
use crate::valuefix::{js_space, js_trim};

pub const OK: &str = "ok";
pub const NO_SPEECH: &str = "no_speech";
pub const UNCLEAR: &str = "unclear";
/// 값은 들렸는데 넣을 동그라미를 모른다(열린 동그라미 없음·종류 모름)
pub const NO_TARGET: &str = "no_target";
/// 말한 동그라미가 이 쪽에 없다
pub const NOT_FOUND: &str = "not_found";
pub const MANY: &str = "many";

/// 받아쓴 글이 이보다 길면 값 한 줄이 아니다(긴 대화·지어낸 말)
const MAX_TEXT: usize = 200;
const MAX_EXTRA: usize = 40;

#[derive(Debug, PartialEq, Clone)]
pub struct Parsed {
    pub status: &'static str,
    /// 동그라미 목록에서의 순번. None = 열려 있는 동그라미(또는 못 찾음)
    pub index: Option<usize>,
    /// 들은 종류 글자('W'…). 못 들었으면 0
    pub kind: u8,
    /// 들은 번호('2', '2-2단')
    pub num: String,
    /// 못 알아들은 낱말(UNCLEAR 일 때 화면에 보인다)
    pub extra: String,
    pub values: Vec<String>,
}

impl Parsed {
    fn fail(status: &'static str) -> Self {
        Parsed { status, index: None, kind: 0, num: String::new(), extra: String::new(), values: Vec::new() }
    }

    /// [상태, 순번(없으면 ''), 종류, 번호, 못 알아들은 말, 값…]
    pub fn to_strings(&self) -> Vec<String> {
        let kind = if self.kind == 0 { String::new() } else { char::from(self.kind).to_string() };
        let mut out = vec![self.status.to_string(), self.index.map_or_else(String::new, |i| i.to_string()), kind, self.num.clone(), self.extra.clone()];
        out.extend(self.values.iter().cloned());
        out
    }
}

#[derive(Debug, PartialEq, Clone)]
enum Tok {
    Type(u8),
    /// 수: '12', '3.38'(번·단 앞의 한글 숫자 '이번' 도 '2' 로)
    Num(String),
    Minus,
    Plus,
    /// '-' 글자: 빼기 부호일 수도, 단 이음표('L2-2단')일 수도. true = 숫자 사이에 바로 붙었다('2-1')
    Hyphen(bool),
    /// '다시'(이음표로만)
    Dash,
    Beon,
    Dan,
    /// 쉼표: 값과 값 사이
    Sep,
    /// 단위·말끝('톤'·'입니다')·'값': 그 앞뒤의 수는 번호가 아니라 값이다
    End,
    Unknown(String),
}

#[derive(Clone, Copy)]
enum Kw {
    Type(u8),
    Minus,
    Plus,
    Dash,
    Beon,
    Dan,
    /// 단위: 수 바로 뒤에서만 단위다('M1' 의 M 은 단위가 아니다)
    Unit,
    End,
}

/// 한글 낱말. 한 자리에서 가장 긴 것을 고른다.
/// 'E 기타' 의 글자 이름 '이' 는 숫자 2와 같아 넣지 않았다(영문 E·'기타' 로 말한다).
const WORDS: &[(&str, Kw)] = &[
    ("지하수위계", Kw::Type(b'W')), ("지하수위", Kw::Type(b'W')), ("수위계", Kw::Type(b'W')), ("수위", Kw::Type(b'W')),
    ("더블유", Kw::Type(b'W')), ("따블유", Kw::Type(b'W')), ("다블유", Kw::Type(b'W')),
    ("굴착고", Kw::Type(b'H')), ("굴차고", Kw::Type(b'H')), ("굴착", Kw::Type(b'H')), ("에이치", Kw::Type(b'H')), ("에이취", Kw::Type(b'H')),
    ("변형률계", Kw::Type(b'S')), ("변형율계", Kw::Type(b'S')), ("변형률", Kw::Type(b'S')), ("변형율", Kw::Type(b'S')),
    ("스트레인", Kw::Type(b'S')), ("에스", Kw::Type(b'S')),
    ("하중계", Kw::Type(b'L')), ("하중", Kw::Type(b'L')), ("로드셀", Kw::Type(b'L')), ("엘", Kw::Type(b'L')),
    ("균열계", Kw::Type(b'C')), ("균열", Kw::Type(b'C')), ("크랙", Kw::Type(b'C')), ("씨", Kw::Type(b'C')),
    ("측량", Kw::Type(b'P')), ("피", Kw::Type(b'P')),
    ("기타", Kw::Type(b'E')),
    ("마이너스", Kw::Minus), ("마이나스", Kw::Minus), ("빼기", Kw::Minus),
    ("플러스", Kw::Plus),
    ("다시", Kw::Dash), ("대시", Kw::Dash),
    ("번", Kw::Beon),
    ("단", Kw::Dan),
    ("밀리미터", Kw::Unit), ("센티미터", Kw::Unit), ("미터", Kw::Unit), ("밀리", Kw::Unit), ("센티", Kw::Unit), ("톤", Kw::Unit),
    ("입니다", Kw::End), ("값", Kw::End), ("요", Kw::End),
];

fn is_hangul(c: char) -> bool {
    ('\u{ac00}'..='\u{d7a3}').contains(&c)
}

fn digit_val(c: char) -> Option<u32> {
    Some(match c {
        '일' => 1,
        '이' => 2,
        '삼' => 3,
        '사' => 4,
        '오' => 5,
        '육' | '륙' => 6,
        '칠' => 7,
        '팔' => 8,
        '구' => 9,
        _ => return None,
    })
}

fn unit_val(c: char) -> Option<u32> {
    Some(match c {
        '십' => 10,
        '백' => 100,
        '천' => 1000,
        _ => return None,
    })
}

fn number_char(c: char) -> bool {
    digit_val(c).is_some() || unit_val(c).is_some()
}

/// 전각 글자·여러 가지 줄표를 한 가지로, 영문은 대문자로
fn normalize(s: &str) -> Vec<char> {
    s.chars()
        .map(|c| match c {
            '\u{ff10}'..='\u{ff19}' | '\u{ff21}'..='\u{ff3a}' | '\u{ff41}'..='\u{ff5a}' => char::from_u32(c as u32 - 0xfee0).unwrap_or(c).to_ascii_uppercase(),
            '\u{2212}' | '\u{2010}'..='\u{2015}' | '\u{ff0d}' => '-',
            '\u{ff0e}' | '\u{3002}' => '.',
            '\u{ff0c}' | '\u{3001}' => ',',
            c => c.to_ascii_uppercase(),
        })
        .collect()
}

/// 번·단 앞의 한글 숫자: '이' → 2, '십이' → 12, '이천삼백' → 2300. [d]천 [d]백 [d]십 [d] 꼴만(자리는 큰 것부터 한 번씩).
/// 한 자리씩 읽은 여러 자리('일이')는 받지 않는다 — '일' 뒤의 '이' 가 조사인지 숫자인지 모른다
fn korean_int(run: &[char]) -> Option<u32> {
    if run.is_empty() {
        return None;
    }
    let mut total: u32 = 0;
    let mut pending: Option<u32> = None;
    let mut last_unit = u32::MAX;
    for &c in run {
        if let Some(d) = digit_val(c) {
            if pending.is_some() {
                return None;
            }
            pending = Some(d);
        } else {
            let u = unit_val(c)?;
            if u >= last_unit {
                return None;
            }
            total += pending.take().unwrap_or(1) * u;
            last_unit = u;
        }
    }
    Some(total + pending.unwrap_or(0))
}

/// 한글 덩어리를 낱말로 가른다. 한 군데라도 못 가르면 None(덩어리 통째로 모르는 말).
/// attached: 이 덩어리가 아라비아 숫자에 바로 붙어 있다('3.38이요'). prev: 이 덩어리 바로 앞 토큰
fn seg_hangul(run: &[char], attached: bool, prev: Option<&Tok>) -> Option<Vec<Tok>> {
    let mut out: Vec<Tok> = Vec::new();
    let mut i = 0;
    while i < run.len() {
        let rest = &run[i..];
        // 말끝 '이요'·'이고': 숫자에 바로 붙었을 때만. 띄어 적힌 '이요' 는 숫자 2 일 수도 있다
        if i == 0 && attached && matches!(rest, ['이', '요' | '고']) {
            out.push(Tok::End);
            break;
        }
        let hit = WORDS
            .iter()
            .filter(|(w, _)| {
                let n = w.chars().count();
                n <= rest.len() && w.chars().zip(rest).all(|(a, b)| a == *b)
            })
            .max_by_key(|(w, _)| w.chars().count());
        if let Some((w, kw)) = hit {
            // 단위는 수 바로 뒤에서만 단위다('톤 3'·'미터 3.38' 은 모르는 말)
            if matches!(kw, Kw::Unit) && !matches!(out.last().or(prev), Some(Tok::Num(_))) {
                return None;
            }
            out.push(match kw {
                Kw::Type(c) => Tok::Type(*c),
                Kw::Minus => Tok::Minus,
                Kw::Plus => Tok::Plus,
                Kw::Dash => Tok::Dash,
                Kw::Beon => Tok::Beon,
                Kw::Dan => Tok::Dan,
                Kw::Unit | Kw::End => Tok::End,
            });
            i += w.chars().count();
            // '1번이'·'2단은' 의 조사는 값이 아니다. 어절 끝에서만 — '1번이톤' 의 '이' 는 숫자 2 일 수도 있다(그러면 아래에서 모르는 말이 된다)
            if matches!(kw, Kw::Beon | Kw::Dan) && i + 1 == run.len() && matches!(run[i], '이' | '은' | '에' | '을') {
                i += 1;
            }
            continue;
        }
        // 한글 숫자는 번·단 바로 앞에서만('이번'·'십이번'·'삼단'). 값은 아라비아 숫자로 받아쓴 것만 받는다
        let n = rest.iter().take_while(|c| number_char(**c)).count();
        if n == 0 || !matches!(rest.get(n), Some('번' | '단')) {
            return None;
        }
        out.push(Tok::Num(korean_int(&rest[..n])?.to_string()));
        i += n;
    }
    Some(out)
}

/// 아라비아 숫자 하나. (토큰, 다음 위치)
fn lex_number(cs: &[char], start: usize) -> (Tok, usize) {
    let digit = |k: usize| cs.get(k).is_some_and(char::is_ascii_digit);
    let mut i = start;
    let mut text = String::new();
    while digit(i) {
        text.push(cs[i]);
        i += 1;
    }
    // 천 단위 쉼표는 '2,507' 꼴만: 앞이 한 자리, 쉼표 뒤가 꼭 세 자리. '250,252'·'12,345' 는 값 둘일 수 있어 받지 않는다(lex 가 모르는 기호로 둔다)
    if text.len() == 1 && cs.get(i) == Some(&',') && digit(i + 1) && digit(i + 2) && digit(i + 3) && !digit(i + 4) {
        text.extend(&cs[i + 1..i + 4]);
        i += 4;
    }
    if cs.get(i) == Some(&'.') && digit(i + 1) {
        text.push('.');
        i += 1;
        while digit(i) {
            text.push(cs[i]);
            i += 1;
        }
        if cs.get(i) == Some(&'.') && digit(i + 1) {
            // '0.3.35' 는 숫자가 아니다
            while i < cs.len() && (cs[i] == '.' || cs[i].is_ascii_digit()) {
                i += 1;
            }
            return (Tok::Unknown(cs[start..i].iter().collect()), i);
        }
    }
    (Tok::Num(text), i)
}

fn latin(word: &str) -> Tok {
    match word {
        "W" | "H" | "S" | "L" | "C" | "P" | "E" => Tok::Type(word.as_bytes()[0]),
        "MINUS" => Tok::Minus,
        "PLUS" => Tok::Plus,
        "M" | "MM" | "CM" | "TON" | "KN" | "MPA" => Tok::End,
        _ => Tok::Unknown(word.to_string()),
    }
}

fn lex(s: &str) -> Vec<Tok> {
    let cs = normalize(s);
    let digit_at = |k: usize| cs.get(k).is_some_and(char::is_ascii_digit);
    let mut out = Vec::new();
    let mut i = 0;
    while i < cs.len() {
        let c = cs[i];
        let run_end = |pred: fn(char) -> bool| i + cs[i..].iter().take_while(|c| pred(**c)).count();
        let after_digit = i > 0 && cs[i - 1].is_ascii_digit();
        if c.is_ascii_digit() {
            let (tok, next) = lex_number(&cs, i);
            out.push(tok);
            i = next;
        } else if c == '-' {
            out.push(Tok::Hyphen(after_digit && digit_at(i + 1)));
            i += 1;
        } else if c == '+' {
            out.push(Tok::Plus);
            i += 1;
        } else if c == ',' {
            // 숫자 사이에 붙은 쉼표('250,252')는 천 단위인지 값 둘인지 모른다('2,507' 꼴은 lex_number 가 이미 받았다)
            out.push(if after_digit && digit_at(i + 1) { Tok::Unknown(",".into()) } else { Tok::Sep });
            i += 1;
        } else if c == '.' || c == '\u{2026}' {
            // 숫자에 붙지 않은 점: 문장 끝 마침표는 버린다. '.5'(0.5? 5?)와, 수와 수 사이에 낀 점('1. 38'·'1 . 5' —
            // 소수점이 갈라져 적힌 것일 수 있다)은 모르는 기호로 둔다
            let gap = |c: &&char| !js_space(**c) && !matches!(**c, '.' | '\u{2026}'); // 점이 여러 개('1.. 38')·말줄임표('1…38')여도 양옆의 수를 본다
            let before = cs[..i].iter().rev().find(gap).is_some_and(char::is_ascii_digit);
            let after = cs[i + 1..].iter().find(gap).is_some_and(char::is_ascii_digit);
            if digit_at(i + 1) || (before && after) {
                out.push(Tok::Unknown(".".into()));
            }
            i += 1;
        } else if c.is_ascii_alphabetic() {
            let j = run_end(|c| c.is_ascii_alphabetic());
            let word: String = cs[i..j].iter().collect();
            let tok = latin(&word);
            // 단위(M·KN…)는 수 바로 뒤에서만 단위다. 'M1' 의 M 은 모르는 글자다
            let stray_unit = tok == Tok::End && !matches!(out.last(), Some(Tok::Num(_)));
            out.push(if stray_unit { Tok::Unknown(word) } else { tok });
            i = j;
        } else if is_hangul(c) {
            let j = run_end(is_hangul);
            match seg_hangul(&cs[i..j], after_digit, out.last()) {
                Some(toks) => out.extend(toks),
                None => out.push(Tok::Unknown(cs[i..j].iter().collect())),
            }
            i = j;
        } else if js_space(c) || matches!(c, '!' | '?' | '\'' | '"' | '(' | ')' | '\u{2018}' | '\u{2019}' | '\u{201c}' | '\u{201d}') {
            i += 1;
        } else {
            // '~' '/' ':' '·' 등: 범위·후보를 말한 것일 수 있다 → 값을 내지 않는다
            out.push(Tok::Unknown(c.to_string()));
            i += 1;
        }
    }
    out
}

#[derive(Debug, PartialEq, Clone)]
enum Item {
    /// signed: 부호를 말했다('마이너스 3')
    N { neg: bool, signed: bool, text: String },
    /// true = 숫자 사이에 바로 붙은 '-'('2-1')
    Hyphen(bool),
    Dash,
    Beon,
    Dan,
    Sep,
    End,
}

/// 말한 부호('마이너스'·'플러스')를 수에 붙인다. None = 꼴이 안 맞음(짝 없는 부호, 뒤에 또 나온 종류)
fn items(toks: &[Tok]) -> Option<Vec<Item>> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < toks.len() {
        out.push(match &toks[i] {
            Tok::Hyphen(tight) => Item::Hyphen(*tight),
            Tok::Dash => Item::Dash,
            Tok::Beon => Item::Beon,
            Tok::Dan => Item::Dan,
            Tok::Sep => Item::Sep,
            Tok::End => Item::End,
            Tok::Num(text) => Item::N { neg: false, signed: false, text: text.clone() },
            Tok::Minus | Tok::Plus => {
                let Some(Tok::Num(text)) = toks.get(i + 1) else { return None };
                i += 1;
                Item::N { neg: toks[i - 1] == Tok::Minus, signed: true, text: text.clone() }
            }
            Tok::Type(_) | Tok::Unknown(_) => return None,
        });
        i += 1;
    }
    Some(out)
}

/// 번호 비교용: 공백·맨 앞 '-'·'#' 을 빼고 숫자 덩어리의 앞 0 을 뺀다('013' = '13', '1-02단' = '1-2단')
fn norm_num(s: &str) -> String {
    let cs: Vec<char> = s.chars().filter(|c| !js_space(*c)).map(|c| c.to_ascii_uppercase()).collect();
    let start = cs.iter().take_while(|c| matches!(c, '-' | '#')).count();
    let mut out = String::new();
    let mut i = start;
    while i < cs.len() {
        if cs[i].is_ascii_digit() {
            let j = i + cs[i..].iter().take_while(|c| c.is_ascii_digit()).count();
            let digits: String = cs[i..j].iter().collect();
            let trimmed = digits.trim_start_matches('0');
            out.push_str(if trimmed.is_empty() { "0" } else { trimmed });
            i = j;
        } else {
            out.push(cs[i]);
            i += 1;
        }
    }
    out
}

/// 같은 종류·같은 번호의 동그라미. 단 번호는 '2-1단' 으로 찾고, 없으면 '단' 없이 적은 '2-1' 도 본다
fn find(pins: &[(String, String)], kind: u8, num: &str) -> Option<usize> {
    let want = norm_num(num);
    let at = |w: &str| pins.iter().position(|(t, n)| t.as_bytes() == [kind] && norm_num(n) == w);
    at(&want).or_else(|| want.strip_suffix('단').and_then(at))
}

/// 번호로 쓸 수 있는 수: 부호 없이 말한 정수
fn plain_int(it: Option<&Item>) -> Option<&str> {
    match it {
        Some(Item::N { signed: false, text, .. }) if !text.contains('.') => Some(text),
        _ => None,
    }
}

/// 단 번호로 쓸 수 있는 수: 1~9(앱이 만드는 단은 9단까지)
fn level_digit(it: Option<&Item>) -> Option<&str> {
    plain_int(it).filter(|s| s.len() == 1 && *s != "0")
}

fn has_levels(kind: u8) -> bool {
    matches!(kind, b'L' | b'S')
}

/// its[j..] 가 단을 가리키면 (단 번호, 그다음 위치). beon: 번호 뒤에 '번' 을 말했다. compact_ok: 바로 붙은 '-N' 도 단으로 본다
fn level_at(its: &[Item], j: usize, beon: bool, compact_ok: bool) -> Option<(&str, usize)> {
    // 'N단' · '-N단' · '다시 N단'(앞에 쉼표가 하나 있어도: '2번, 2단')
    let s = j + usize::from(its.get(j) == Some(&Item::Sep));
    let k = s + usize::from(matches!(its.get(s), Some(Item::Hyphen(_) | Item::Dash)));
    if let Some(level) = level_digit(its.get(k)) {
        if its.get(k + 1) == Some(&Item::Dan) {
            return Some((level, k + 2));
        }
    }
    // '다시 N' · 붙여 쓴 '-N'('2-1'. 띄어 쓴 '2 -1' 의 -1 은 값이다). 단위가 붙은 수('-1톤')는 단 번호가 아니라 값이다
    let joined = its.get(j) == Some(&Item::Dash) || (compact_ok && !beon && its.get(j) == Some(&Item::Hyphen(true)));
    if joined && its.get(j + 2) != Some(&Item::End) {
        return level_digit(its.get(j + 1)).map(|level| (level, j + 2));
    }
    None
}

/// text: 받아쓴 글. active_type: 열린 동그라미(없으면 고른 범례)의 종류 글자, 없으면 ''.
/// has_active: 동그라미 메모 상자가 열려 있다. pins: 이 쪽의 동그라미 (종류, 번호).
pub fn parse(text: &str, active_type: &str, has_active: bool, pins: &[(String, String)]) -> Parsed {
    let t = js_trim(text);
    if t.is_empty() {
        return Parsed::fail(NO_SPEECH);
    }
    if t.chars().count() > MAX_TEXT {
        return Parsed::fail(UNCLEAR);
    }
    let toks = lex(t);
    let unknown: Vec<&str> = toks.iter().filter_map(|k| if let Tok::Unknown(s) = k { Some(s.as_str()) } else { None }).collect();
    if !unknown.is_empty() {
        let extra: String = unknown.join(" ").chars().take(MAX_EXTRA).collect();
        return Parsed { extra, ..Parsed::fail(UNCLEAR) };
    }
    // 종류는 맨 앞에 한 번만
    let (kind, rest) = match toks.split_first() {
        Some((Tok::Type(c), rest)) => (*c, rest),
        _ => (0, &toks[..]),
    };
    let Some(all) = items(rest) else { return Parsed { kind, ..Parsed::fail(UNCLEAR) } };
    let lead = all.iter().take_while(|it| matches!(it, Item::Sep | Item::End)).count(); // '하중계, 1번'·'값 3.38' 의 앞머리
    let values_only = all[..lead].contains(&Item::End); // '값' 뒤의 수는 번호가 아니라 값이다
    let its = &all[lead..];
    let active = match active_type.as_bytes() {
        [c] if c.is_ascii_uppercase() => *c,
        _ => 0,
    };
    let eff = if kind != 0 { kind } else { active };

    // 번호: 종류 뒤의 정수, 종류 없이는 'N번' 또는 'N-N단'·'N 다시 N'. 단위·말끝이 바로 붙은 수('2톤')는 값이다
    let mut j = 0;
    let mut spoken: Option<String> = None;
    let beon = its.get(1) == Some(&Item::Beon);
    if let Some(base) = plain_int(its.first()).filter(|_| !values_only && its.get(1) != Some(&Item::End)) {
        if kind != 0 || beon || level_at(its, 1, false, false).is_some() {
            j = 1 + usize::from(beon);
            let mut num = base.to_string();
            if let Some((level, next)) = level_at(its, j, beon, has_levels(eff)) {
                num = format!("{base}-{level}단");
                j = next;
            }
            spoken = Some(num);
        }
    }

    let mut values = Vec::new();
    let mut neg_next = false;
    let mut can_sign = true; // '-' 를 빼기 부호로 받는 자리: 값 목록의 맨 앞, 쉼표·단위 바로 뒤
    for it in &its[j..] {
        match it {
            Item::Sep | Item::End if !neg_next => can_sign = true,
            Item::Hyphen(_) if can_sign && !neg_next => neg_next = true,
            Item::N { neg, signed, text } if !(neg_next && *signed) => {
                values.push(format!("{}{text}", if *neg || neg_next { "-" } else { "" }));
                neg_next = false;
                can_sign = false;
            }
            _ => return Parsed { kind, ..Parsed::fail(UNCLEAR) },
        }
    }
    if neg_next {
        return Parsed { kind, ..Parsed::fail(UNCLEAR) };
    }

    let index = match &spoken {
        Some(num) => {
            if eff == 0 {
                return Parsed { num: num.clone(), ..Parsed::fail(NO_TARGET) };
            }
            match find(pins, eff, num) {
                Some(i) => Some(i),
                None => return Parsed { kind: eff, num: num.clone(), ..Parsed::fail(NOT_FOUND) },
            }
        }
        None => {
            if values.is_empty() {
                return Parsed { kind, ..Parsed::fail(UNCLEAR) };
            }
            // 종류만 들리고 번호를 놓쳤으면 열린 동그라미에 넣지 않는다
            if kind != 0 || !has_active {
                return Parsed { kind, values, ..Parsed::fail(NO_TARGET) };
            }
            None
        }
    };
    let parsed = Parsed { status: OK, index, kind: eff, num: spoken.unwrap_or_default(), extra: String::new(), values };
    if parsed.values.len() > pin_value_cells(eff) as usize {
        return Parsed { status: MANY, ..parsed };
    }
    parsed
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pins() -> Vec<(String, String)> {
        [("W", "1"), ("W", "2"), ("W", "3"), ("W", "4"), ("H", "1"), ("H", "2"), ("H", "3"), ("C", "1"), ("C", "2"), ("S", "1"), ("S", "2"),
            ("S", "3"), ("L", "1"), ("L", "2-1단"), ("L", "2-2단")]
            .iter()
            .map(|(t, n)| (t.to_string(), n.to_string()))
            .collect()
    }
    fn at(kind: &str, num: &str) -> Option<usize> {
        pins().iter().position(|(t, n)| t == kind && n == num)
    }
    fn own(list: &[(&str, &str)]) -> Vec<(String, String)> {
        list.iter().map(|(t, n)| (t.to_string(), n.to_string())).collect()
    }
    /// 동그라미를 열지 않은 채 말함
    fn say(text: &str) -> Parsed {
        parse(text, "", false, &pins())
    }
    /// 종류가 kind 인 동그라미를 연 채 말함
    fn say_open(text: &str, kind: &str) -> Parsed {
        parse(text, kind, true, &pins())
    }
    fn hit(p: &Parsed) -> (&'static str, Option<usize>, Vec<&str>) {
        (p.status, p.index, p.values.iter().map(String::as_str).collect())
    }

    /// 2026-11-29 Whisper large-v3-turbo 가 조용한 소리에서 실제로 내놓은 글
    #[test]
    fn real_transcripts_with_pin() {
        for t in ["W1-3.38", "W1, 마이너스 3.38", "W1, –3.38."] {
            assert_eq!(hit(&say(t)), (OK, at("W", "1"), vec!["-3.38"]), "{t}");
        }
        for t in ["수위 2번 7.44", "수위 2번, 7.44"] {
            assert_eq!(hit(&say(t)), (OK, at("W", "2"), vec!["7.44"]), "{t}");
        }
        assert_eq!(hit(&say("W3 15.03")), (OK, at("W", "3"), vec!["15.03"]));
        for t in ["수위 4번 마이너스 12.17", "수위 4번-12.17"] {
            assert_eq!(hit(&say(t)), (OK, at("W", "4"), vec!["-12.17"]), "{t}");
        }
        assert_eq!(hit(&say("H1 12.0")), (OK, at("H", "1"), vec!["12.0"]), "끝 0 은 말한 그대로");
        for t in ["굴차고 3번, 15.5", "굴착고 3번 15.5"] {
            assert_eq!(hit(&say(t)), (OK, at("H", "3"), vec!["15.5"]), "{t}");
        }
        assert_eq!(hit(&say("균열 2번, 0.35")), (OK, at("C", "2"), vec!["0.35"]));
        assert_eq!(hit(&say("변형률계 3번, 4275")), (OK, at("S", "3"), vec!["4275"]));
        assert_eq!(hit(&say("하중계 1번, 2507, 2502, 2498")), (OK, at("L", "1"), vec!["2507", "2502", "2498"]));
        for t in ["L2-2단 2300, 2305, 2310", "L2-2단, 2300, 2305, 2310", "L2-2단 2,300, 2,305, 2,310"] {
            assert_eq!(hit(&say(t)), (OK, at("L", "2-2단"), vec!["2300", "2305", "2310"]), "{t}");
        }
    }

    #[test]
    fn real_transcripts_value_only() {
        for (t, v) in [("마이너스 3.38", "-3.38"), ("minus 3.38", "-3.38"), ("Minus 3.38", "-3.38"), ("7.44", "7.44"), ("15.03", "15.03"),
            ("2507", "2507"), ("2,507", "2507"), ("0.05", "0.05"), ("123.4", "123.4"), ("3.38.", "3.38")] {
            assert_eq!(hit(&say_open(t, "W")), (OK, None, vec![v]), "{t}");
            assert_eq!(say(t).status, NO_TARGET, "열린 동그라미가 없으면 넣을 곳을 모른다: {t}");
        }
    }

    /// 소음 섞은 소리에서 실제로 나온 틀린 글 — 값으로 받으면 안 된다(주석은 원래 말)
    #[test]
    fn real_noisy_transcripts_are_rejected() {
        for t in [
            "그녀비원, 영성상호",          // 균열 2번 0.35
            "금요일 2번, 경상수고",
            "에이티비 12천명",             // H1 12.0
            "불찾고 3번 15.5",             // 굴착고 3번 15.5
            "현역류계 3번, 4,270원",       // 변형률계 3번 4275
            "W3 15점 영상",                // W3 15.03
            "법의 위상 15점 영상",
            "수리 2번 7.4다.",             // 수위 2번 7.44
            "123t",                        // 123.4
            "123점사",
            "L2-2단, 2300, 2305, 2300식",  // …2310
            "LB-132300, 2305, 2310",
            "12.4번 마이너스 12.27",       // 수위 4번 -12.17
            "시청해주셔서 감사합니다.",
            "다음 영상에서 만나요.",
            "이차노동치",                  // 2507
            "2천 5일쯤",
            "영참연보",                    // 0.05
            "W1, 마이너스 3.38, 고맙습니다.",
            "0.3.35",
        ] {
            for p in [say(t), say_open(t, "W"), say_open(t, "L")] {
                assert_eq!(p.status, UNCLEAR, "{t} → {p:?}");
                assert!(p.values.is_empty(), "{t}");
            }
        }
        // 종류만 들리고 번호를 놓친 것: 열린 동그라미가 있어도 넣지 않는다
        assert_eq!(say_open("W, 마이너스 3.38", "W").status, NO_TARGET);
    }

    /// 한글 숫자는 번·단 바로 앞에서만. 값은 아라비아 숫자로 받아쓴 것만
    #[test]
    fn hangul_numbers_only_before_beon_dan() {
        assert_eq!(hit(&say("수위 이번 7.44")), (OK, at("W", "2"), vec!["7.44"]));
        assert_eq!(hit(&say("굴착고 삼번, 15.5")), (OK, at("H", "3"), vec!["15.5"]));
        assert_eq!(hit(&say("하중계 이번 이단 2300")), (OK, at("L", "2-2단"), vec!["2300"]));
        assert_eq!(hit(&say_open("삼번 7.44", "H")), (OK, at("H", "3"), vec!["7.44"]));
        let l12 = own(&[("L", "1"), ("L", "12")]);
        assert_eq!(hit(&parse("하중계 십이번 2507", "", false, &l12)), (OK, Some(1), vec!["2507"]));
        // 값·번호 자리의 한글 숫자: 어디서 끊기는지, 조사 '이' 인지 숫자 2 인지 알 수 없다
        for t in ["수위 2번 칠 점 사 사", "삼 점 삼 팔", "삼점삼팔", "이천오백칠", "수위 일이 3.38", "수위 1번 삼점삼팔이요", "하중계 1번 이천 오백 칠",
            "하중계 1번 이천오백칠 이천오백이", "하중계 1번 3점 5, 2502", "수위 1번 3점 38", "하중계 일번이천오백", "수위 일이번 3.38", "수위 영번 1",
            "수위 이 번 7.44", "더블유 일 3.38", "하중계 1번 이십 오만", "수위 1번 2천", "L1 2507 5백", "수위 1.오", "수위 일.5", "엘 이 다시 이 단 2300"] {
            for p in [parse(t, "", false, &l12), say(t), say_open(t, "W")] {
                assert_eq!(p.status, UNCLEAR, "{t} → {p:?}");
            }
        }
    }

    #[test]
    fn korean_int_shapes() {
        let n = |s: &str| korean_int(&s.chars().collect::<Vec<_>>());
        for (s, v) in [("이", 2), ("구", 9), ("십", 10), ("십일", 11), ("이십", 20), ("백", 100), ("천이백", 1200), ("이천삼백", 2300), ("구천구백구십구", 9999)] {
            assert_eq!(n(s), Some(v), "{s}");
        }
        for s in ["", "영", "공", "일이", "십십", "이삼백", "백천", "영십", "만", "이만"] {
            assert_eq!(n(s), None, "{s}");
        }
    }

    #[test]
    fn target_rules() {
        assert_eq!(say("").status, NO_SPEECH);
        assert_eq!(say("  ").status, NO_SPEECH);
        let nf = say("W9 3.3");
        assert_eq!((nf.status, nf.kind, nf.num.as_str()), (NOT_FOUND, b'W', "9"));
        assert_eq!(hit(&say("W1")), (OK, at("W", "1"), vec![]), "번호만 말하면 그 동그라미를 연다");
        assert_eq!(hit(&say("W1-3")), (OK, at("W", "1"), vec!["-3"]), "수위에는 단이 없다 → 빼기 부호");
        // 종류 없이 'N번': 고른 범례(또는 열린 동그라미)의 종류로
        assert_eq!(hit(&parse("2번 7.44", "W", false, &pins())), (OK, at("W", "2"), vec!["7.44"]));
        assert_eq!(say("2번 7.44").status, NO_TARGET);
        // 값 개수
        assert_eq!(say("W1 3.38 3.40").status, MANY);
        assert_eq!(say("수위 1번 3.38, 7").status, MANY);
        assert_eq!(say("L1 1 2 3 4").status, MANY);
        assert_eq!(hit(&say("L1 2507 2502")), (OK, at("L", "1"), vec!["2507", "2502"]), "하중계는 3개까지");
        assert_eq!(hit(&say("L1 250, 252, 249")), (OK, at("L", "1"), vec!["250", "252", "249"]));
        assert_eq!(say_open("3.38 3.40", "W").status, MANY);
        // 번호 표기 차이
        let odd = own(&[("C", "013"), ("W", " 1 ")]);
        assert_eq!(parse("C13 0.2", "", false, &odd).index, Some(0));
        assert_eq!(parse("W01 3.3", "", false, &odd).index, Some(1));
        // 종류 없는 옛 동그라미를 연 채 값만
        assert_eq!(hit(&parse("3.38", "", true, &pins())), (OK, None, vec!["3.38"]));
    }

    #[test]
    fn level_rules() {
        assert_eq!(hit(&say("하중계 2번 2단 2300")), (OK, at("L", "2-2단"), vec!["2300"]));
        assert_eq!(hit(&say("하중계 2번 2단은 2300")), (OK, at("L", "2-2단"), vec!["2300"]));
        assert_eq!(hit(&say("L2-1 2507 2502 2498")), (OK, at("L", "2-1단"), vec!["2507", "2502", "2498"]), "'단' 이 빠져도 하중계의 '-N' 은 단");
        assert_eq!(say("L2-3단 2300").status, NOT_FOUND);
        // 하중계·변형률계: 번호에 붙은 '-N'(1~9)은 단이다. 그 단이 없으면 값(-1)으로 넣지 않는다
        let bare = own(&[("L", "2"), ("L", "2-1")]);
        assert_eq!(hit(&parse("L2-1 2300 2305", "", false, &bare)), (OK, Some(1), vec!["2300", "2305"]), "'단' 없이 적은 번호도 찾는다");
        let only = own(&[("L", "2")]);
        let nf = parse("L2-1 2300 2305", "", false, &only);
        assert_eq!((nf.status, nf.num.as_str(), nf.values.len()), (NOT_FOUND, "2-1단", 0));
        assert_eq!(say("L1-1 2507 2502 2498").status, NOT_FOUND);
        assert_eq!(hit(&say("S3-4275")), (OK, at("S", "3"), vec!["-4275"]), "단은 9까지 — 그보다 크면 빼기 부호");
        assert_eq!(hit(&say("S3-12.5")), (OK, at("S", "3"), vec!["-12.5"]));
        // '2번' 이라고 끊은 뒤의 '-1' 은 값이다(2-1단 동그라미가 있어도)
        let both = own(&[("L", "2"), ("L", "2-1단")]);
        assert_eq!(hit(&parse("하중계 2번 -1, 2300, 2305", "", false, &both)), (OK, Some(0), vec!["-1", "2300", "2305"]));
        assert_eq!(hit(&parse("하중계 2번 1단 2300, 2305", "", false, &both)), (OK, Some(1), vec!["2300", "2305"]));
        assert_eq!(hit(&parse("하중계 2번, 1단, 2300", "", false, &both)), (OK, Some(1), vec!["2300"]));
        // 종류 없이도 'N-N단'·'N 다시 N' 은 번호다(고른 범례의 종류로)
        assert_eq!(hit(&parse("2-2단 2300 2305 2310", "L", false, &pins())), (OK, at("L", "2-2단"), vec!["2300", "2305", "2310"]));
        assert_eq!(hit(&parse("2 다시 1 2300", "L", true, &pins())), (OK, at("L", "2-1단"), vec!["2300"]));
        // 종류 없이 '2-1 2300': 열린 동그라미에 값 2, -1, 2300 으로 넣지 않는다
        assert_eq!(parse("2-1 2300", "L", true, &both).status, UNCLEAR);
        assert_eq!(say_open("2507 -2502", "L").status, UNCLEAR, "값 사이의 '-' 는 쉼표 뒤에서만 빼기 부호");
        assert_eq!(hit(&say_open("2507, -2502", "L")), (OK, None, vec!["2507", "-2502"]));
    }

    #[test]
    fn unclear_shapes() {
        for t in [".5", "공사", "W1 W2 3", "다시 3.38", "--3", "마이너스", "3.38 마이너스", "점 오", "3 점", "W", "수위", "입니다", "3.38 번",
            "1단 3.38", "ㅡ3.38", "3.38%", "三", "3.38 이요", "3.38 이고"] {
            assert_eq!(say_open(t, "W").status, UNCLEAR, "{t}");
        }
        assert_eq!(hit(&say_open("- 3.38", "W")), (OK, None, vec!["-3.38"]));
        assert_eq!(hit(&say_open("플러스 3.38", "W")), (OK, None, vec!["3.38"]));
        assert_eq!(hit(&say_open("-3.38", "W")), (OK, None, vec!["-3.38"]));
        assert_eq!(say_open("-마이너스 3", "W").status, UNCLEAR, "부호 두 번");
        assert_eq!(say_open(&"3 ".repeat(120), "W").status, UNCLEAR, "너무 긴 글");
        assert_eq!(say("그녀비원, 영성상호").extra, "그녀비원 영성상호");
        // 전각 글자·여러 줄표
        assert_eq!(hit(&say("Ｗ１　−３．３８")), (OK, at("W", "1"), vec!["-3.38"]));
        // 숫자 사이에 붙은 쉼표: 천 단위는 '2,507' 꼴만
        for t in ["L1 250,252,249", "L1 250, 252,249", "L1 12,345", "L1 2,300,2,305", "L1 2,507,123"] {
            assert_eq!(say(t).status, UNCLEAR, "{t}");
        }
        assert_ne!(say("W1,123.45").status, OK, "번호와 값이 한 수로 붙으면 넣지 않는다");
        // 갈라진 소수점
        for t in ["수위 1 . 5", "W 1. 38", "W1. 3.38"] {
            assert_eq!(say_open(t, "W").status, UNCLEAR, "{t}");
        }
        assert_eq!(hit(&say("수위 2번. 7.44")), (OK, at("W", "2"), vec!["7.44"]), "'번' 뒤 마침표는 버려도 된다");
        assert_eq!(hit(&say("W1. -3.38.")), (OK, at("W", "1"), vec!["-3.38"]));
        // 범위·후보 기호
        for t in ["L1 2300~2305", "L1 2300/2305", "W 3·38", "W1 3:38", "W1 3.38;"] {
            assert_eq!(say(t).status, UNCLEAR, "{t}");
        }
    }

    /// 단위·말끝 낱말은 값의 끝이다
    #[test]
    fn units_and_endings() {
        for t in ["3.38입니다", "3.38 미터", "3.38이요", "338이고", "3.38요", "3.38M", "값 3.38", "3.38 mm"] {
            assert_eq!(say_open(t, "W").status, OK, "{t}");
        }
        assert_eq!(hit(&say("하중계 1번 3.2톤 5톤")), (OK, at("L", "1"), vec!["3.2", "5"]));
        assert_eq!(hit(&say("하중계 1번 2000톤, -500톤")), (OK, at("L", "1"), vec!["2000", "-500"]));
        assert_eq!(hit(&say("W1 3.38M")), (OK, at("W", "1"), vec!["3.38"]));
        assert_eq!(hit(&say("수위 2번입니다 7.44")), (OK, at("W", "2"), vec!["7.44"]));
        // 단위가 붙은 수는 번호가 아니다: '하중 2톤 …' 의 2 를 L2 로 삼키지 않는다
        let l2 = own(&[("L", "2")]);
        let p = parse("하중 2톤 3.5톤 4톤", "", false, &l2);
        assert_eq!((p.status, p.index), (NO_TARGET, None));
        assert_eq!(parse("하중 2톤 3.5톤 4톤", "L", true, &l2).status, NO_TARGET, "종류를 말했으면 번호도 들려야 한다");
        assert_eq!(hit(&parse("2톤 3.5톤 4톤", "L", true, &l2)), (OK, None, vec!["2", "3.5", "4"]), "열린 동그라미에 값만");
        // 조사
        assert_eq!(hit(&say("하중계 1번이 2507 2502")), (OK, at("L", "1"), vec!["2507", "2502"]));
        assert_eq!(hit(&say("하중계 일번이 2507 2502")), (OK, at("L", "1"), vec!["2507", "2502"]));
        assert_eq!(hit(&say("수위 2번은 7.44")), (OK, at("W", "2"), vec!["7.44"]));
        // 띄어 적힌 '이고' 는 숫자 2 일 수도 있다
        assert_eq!(say("하중계 1 이고 300").status, UNCLEAR);
        // 부호 붙은 수는 번호가 아니다
        assert_eq!(say("수위 플러스 2").status, NO_TARGET);
    }

    /// 2026-11-29 바깥 검토 4차(Gemini)에서 재현된 것
    #[test]
    fn review_round4() {
        // 1) 띄어 쓴 '2 -1' 의 -1 은 값이다(붙여 쓴 '2-1' 만 단). 단위가 붙은 '-1톤' 도 값이다
        let both = own(&[("L", "2"), ("L", "2-1단")]);
        assert_eq!(hit(&parse("하중계 2 -1톤 200톤 300톤", "", false, &both)), (OK, Some(0), vec!["-1", "200", "300"]));
        assert_eq!(hit(&parse("L2-1톤 200톤", "", false, &both)), (OK, Some(0), vec!["-1", "200"]));
        assert_eq!(hit(&parse("L2 -1 2300", "", false, &both)), (OK, Some(0), vec!["-1", "2300"]));
        assert_eq!(hit(&parse("L2-1 2300", "", false, &both)), (OK, Some(1), vec!["2300"]));
        // 2) '값' 뒤의 수는 값이지 번호가 아니다. 단위는 수 뒤에서만 단위다
        let l12 = own(&[("L", "1"), ("L", "2")]);
        assert_eq!(parse("하중계 값 2 300", "L", true, &l12).status, NO_TARGET);
        assert_eq!(hit(&parse("값 2 300", "L", true, &l12)), (OK, None, vec!["2", "300"]));
        for t in ["M1", "톤 3", "미터 3.38", "KN 5"] {
            assert_eq!(say_open(t, "W").status, UNCLEAR, "{t}");
        }
        // 3) 번·단 뒤의 '이' 는 어절 끝에서만 조사다. 뒤에 글자가 이어지면 숫자 2 일 수도 있다
        for t in ["하중계 1번이톤 300 400", "하중계 1번이요 300", "하중계 1번이삼단 300", "하중계 1번이마이너스 5", "수위 2번은마이너스 3"] {
            assert_eq!(say(t).status, UNCLEAR, "{t}");
        }
        // 4) 수와 수 사이의 점 여러 개·말줄임표
        for t in ["수위 1.. 38", "수위 1…38", "수위 1 … 5", "수위 1 . . 5"] {
            assert_eq!(say(t).status, UNCLEAR, "{t}");
        }
        assert_eq!(hit(&say("W1 3.38…")), (OK, at("W", "1"), vec!["3.38"]), "끝의 말줄임표는 버린다");
    }

    #[test]
    fn packed_strings() {
        assert_eq!(say("W2 7.44").to_strings(), ["ok", "1", "W", "2", "", "7.44"]);
        assert_eq!(say_open("7.44", "W").to_strings(), ["ok", "", "W", "", "", "7.44"]);
        assert_eq!(say("W9 1").to_strings(), ["not_found", "", "W", "9", ""]);
        assert_eq!(say("").to_strings(), ["no_speech", "", "", "", ""]);
    }
}
