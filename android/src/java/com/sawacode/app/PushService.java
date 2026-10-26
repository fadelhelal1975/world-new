package com.sawacode.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Build;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

/**
 * Wake-up messages from the hub (data only, no content: the hub never sees plaintext). The phone shows a notification;
 * opening it starts the app, which connects to /presence and receives the pending call or the offline messages there.
 */
public class PushService extends FirebaseMessagingService {
    static final String PREFS = "push";
    static final String CH_CALL = "sawa_call_wake";
    static final String CH_MSG = "sawa_msg_wake";

    static void fetchToken(final Context ctx) {
        try {
            com.google.firebase.messaging.FirebaseMessaging.getInstance().getToken().addOnSuccessListener(new com.google.android.gms.tasks.OnSuccessListener<String>() {
                public void onSuccess(String t) { ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("token", t).apply(); }
            });
        } catch (Throwable ignored) { } // a push problem must never take the app down
    }

    @Override
    public void onNewToken(String token) {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString("token", token).apply();
    }

    @Override
    public void onMessageReceived(RemoteMessage m) {
        if (MainActivity.visible) return; // the open app already has its presence socket
        boolean call = "call".equals(m.getData().get("kind"));
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        String ch = call ? CH_CALL : CH_MSG;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel c = new NotificationChannel(ch, call ? "مكالمة واردة" : "رسائل جديدة", NotificationManager.IMPORTANCE_HIGH);
            if (call) {
                c.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                        new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build());
                c.setVibrationPattern(new long[]{0, 600, 400, 600, 400, 600});
            }
            nm.createNotificationChannel(c);
        }
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, call ? 1 : 2, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, ch) : new Notification.Builder(this);
        b.setSmallIcon(call ? android.R.drawable.ic_menu_call : android.R.drawable.stat_notify_chat)
         .setContentTitle("sawa")
         .setContentText(call ? "مكالمة واردة — اضغط للرد" : "لديك رسالة جديدة")
         .setContentIntent(pi)
         .setAutoCancel(true)
         .setPriority(Notification.PRIORITY_HIGH)
         .setCategory(call ? Notification.CATEGORY_CALL : Notification.CATEGORY_MESSAGE);
        if (call) {
            b.setFullScreenIntent(pi, true).setTimeoutAfter(40000);
            if (Build.VERSION.SDK_INT < 26) b.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE));
        }
        nm.notify(call ? 101 : 102, b.build());
    }
}
