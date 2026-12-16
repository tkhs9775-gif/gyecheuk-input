// 알림 중계 서버(Cloudflare Worker) 주소. 배포한 뒤 채운다. 비워 두면 알림 기능은 꺼진 채로 앱이 그대로 동작한다.
const PUSH_URL = 'https://gyecheuk-push.gyecheuk-push.workers.dev';
// 접속 코드가 없으면 아무 데이터도 읽거나 쓸 수 없으므로 이 주소는 공개돼도 됩니다.
// 직원 폰에 깔린 앱(APK)이 이 판 번호보다 낮으면 정보 탭에 새 앱 설치 안내를 띄운다. 새 APK를 배포할 때 android/app/build.gradle의 versionCode와 같이 올린다
// (2026-11-30) 1.35 = 도면 음성 입력용 마이크 권한. 사용자 지시로 설치 안내를 켰다 — 1.34 이하 앱에는 정보 탭 안내와 시작 띠가 뜨고, 🎤 버튼은 1.35 를 깔아야 보인다
// (2026-12-11) 1.38 = 침하(G) 동그라미 메모 화면 숫자판(폰 자판 안 띄움). 실제 새 기능이라 이 값을 38 로 올려 1.35/1.37 직원도 설치 안내를 받게 한다.
// (2026-12-16) 1.40 = 명함 스캐너를 앱 안에 넣음(신호 없어도 명함 인식). 1.39 음성 받아쓰기도 함께. 사용자 지시로 안내를 켠다
const LATEST_APK = 40;
// 같은 판 번호 안에서 APK 를 다시 만들었을 때 올리는 빌드 번호(안드로이드 MainActivity AppBridge.build() 와 같이 올린다). 새 판 번호에서는 1 로 되돌린다
const LATEST_APK_BUILD = 1;
// 자주 여는 목록(설정·도면 목록·CAD 목록)을 위 중계 서버가 기억했다 바로 주게 한다. 중계 서버에 읽기 캐시를 배포한 뒤 true. false면 예전처럼 구글 서버로만 간다
const READ_CACHE = true;
const API_URL ='https://script.google.com/macros/s/AKfycbyBN3orbfqcmmava2HkYEks2c4bm2Xs46a6bJ2hk9jjPtrdiObksxYxLfdywgQCdKr1Bg/exec';
