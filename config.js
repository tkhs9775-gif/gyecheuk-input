// 알림 중계 서버(Cloudflare Worker) 주소. 배포한 뒤 채운다. 비워 두면 알림 기능은 꺼진 채로 앱이 그대로 동작한다.
const PUSH_URL = 'https://gyecheuk-push.gyecheuk-push.workers.dev';
// 접속 코드가 없으면 아무 데이터도 읽거나 쓸 수 없으므로 이 주소는 공개돼도 됩니다.
// 직원 폰에 깔린 앱(APK)이 이 판 번호보다 낮으면 정보 탭에 새 앱 설치 안내를 띄운다. 새 APK를 배포할 때 android/app/build.gradle의 versionCode와 같이 올린다
// (2026-11-30) 1.35 = 도면 음성 입력용 마이크 권한. 사용자 지시로 설치 안내를 켰다 — 1.34 이하 앱에는 정보 탭 안내와 시작 띠가 뜨고, 🎤 버튼은 1.35 를 깔아야 보인다
// (2026-11-30 오후) 1.36(회사차 알림)을 사용자 지시로 통째로 뺐다. APK 는 1.37(= 1.35 와 같은 기능, 1.36 을 깐 폰도 덮어 설치되게 번호만 올림).
// 1.35 를 쓰는 직원에게 또 설치 안내가 뜨지 않게 이 값은 35 로 둔다
const LATEST_APK = 35;
// 같은 판 번호 안에서 APK 를 다시 만들었을 때 올리는 빌드 번호(안드로이드 MainActivity AppBridge.build() 와 같이 올린다). 번호 없는 옛 1.34 앱에는 정보 탭에 새 앱 안내가 뜬다
// 1: 첫 1.34(사선 빛 알림)  2: 알림을 두 줄 번갈아 전환으로 교체
const LATEST_APK_BUILD = 2;
// 자주 여는 목록(설정·도면 목록·CAD 목록)을 위 중계 서버가 기억했다 바로 주게 한다. 중계 서버에 읽기 캐시를 배포한 뒤 true. false면 예전처럼 구글 서버로만 간다
const READ_CACHE = true;
const API_URL ='https://script.google.com/macros/s/AKfycbyBN3orbfqcmmava2HkYEks2c4bm2Xs46a6bJ2hk9jjPtrdiObksxYxLfdywgQCdKr1Bg/exec';
