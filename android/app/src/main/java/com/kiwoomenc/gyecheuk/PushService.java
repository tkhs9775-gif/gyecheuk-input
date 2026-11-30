package com.kiwoomenc.gyecheuk;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.widget.RemoteViews;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

import java.util.Map;

// 서버가 보낸 푸시(제목·문구·종류·날짜)를 받아 회사 앱다운 알림으로 띄운다. 앱이 꺼져 있어도 이 서비스가 깨어나 처리한다.
// 모양(1.32): 상태줄·머리줄 = 키움 K 로고, 본문 = 키움 카드(왼쪽 색 줄 · 종류 꼬리표 + 날짜 · 굵은 한 줄 · 오른쪽 K 타일,
// 메모는 빨간 보석, 펼치면 "눌러서 확인 ›"). 메모·이상보고 = 빨강, 그 밖 = 회사 파랑.
// 1.34(버전 그대로 교체): 접힌 카드의 줄 칸이 1.8초마다 내용 줄과 안내 줄을 위로 밀며 번갈아 보여 준다(알림창이 열려 있는 동안, ViewFlipper). 같은 종류는 한 묶음. 누르면 앱이 열리면서 그 날짜 창으로 간다(MainActivity EXTRA_OPEN).
public class PushService extends FirebaseMessagingService {

    static final String PREFS = "push";
    static final String KEY_TOKEN = "token";
    static final String EXTRA_OPEN = "push_open";   // {"kind":"memo","date":"2026-11-12"}

    private static final int BRAND_BLUE = Color.parseColor("#2B6FB3");
    private static final int ALERT_RED = Color.parseColor("#E5484D");
    private static final String SUB_TEXT = "현장 계측";

    // 종류 → 알림 채널(휴대폰 설정에서 종류별로 소리·진동을 따로 고를 수 있다)
    private static final String CH_MEMO = "kieum_memo";
    private static final String CH_SCHEDULE = "kieum_schedule";
    private static final String CH_INPUT = "input_alerts";   // 예전 채널 이름 그대로(이미 켠 설정 유지)
    // 1.36 회사차 곧 도착. 채널 소리는 만든 뒤 못 바꾸므로 소리를 바꾸면 ID 끝 번호도 올린다(옛 채널은 지운다)
    private static final String CH_CAR = "kieum_car_s1";
    private static final String CH_CAR_OLD = "kieum_car";    // 가지 빌드 시험판(기본 알람 소리)
    private static final int CAR_NOTE_ID = 7302;             // 한 칸만 쓴다(새 도착 알림이 앞의 것을 덮는다)

    @Override
    public void onNewToken(String token) {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_TOKEN, token).apply();
    }

    @Override
    public void onMessageReceived(RemoteMessage message) {
        Map<String, String> data = message.getData();
        String title = data.get("title");
        String body = data.get("body");
        if (title == null || body == null) return;
        String kind = value(data, "kind");
        if (kind.startsWith("car")) {
            // 1.36 회사차 도착 알림: 사무실 화면으로 지정한 Pro 기기만 받는다. 화면(web/car.js)이 읽어 가게 적어 두고,
            // 곧 도착(car)만 크게 알린다 — 위치(carpos)·운행 끝(carend)은 알림을 띄우지 않는다
            getSharedPreferences(MainActivity.CAR_PREFS, MODE_PRIVATE).edit()
                .putString(MainActivity.CAR_LAST, new org.json.JSONObject(data).toString()).apply();
            if ("car".equals(kind)) showCar(this, title, body);
            return;
        }
        show(this, title, body, kind, value(data, "date"), value(data, "ts"), value(data, "site"), value(data, "fileId"));
    }

    // 회사차 곧 도착: 앱에 넣은 고정 소리(res/raw/car_arrive, android/carsound 로 만듦)를 알람 음량으로 울린다
    private static void showCar(Context ctx, String title, String body) {
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        nm.deleteNotificationChannel(CH_CAR_OLD);
        NotificationChannel ch = new NotificationChannel(CH_CAR, "회사차 도착", NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("회사차가 회사 근처에 오면 크게 알려 줍니다(사무실 화면으로 지정한 기기만)");
        ch.setSound(android.net.Uri.parse("android.resource://" + ctx.getPackageName() + "/" + R.raw.car_arrive),
            new android.media.AudioAttributes.Builder()
                .setUsage(android.media.AudioAttributes.USAGE_ALARM)
                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build());
        ch.enableVibration(true);
        ch.setVibrationPattern(new long[]{0, 400, 200, 400, 200, 400});
        nm.createNotificationChannel(ch);
        Intent intent = new Intent(ctx, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(EXTRA_OPEN, "{\"kind\":\"car\"}");
        PendingIntent tap = PendingIntent.getActivity(ctx, CAR_NOTE_ID, intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        nm.notify(CAR_NOTE_ID, new Notification.Builder(ctx, CH_CAR)
            .setSmallIcon(R.drawable.ic_stat_k)
            .setColor(BRAND_BLUE)
            .setContentTitle(title)
            .setContentText(body)
            .setCategory(Notification.CATEGORY_ALARM)
            .setShowWhen(true)
            .setWhen(System.currentTimeMillis())
            .setContentIntent(tap)
            .setAutoCancel(true)
            .build());
    }

    private static String value(Map<String, String> data, String key) {
        String v = data.get(key);
        return v == null ? "" : v;
    }

    private static void ensureChannels(NotificationManager nm) {
        NotificationChannel memo = new NotificationChannel(CH_MEMO, "상황 메모·이상보고", NotificationManager.IMPORTANCE_HIGH);
        memo.setDescription("누가 상황 메모나 이상보고를 남기면 바로 알려 줍니다");
        memo.enableLights(true);
        memo.setLightColor(ALERT_RED);
        memo.enableVibration(true);
        memo.setVibrationPattern(new long[]{0, 220, 120, 220});
        NotificationChannel schedule = new NotificationChannel(CH_SCHEDULE, "일정", NotificationManager.IMPORTANCE_HIGH);
        schedule.setDescription("일정이 새로 들어오거나 바뀌면 알려 줍니다");
        schedule.enableLights(true);
        schedule.setLightColor(BRAND_BLUE);
        NotificationChannel input = new NotificationChannel(CH_INPUT, "계측 입력·사진·명함", NotificationManager.IMPORTANCE_DEFAULT);
        input.setDescription("다른 직원의 계측값·사진·측량파일·명함 저장");
        nm.createNotificationChannel(memo);
        nm.createNotificationChannel(schedule);
        nm.createNotificationChannel(input);
    }

    static void show(Context ctx, String title, String body, String kind, String date) {
        show(ctx, title, body, kind, date, "", "", "");
    }

    // ts·site·fileId: 이 알림이 가리키는 곳(중계 서버가 함께 보낸다). 알림마다 따로 담아, 앱이 켜져 있을 때 다른 알림을 눌러도 그 곳으로 간다
    static void show(Context ctx, String title, String body, String kind, String date, String ts, String site, String fileId) {
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        ensureChannels(nm);
        boolean alert = "memo".equals(kind) || "issue".equals(kind);
        String channel = alert ? CH_MEMO : "schedule".equals(kind) ? CH_SCHEDULE : CH_INPUT;
        int color = alert ? ALERT_RED : BRAND_BLUE;
        String group = "kieum_" + (kind.isEmpty() ? "input" : kind);
        int id = (int) (System.currentTimeMillis() & 0x7fffffff);   // 번호가 달라야 알림이 서로 덮어쓰지 않고 쌓인다

        String open = RustCore.isLoaded()
            ? RustCore.pushOpenJson(kind, date, ts, site, fileId)
            : "{\"kind\":\"" + kind.replaceAll("[^a-z]", "") + "\",\"date\":\"" + date.replaceAll("[^0-9-]", "") + "\"}";
        Intent intent = new Intent(ctx, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(EXTRA_OPEN, open);
        PendingIntent tap = PendingIntent.getActivity(ctx, id, intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        String[] tp = title.split(" · ", 2);
        String chip = tp[0].trim();
        String sub = tp.length > 1 ? tp[1].trim() : "";
        String line = body.replace(" · 눌러서 확인해 주세요", "").trim();
        String meta = alert ? "내용은 앱에서 확인 · 확인 기록이 남습니다" : "";
        Notification.Builder b = new Notification.Builder(ctx, channel)
            .setSmallIcon(R.drawable.ic_stat_k)
            .setColor(color)
            .setSubText(SUB_TEXT)
            .setContentTitle(title)
            .setContentText(line)   // 카드를 못 그리는 화면(시계·차량 등)은 이 글자로 보인다
            .setCustomContentView(card(ctx, R.layout.notif_card, alert, chip, sub, line, meta))
            .setCustomBigContentView(card(ctx, R.layout.notif_card_big, alert, chip, sub, line, meta))
            .setStyle(new Notification.DecoratedCustomViewStyle())
            .setCategory(alert ? Notification.CATEGORY_MESSAGE : "schedule".equals(kind) ? Notification.CATEGORY_EVENT : Notification.CATEGORY_STATUS)
            .setShowWhen(true)
            .setWhen(System.currentTimeMillis())
            .setGroup(group)
            .setContentIntent(tap)
            .setAutoCancel(true);
        nm.notify(id, b.build());

        // 같은 종류가 여러 건 쌓이면 한 묶음으로 접힌다(1건일 때는 안드로이드가 묶음을 숨긴다)
        Notification summary = new Notification.Builder(ctx, channel)
            .setSmallIcon(R.drawable.ic_stat_k)
            .setColor(color)
            .setSubText(alert ? "상황 메모·이상보고" : "schedule".equals(kind) ? "일정" : SUB_TEXT)
            .setStyle(new Notification.InboxStyle().setSummaryText("키움이엔씨"))
            .setGroup(group)
            .setGroupSummary(true)
            .setAutoCancel(true)
            .build();
        nm.notify(group.hashCode(), summary);
    }

    // 키움 알림 카드 한 장(접힌/펼친 모습 공용). 펼친 모습에만 있는 칸(n_meta·n_cta)은 그 틀에서만 채운다
    static RemoteViews card(Context ctx, int layout, boolean alert, String chip, String sub, String line, String meta) {
        RemoteViews v = new RemoteViews(ctx.getPackageName(), layout);
        v.setInt(R.id.n_bar, "setBackgroundResource", alert ? R.drawable.notif_bar_red : R.drawable.notif_bar_blue);
        v.setTextViewText(R.id.n_chip, chip);
        v.setTextColor(R.id.n_chip, alert ? ALERT_RED : BRAND_BLUE);
        v.setInt(R.id.n_chip, "setBackgroundResource", alert ? R.drawable.notif_chip_red : R.drawable.notif_chip_blue);
        v.setTextViewText(R.id.n_date, sub);
        v.setTextViewText(R.id.n_line, line);
        v.setImageViewResource(R.id.n_badge, alert ? R.drawable.notif_gem : R.drawable.notif_dot);
        // 접힌 모습만: 내용 줄(n_line)과 안내 줄(n_line2)이 ViewFlipper(n_flip)에서 1.8초마다 번갈아 나온다
        if (layout == R.layout.notif_card) {
            v.setTextViewText(R.id.n_line2, meta.isEmpty() ? "눌러서 확인해 주세요" : meta);
        }
        if (layout == R.layout.notif_card_big) {
            v.setTextViewText(R.id.n_meta, meta);
            v.setInt(R.id.n_cta, "setBackgroundResource", alert ? R.drawable.notif_cta_red : R.drawable.notif_cta_blue);
        }
        return v;
    }
}
