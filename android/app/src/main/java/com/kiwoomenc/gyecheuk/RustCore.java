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

    // 회사차 도착 알림 판단(rust-core/src/car.rs). Pro 판의 운행 서비스(CarService)가 위치를 받을 때마다 부른다
    // 입력 {"office":{lat,lng,radius},"state":{…},"fix":{lat,lng,acc,speed,t}} → {"ok","state","dist","eta","arrive","pos","end"}
    public static native String carStep(String input);

    // {"gpsEveryMs","maxTripMs","defaultRadius"} — 서비스가 쓰는 숫자를 Rust 한 곳에만 둔다
    public static native String carLimits();
}
