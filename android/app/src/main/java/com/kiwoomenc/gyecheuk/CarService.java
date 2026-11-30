package com.kiwoomenc.gyecheuk;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;

// 회사차 운행 서비스 (1.36). 직원용·Pro 두 앱에 모두 들어 있다(운전자는 어느 앱이든 쓴다. 사무실 화면만 Pro).
// [운행 시작]을 누른 동안만 위치를 읽는다. 이 클래스는 안드로이드가 자바로만 내주는 것(상시 서비스·위치 읽기·알림 띄우기·보내기)만 한다.
// 무엇을 언제 보낼지, 알림에 뭐라고 적을지, 다시 보낼지, 언제 끝낼지는 전부 Rust(rust-core/src/car.rs)가 정한다:
//   곧 도착(arrive) → 서버 /car → 사무실 화면 기기에 알림 · 위치(pos, 회사 5km 안에서만) · 자동 종료(end)
// 위치는 이 폰에 저장하지 않는다(화면에 보여 줄 '회사까지 거리'만 남긴다). 접속 코드는 메모리에만 둔다.
public class CarService extends Service implements LocationListener {

    private static final String CHANNEL = "kieum_car_trip";
    private static final int NOTE_ID = 7301;
    private static final int NET_TIMEOUT_MS = 10_000;
    private static final float NO_ACCURACY = 9_999f;       // 정확도를 모르는 위치는 Rust 가 버리게 한다

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable tooLong = () -> finish("timeout");
    private ExecutorService net;
    private LocationManager locations;
    private String code = "";
    private String url = "";
    private String user = "";
    private JSONObject office;
    private JSONObject state;    // car.rs 가 돌려준 상태. 이 서비스는 들여다보지 않고 그대로 되돌려 준다
    private boolean running;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || MainActivity.CAR_STOP.equals(intent.getAction())) {
            finish("manual");
            return START_NOT_STICKY;
        }
        if (running) return START_REDELIVER_INTENT;   // 이미 운행 중이면 그대로 둔다
        if (!showOngoing("위치를 찾는 중…")) {
            stopSelf();
            return START_NOT_STICKY;
        }
        code = text(intent, MainActivity.CAR_CODE);
        url = text(intent, MainActivity.CAR_URL);
        user = text(intent, MainActivity.CAR_USER);
        long gpsEveryMs;
        long maxTripMs;
        try {
            if (!RustCore.isLoaded()) throw new JSONException("Rust 코어 없음");
            JSONObject start = new JSONObject(RustCore.carStart(new JSONObject()
                .put("code", code)
                .put("url", url)
                .put("user", user)
                .put("lat", intent.getDoubleExtra(MainActivity.CAR_LAT, 0))
                .put("lng", intent.getDoubleExtra(MainActivity.CAR_LNG, 0))
                .put("radius", intent.getDoubleExtra(MainActivity.CAR_RADIUS, 0))
                .put("now", System.currentTimeMillis())
                .toString()));
            if (!start.optBoolean("ok")) throw new JSONException("시작할 수 없는 값");
            office = start.getJSONObject("office");
            state = start.getJSONObject("state");
            gpsEveryMs = start.getLong("gpsEveryMs");
            maxTripMs = start.getLong("maxTripMs");
        } catch (JSONException e) {
            finish("error");
            return START_NOT_STICKY;
        }
        net = Executors.newSingleThreadExecutor();
        locations = getSystemService(LocationManager.class);
        boolean listening = false;
        try {
            for (String provider : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER}) {
                if (locations.getAllProviders().contains(provider)) {
                    locations.requestLocationUpdates(provider, gpsEveryMs, 0f, this, Looper.getMainLooper());
                    listening = true;
                }
            }
        } catch (SecurityException e) {
            listening = false;   // 위치 권한이 꺼져 있다
        }
        if (!listening) {
            finish("no_location");
            return START_NOT_STICKY;
        }
        running = true;
        prefs().edit()
            .putBoolean(MainActivity.CAR_RUNNING, true)
            .putInt(MainActivity.CAR_DIST, -1)
            .putInt(MainActivity.CAR_ETA, 0)
            .putLong(MainActivity.CAR_AT, System.currentTimeMillis())
            .putString(MainActivity.CAR_WHY, "")
            .apply();
        main.postDelayed(tooLong, maxTripMs);
        return START_REDELIVER_INTENT;
    }

    @Override
    public void onLocationChanged(Location loc) {
        if (!running || loc == null) return;
        try {
            long now = System.currentTimeMillis();
            JSONObject fix = new JSONObject()
                .put("lat", loc.getLatitude())
                .put("lng", loc.getLongitude())
                .put("acc", loc.hasAccuracy() ? loc.getAccuracy() : NO_ACCURACY)
                .put("speed", loc.hasSpeed() ? loc.getSpeed() : 0f)
                .put("t", now);
            JSONObject out = new JSONObject(RustCore.carStep(new JSONObject().put("code", code).put("user", user).put("office", office).put("state", state).put("fix", fix).toString()));
            if (!out.optBoolean("ok")) return;
            state = out.getJSONObject("state");
            send(out.optJSONObject("send"));
            int dist = out.optInt("dist", -1);
            if (dist >= 0) prefs().edit().putInt(MainActivity.CAR_DIST, dist).putInt(MainActivity.CAR_ETA, out.optInt("eta")).putLong(MainActivity.CAR_AT, now).apply();
            String text = out.optString("note");
            if (!text.isEmpty()) getSystemService(NotificationManager.class).notify(NOTE_ID, note(text));
            String end = out.optString("end");
            if (!end.isEmpty()) finish(end);
        } catch (JSONException e) {
            // 이 위치 하나를 못 쓴 것뿐이다(값이 숫자가 아님 등). 다음 위치에서 다시 판단한다
        }
    }

    // 안드로이드 10 이하는 아래 세 개가 비어 있으면 위치를 끄는 순간 앱이 죽는다(AbstractMethodError)
    @Override
    public void onProviderEnabled(String provider) {
    }

    @Override
    public void onProviderDisabled(String provider) {
    }

    @Override
    public void onStatusChanged(String provider, int status, Bundle extras) {
    }

    @Override
    public void onDestroy() {
        main.removeCallbacks(tooLong);
        stopListening();
        if (running) {
            running = false;
            prefs().edit().putBoolean(MainActivity.CAR_RUNNING, false).putString(MainActivity.CAR_WHY, "killed").apply();
        }
        super.onDestroy();
    }

    // why: manual(직접 종료) · arrived(도착) · timeout(12시간) · denied(서버가 접속 코드를 거절) · no_location · error
    private void finish(String why) {
        main.removeCallbacks(tooLong);
        stopListening();
        if (running) {
            running = false;
            try {
                send(new JSONObject(RustCore.carFinish(new JSONObject().put("code", code).put("user", user).put("why", why).put("now", System.currentTimeMillis()).toString())).optJSONObject("send"));
            } catch (JSONException e) {
                // 운행 끝을 알리지 못했을 뿐이다. 사무실 화면은 2분 뒤 '새 신호 없음'으로 바뀐다
            }
        }
        prefs().edit()
            .putBoolean(MainActivity.CAR_RUNNING, false)
            .putString(MainActivity.CAR_WHY, why)
            .putLong(MainActivity.CAR_AT, System.currentTimeMillis())
            .apply();
        if (net != null) net.shutdown();   // 보내던 것(운행 끝)은 마저 보내고 닫는다
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    private void stopListening() {
        if (locations == null) return;
        try {
            locations.removeUpdates(this);
        } catch (SecurityException e) {
            // 위치 권한이 꺼졌으면 안드로이드가 이미 끊었다
        }
    }

    private boolean showOngoing(String text) {
        NotificationChannel ch = new NotificationChannel(CHANNEL, "회사차 운행 중", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("[운행 시작]을 누른 동안만 위치를 읽습니다. 여기서 [운행 종료]를 누르면 바로 멈춥니다");
        getSystemService(NotificationManager.class).createNotificationChannel(ch);
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTE_ID, note(text), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            else startForeground(NOTE_ID, note(text));
            return true;
        } catch (SecurityException | IllegalStateException e) {
            return false;   // 위치 권한이 꺼졌거나, 화면 밖에서 되살아나 시작이 막힌 경우
        }
    }

    private Notification note(String text) {
        PendingIntent open = PendingIntent.getActivity(this, 0,
            new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 1,
            new Intent(this, CarService.class).setAction(MainActivity.CAR_STOP), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_k)
            .setContentTitle("회사차 운행 중")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setContentIntent(open)
            .addAction(new Notification.Action.Builder((Icon) null, "운행 종료", stop).build())
            .build();
    }

    // Rust 가 정해 준 것({body, tries})을 서버로 보낸다. 답을 보고 다시 보낼지·운행을 끝낼지도 Rust 가 정한다(carAfterPost)
    private void send(JSONObject what) {
        if (what == null) return;
        final String body = what.optString("body");
        final int tries = what.optInt("tries", 1);
        try {
            net.execute(() -> {
                for (int attempt = 1; ; attempt++) {
                    long next = RustCore.carAfterPost(post(body), attempt, tries);
                    if (next < 0) {
                        main.post(() -> finish("denied"));
                        return;
                    }
                    if (next == 0) return;
                    try {
                        Thread.sleep(next);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        return;
                    }
                }
            });
        } catch (RejectedExecutionException e) {
            // 서비스가 닫히는 중이다. 보낼 것도 없다
        }
    }

    // 답의 상태 번호. 연결하지 못했으면 0
    private int post(String body) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url + "/car").openConnection();
            c.setRequestMethod("POST");
            c.setConnectTimeout(NET_TIMEOUT_MS);
            c.setReadTimeout(NET_TIMEOUT_MS);
            c.setDoOutput(true);
            c.setRequestProperty("content-type", "application/json");
            try (OutputStream out = c.getOutputStream()) {
                out.write(body.getBytes(StandardCharsets.UTF_8));
            }
            return c.getResponseCode();
        } catch (IOException e) {
            return 0;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(MainActivity.CAR_PREFS, MODE_PRIVATE);
    }

    private static String text(Intent intent, String key) {
        String v = intent.getStringExtra(key);
        return v == null ? "" : v;
    }
}
