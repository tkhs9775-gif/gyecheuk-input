package com.kiwoomenc.gyecheuk;

import android.content.Intent;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONObject;

import java.util.ArrayList;

// 1.39: 폰에 깔린 음성 인식 엔진(갤럭시 = 삼성 또는 구글, 안드로이드 표준 SpeechRecognizer)으로 받아쓴다.
// 서버로 소리를 보내지 않아 무료·빠르다. 받아쓴 글을 동그라미·값으로 푸는 일은 그대로 Rust(voice.rs)가 한다.
// 웹 화면(voice.js)에는 window.onPhoneStt(종류, 글, 번호)로 알린다:
//   ready(듣기 시작) · level(소리 크기 0~1) · busy(말 끝, 알아듣는 중) · result(받아쓴 글) · error(SpeechRecognizer.ERROR_* 번호)
final class PhoneStt {
    static final int ERROR_NO_PERMISSION = SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS;
    private static final long LEVEL_EVERY_MS = 100;   // 소리 크기는 이만큼에 한 번만 화면에 보낸다
    private static final long SILENCE_MS = 1100;      // 말한 뒤 이만큼 조용하면 끝(엔진이 무시할 수도 있다)

    private final MainActivity act;
    private final WebView web;
    private SpeechRecognizer rec;
    private long lastLevelAt;

    PhoneStt(MainActivity act, WebView web) {
        this.act = act;
        this.web = web;
    }

    // 웹 화면이 부르는 곳(AndroidStt). 자바스크립트 스레드에서 오므로 인식기는 화면 스레드에서 다룬다
    final class Bridge {
        @JavascriptInterface
        public boolean available() {
            return SpeechRecognizer.isRecognitionAvailable(act);
        }

        @JavascriptInterface
        public void start() {
            act.runOnUiThread(() -> {
                if (act.ensureMicForStt()) begin();
            });
        }

        // [말 끝] — 지금까지 들은 것으로 받아쓴다
        @JavascriptInterface
        public void stop() {
            act.runOnUiThread(() -> { if (rec != null) rec.stopListening(); });
        }

        // 창을 닫음 — 결과를 버린다
        @JavascriptInterface
        public void cancel() {
            act.runOnUiThread(PhoneStt.this::release);
        }
    }

    // 마이크 권한을 물은 뒤 MainActivity 가 부른다
    void onMicPermission(boolean granted) {
        if (granted) begin();
        else send("error", "", ERROR_NO_PERMISSION);
    }

    void release() {
        if (rec == null) return;
        rec.cancel();
        rec.destroy();
        rec = null;
    }

    private void begin() {
        release();
        try {
            rec = SpeechRecognizer.createSpeechRecognizer(act);
        } catch (RuntimeException e) {
            send("error", "", SpeechRecognizer.ERROR_CLIENT);
            return;
        }
        final SpeechRecognizer mine = rec;
        rec.setRecognitionListener(new RecognitionListener() {
            @Override public void onReadyForSpeech(Bundle b) { if (rec == mine) send("ready", "", 0); }
            @Override public void onBeginningOfSpeech() {}
            @Override public void onRmsChanged(float db) {
                long now = System.currentTimeMillis();
                if (rec != mine || now - lastLevelAt < LEVEL_EVERY_MS) return;
                lastLevelAt = now;
                // 엔진이 주는 값은 대략 -2~10 dB
                send("level", String.valueOf(Math.max(0f, Math.min(1f, (db + 2f) / 12f))), 0);
            }
            @Override public void onBufferReceived(byte[] buf) {}
            @Override public void onEndOfSpeech() { if (rec == mine) send("busy", "", 0); }
            @Override public void onError(int code) {
                if (rec != mine) return;
                release();
                send("error", "", code);
            }
            @Override public void onResults(Bundle b) {
                if (rec != mine) return;
                ArrayList<String> list = b == null ? null : b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                String text = list == null || list.isEmpty() || list.get(0) == null ? "" : list.get(0);
                release();
                send("result", text, 0);
            }
            @Override public void onPartialResults(Bundle b) {}
            @Override public void onEvent(int type, Bundle b) {}
        });
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ko-KR")
            .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
            .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, SILENCE_MS)
            .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, act.getPackageName());
        try {
            rec.startListening(i);
        } catch (RuntimeException e) {
            release();
            send("error", "", SpeechRecognizer.ERROR_CLIENT);
        }
    }

    private void send(String type, String text, int code) {
        String js = "window.onPhoneStt && window.onPhoneStt(" + JSONObject.quote(type) + "," + JSONObject.quote(text == null ? "" : text) + "," + code + ")";
        act.runOnUiThread(() -> web.evaluateJavascript(js, null));
    }
}
