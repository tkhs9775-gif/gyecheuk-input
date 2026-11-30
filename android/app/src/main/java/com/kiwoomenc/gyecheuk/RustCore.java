package com.kiwoomenc.gyecheuk;

public final class RustCore {
    private static boolean loaded = false;

    static {
        try {
            System.loadLibrary("gyecheuk_core");
            loaded = true;
        } catch (UnsatisfiedLinkError ignored) {
            loaded = false;
        }
    }

    private RustCore() {}

    public static boolean isLoaded() {
        return loaded;
    }

    public static native String ping();

    public static native String sanitizeFilename(String input);

    public static native byte[] decodeBase64(String input);

    public static native boolean looksLikePdf(byte[] data);

    public static native String sniffImageMime(byte[] data);

    public static native int sniffCadFormat(byte[] data);

    public static native long fnv1a64(byte[] data);

    // 알림 하나의 목적지 JSON {kind,date,ts,site,fileId} (rust-core/src/pushopen.rs)
    public static native String pushOpenJson(String kind, String date, String ts, String site, String fileId);

    // 회사차 도착 알림(rust-core/src/car.rs). 운행 서비스(CarService)는 아래 넷이 돌려준 대로만 움직인다
    // 시작: {code,url,user,lat,lng,radius,now} → {"ok","office","state","gpsEveryMs","maxTripMs"} (접속 코드가 없거나 https 가 아니면 ok:false)
    public static native String carStart(String input);

    // 위치마다: {code,user,office,state,fix:{lat,lng,acc,speed,t}} → {"ok","state","dist","eta","end","note"(상시 알림 글),"send":{body,tries}|null}
    public static native String carStep(String input);

    // 끝: {code,user,why,now} → {"send":{body,tries}|null}
    public static native String carFinish(String input);

    // 서버 답(상태 번호·몇 번째·몇 번까지)을 보고: -1 = 운행을 끝낸다 · 0 = 그만 보낸다 · 양수 = 그 ms 만큼 쉬고 다시 보낸다
    public static native long carAfterPost(int status, int attempt, int tries);
}
