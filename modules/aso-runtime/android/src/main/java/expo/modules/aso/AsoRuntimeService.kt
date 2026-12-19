package expo.modules.aso

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat

/**
 * AsoRuntimeService — foreground service «Агент активен».
 *
 * Держит процесс живым, пока идёт ход агента: HTTP-поток, прочитанный ответ и
 * цепочка инструментов продолжаются, даже если приложение свёрнуто. Служба
 * нужна ровно на время работы: последняя снятая метка (keepAlive(false))
 * гасит её, уведомление исчезает, приложение спит.
 *
 * Почему этого мало и что добавлено:
 *  · START_STICKY — система перезапускает службу, если всё-таки убила процесс;
 *  · PARTIAL_WAKE_LOCK — не даёт уснуть CPU, пока идёт работа (Doze иначе
 *    замораживает сеть даже у foreground-службы);
 *  · onTaskRemoved — смахивание из «недавних» не должно обрывать ход;
 *  · stopWithTask=false в манифесте — служба переживает закрытие задачи.
 *
 * Требует в манифесте: FOREGROUND_SERVICE, FOREGROUND_SERVICE_DATA_SYNC,
 * WAKE_LOCK и объявление сервиса с foregroundServiceType="dataSync".
 */
class AsoRuntimeService : Service() {

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // START_STICKY поднимает службу заново в новом процессе, где JS уже нет
        // (процесс убили). Показывать в этот момент «Агент активен» — врать:
        // ход мёртв. Честно сообщаем и уходим, чтобы не висело уведомление.
        if (intent == null) {
            notifyInterrupted()
            stopSelf()
            return START_NOT_STICKY
        }
        createChannel()
        cancelServiceNotifications(keepCurrent = true)
        val notification = buildNotification()
        // startForeground НИКОГДА не должен ронять процесс: сервис нужен только
        // чтобы работу не убили в фоне. Если система отказывает (Android 14+:
        // нет permission для типа FGS; фон: ForegroundServiceStartNotAllowed) —
        // команды продолжают работать без сервиса.
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(NOTIF_ID, notification, android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            } else {
                startForeground(NOTIF_ID, notification)
            }
            running = true
            lastStartError = null
            acquireWakeLock()
        } catch (e: Exception) {
            lastStartError = e.toString()
            running = false
            Log.w("AsoRuntimeService", "startForeground не удался: $e")
            // Служба без foreground-статуса всё равно будет убита, а её
            // перезапуск даст цикл — гасим себя и живём без неё.
            stopSelf()
        }
        return START_STICKY
    }

    /**
     * Приложение смахнули из «недавних». Ход при этом ещё идёт — служба жива,
     * а значит работа не должна оборваться: поднимаем её заново, не давая
     * системе снять задачу вместе с процессом.
     */
    override fun onTaskRemoved(rootIntent: Intent?) {
        try {
            if (running) start(applicationContext)
        } catch (e: Exception) {
            Log.w("AsoRuntimeService", "onTaskRemoved: перезапуск не удался: $e")
        }
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        running = false
        releaseWakeLock()
        try {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } catch (_: Exception) {}
        cancelServiceNotifications(keepCurrent = false)
        super.onDestroy()
    }

    private fun acquireWakeLock() {
        try {
            if (wakeLock?.isHeld == true) return
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            val wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "aso:turn")
            wl.setReferenceCounted(false)
            // Без таймаута: ход может идти долго (инструменты, сборки). Снимается
            // ровно в onDestroy, то есть когда последняя метка работы ушла.
            wl.acquire()
            wakeLock = wl
            wakeHeld = true
        } catch (e: Exception) {
            wakeHeld = false
            Log.w("AsoRuntimeService", "wakelock не взят: $e")
        }
    }

    private fun releaseWakeLock() {
        try {
            wakeLock?.let { if (it.isHeld) it.release() }
        } catch (_: Exception) {
        }
        wakeLock = null
        wakeHeld = false
    }

    /** Процесс убили, а служба поднялась заново без JS: говорим правду. */
    private fun notifyInterrupted() {
        try {
            val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (Build.VERSION.SDK_INT >= 26) {
                mgr.createNotificationChannel(
                    NotificationChannel("aso_result", "Результат работы", NotificationManager.IMPORTANCE_DEFAULT)
                )
            }
            val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
            val pi = PendingIntent.getActivity(
                this, 1, launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val n = NotificationCompat.Builder(this, "aso_result")
                .setContentTitle("Работа прервана системой")
                .setContentText("Телефон остановил Aso в фоне. Откройте приложение — ход продолжится.")
                .setSmallIcon(R.drawable.aso_notif)
                .setContentIntent(pi)
                .setAutoCancel(true)
                .build()
            mgr.notify(43, n)
        } catch (e: Exception) {
            Log.w("AsoRuntimeService", "уведомление о прерывании не показать: $e")
        }
    }

    /** На некоторых прошивках после перезапуска службы остаётся старая копия
     *  уведомления с другим id. На старте гасим всё из канала, кроме текущего,
     *  на остановке — весь канал целиком. */
    private fun cancelServiceNotifications(keepCurrent: Boolean) {
        try {
            val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (Build.VERSION.SDK_INT >= 23) {
                for (n in mgr.activeNotifications) {
                    if (keepCurrent && n.id == NOTIF_ID) continue
                    val ch = if (Build.VERSION.SDK_INT >= 26) n.notification.channelId else null
                    if (ch == CHANNEL_ID) mgr.cancel(n.tag, n.id)
                }
            }
            if (!keepCurrent) mgr.cancel(NOTIF_ID)
        } catch (e: Exception) {
            Log.w("AsoRuntimeService", "cleanup notifications failed: $e")
        }
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val ch = NotificationChannel(CHANNEL_ID, "Агент Aso", NotificationManager.IMPORTANCE_LOW)
            mgr.createNotificationChannel(ch)
        }
    }

    private fun buildNotification(): Notification {
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
        val pi = PendingIntent.getActivity(
            this, 0, launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Агент Aso активен")
            .setContentText("Работаю над задачей — можно свернуть приложение")
            .setSmallIcon(R.drawable.aso_notif)
            .setContentIntent(pi)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .build()
    }

    companion object {
        const val CHANNEL_ID = "aso_agent"
        const val NOTIF_ID = 42

        /** Служба сейчас в foreground (для диагностики из JS). */
        @Volatile var running: Boolean = false

        /** Почему startForeground не удался в этой сборке (null — всё хорошо). */
        @Volatile var lastStartError: String? = null

        /** Держим ли CPU (PARTIAL_WAKE_LOCK). Если нет — система усыпит JS. */
        @Volatile var wakeHeld: Boolean = false

        private var wakeLock: PowerManager.WakeLock? = null

        fun start(ctx: Context) {
            // Сбой запуска сервиса (фоновый старт, ограничения вендора) не должен
            // ломать выполнение команд — ловим и продолжаем.
            try {
                val i = Intent(ctx, AsoRuntimeService::class.java)
                if (Build.VERSION.SDK_INT >= 26) {
                    ctx.startForegroundService(i)
                } else {
                    ctx.startService(i)
                }
            } catch (e: Exception) {
                lastStartError = e.toString()
                running = false
                Log.w("AsoRuntimeService", "start сервиса не удался: $e")
            }
        }

        fun stop(ctx: Context) {
            try {
                ctx.stopService(Intent(ctx, AsoRuntimeService::class.java))
            } catch (_: Exception) {
            }
        }
    }
}
