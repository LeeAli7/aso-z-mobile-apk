package expo.modules.aso

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Environment
import android.system.Os
import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.GlobalScope
import kotlinx.coroutines.launch
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.zip.ZipInputStream

/**
 * AsoRuntimeModule — встроенный Linux-рантайм (Termux bootstrap внутри приложения).
 *
 * Концепция (см. embedded_termux_bootstrap.md):
 *  - Одно хранилище: `files/data/usr` = $PREFIX, `files/data/home` = $HOME, всё внутри
 *    приватной директории приложения — никакого внешнего Termux, никакого SAF.
 *  - Shell-сессия = обычный дочерний процесс нашего приложения (ProcessBuilder)
 *    с прямым pipe stdout. Без Intent-очередей.
 *  - apt настроен на официальный репозиторий Termux (packages.termux.dev) — конфиг
 *    идёт в составе bootstrap-архива.
 *
 * Bootstrap-архивы: assets/bootstrap-<abi>.zip (распаковываются при первом запуске).
 *
 * Лицензия: использует компоненты проекта Termux (GPLv3) — см. раздел «О приложении».
 */
class AsoRuntimeModule : Module() {

    private val tag = "AsoRuntime"

    /** Канал уведомлений «работа закончена» (отдельный от службы «Агент активен»). */
    private val CHANNEL_DONE = "aso_done"

    private val sessions = ConcurrentHashMap<Int, Process>()
    @Volatile private var sessionSeq = 0

    // ── Пути (единое хранилище внутри приложения) ────────────────────────────

    private fun context(): Context =
        appContext.reactContext ?: throw IllegalStateException("reactContext is null")

    private fun dataRoot(): File = File(context().filesDir, "data")

    private fun prefixDir(): File = File(dataRoot(), "usr")

    private fun homeDir(): File = File(dataRoot(), "home")

    // ── proot: полноценный Linux (Alpine rootfs) как рабочая среда агента ──
    // proot-бинарник статический (не зависит от SELinux-исполняемости app-data),
    // rootfs содержит bash, python3, pip, git, apk — «python не может юзать» уходит.
    private fun prootDir(): File = File(dataRoot(), "proot")

    private fun prootBin(): File = File(prootDir(), "proot")

    private fun rootfsDir(): File = File(dataRoot(), "proot/rootfs")

    private fun bootstrapMarker(): File = File(dataRoot(), ".bootstrap-done")

    /** Версия встроенной среды. Меняется при любом изменении формата bootstrap/rootfs —
     *  если у пользователя маркер с другой версией, среда переустанавливается целиком
     *  (чинит «поставил новый APK поверх старого, а старые битые файлы остались»). */
    private fun envVersion(): String = "2.5.17"

    private fun writeEnvDiag(text: String) {
        try {
            val f = File(dataRoot(), "env-diag.txt")
            f.parentFile?.mkdirs()
            f.writeText(text)
        } catch (_: Exception) {}
    }

    /** Путь к LD_PRELOAD-мапперу путей (Termux-style, см. cpp/pathmap.c). */
    private fun pathmapSo(): File = File(prefixDir(), "lib/libaso-pathmap.so")

    private fun abi(): String =
        (Build.SUPPORTED_ABIS.firstOrNull() ?: "arm64-v8a")

    /**
     * Каталог для временных файлов проot (v2.5.17). Android в песочнице приложения
     * НЕ имеет /tmp — а без него проot падает: «can't create temporary directory /
     * can't create glue rootfs» (PROOT_TMP_DIR). Возвращаем реальный каталог
     * приложения (создаётся при необходимости); проot пишет туда свои временные
     * файлы для glue-rootfs и биндингов.
     */
    private fun prootTmpDir(): String {
        val d = File(dataRoot(), "proot-tmp")
        try { d.mkdirs() } catch (_: Exception) {}
        return d.absolutePath
    }

    private fun bootstrapAssetName(): String = when {
        abi() == "arm64-v8a" -> "bootstrap-aarch64.zip"
        abi() == "armeabi-v7a" || abi().startsWith("arm") -> "bootstrap-arm.zip"
        // x86_64 (эмулятор) — arm64-архив НЕЛЬЗЯ: ELF другой архитектуры -> exec 126.
        abi().contains("x86_64") -> "bootstrap-x86_64.zip"
        else -> "bootstrap-aarch64.zip"
    }

    private fun prootAssetName(): String = when {
        abi() == "arm64-v8a" -> "proot-aarch64-static"
        abi() == "armeabi-v7a" || abi().startsWith("arm") -> "proot-arm-static"
        abi().contains("x86_64") -> "proot-x86_64-static"
        else -> "proot-aarch64-static"
    }

    private fun rootfsAssetName(): String = when {
        abi() == "arm64-v8a" -> "rootfs-aarch64.zip"
        abi() == "armeabi-v7a" || abi().startsWith("arm") -> "rootfs-armv7.zip"
        abi().contains("x86_64") -> "rootfs-x86_64.zip"
        else -> "rootfs-aarch64.zip"
    }

    // ── Module definition ─────────────────────────────────────────────────────

    override fun definition() = ModuleDefinition {
        Name("AsoRuntime")

        Events("onOutput", "onExit", "onApprovalDecision")

        // Решение из кнопки уведомления приходит событием: JS-таймеры в фоне
        // React Native приостанавливает, поэтому опрос takeApprovalDecision
        // не срабатывает, пока приложение свёрнуто.
        OnCreate {
            AsoApprovalReceiver.onDecision = { id, decision ->
                try {
                    sendEvent("onApprovalDecision", mapOf("id" to id, "decision" to decision))
                } catch (e: Exception) {
                    Log.w(tag, "approval event failed: $e")
                }
            }
        }
        OnDestroy {
            AsoApprovalReceiver.onDecision = null
        }

        AsyncFunction("isInstalled") { promise: expo.modules.kotlin.Promise ->
            // ВАЖНО (v2.5.16): установлено = маркер ЕСТЬ И версия СОВПАДАЕТ.
            // Раньше проверялось только exists() — при апдейте APK (envVersion
            // сменился) installBootstrap() не вызывался, среда оставалась старой
            // с битыми симлинками, и все фиксы не применялись к распакованным
            // файлам. Теперь ensureRuntime() увидит старую версию → вызовет
            // installBootstrap() → тот переустановит среду целиком.
            val marker = bootstrapMarker()
            val verOk = marker.exists() && try {
                marker.readText().trim() == envVersion()
            } catch (_: Exception) { false }
            promise.resolve(verOk)
        }

        AsyncFunction("install") { promise: expo.modules.kotlin.Promise ->
            GlobalScope.launch(Dispatchers.IO) {
                try {
                    installBootstrap()
                    promise.resolve(mapOf("ok" to true, "prefix" to prefixDir().absolutePath))
                } catch (e: Exception) {
                    Log.e(tag, "bootstrap install failed", e)
                    promise.resolve(mapOf("ok" to false, "error" to (e.message ?: "$e")))
                }
            }
        }

        AsyncFunction("exec") { cmd: String, cwd: String?, promise: expo.modules.kotlin.Promise ->
            try {
                require(bootstrapMarker().exists()) { "bootstrap not installed" }
                val proc = startProcess(cmd, cwd)
                val id = ++sessionSeq
                sessions[id] = proc
                streamOutput(id, proc)
                promise.resolve(mapOf("sessionId" to id, "pid" to safePid(proc)))
            } catch (e: Exception) {
                promise.resolve(mapOf("sessionId" to -1, "pid" to 0, "error" to "$e"))
            }
        }

        AsyncFunction("kill") { sessionId: Int, promise: expo.modules.kotlin.Promise ->
            val proc = sessions.remove(sessionId)
            if (proc != null) {
                proc.destroy()
                promise.resolve(true)
            } else promise.resolve(false)
        }

        // execCapture — команда одним вызовом: запуск + сбор вывода + ожидание завершения.
        // Без событий: JS не может потерять onExit (гонка) — результат приходит в promise.
        AsyncFunction("execCapture") { cmd: String, cwd: String?, timeoutMs: Double?, promise: expo.modules.kotlin.Promise ->
            GlobalScope.launch(Dispatchers.IO) {
                try {
                    require(bootstrapMarker().exists()) { "bootstrap not installed" }
                    val proc = startProcess(cmd, cwd)
                    val sb = StringBuilder()
                    // Вывод читаем в отдельном потоке: иначе длинный процесс,
                    // который ничего не печатает (сервер), блокировал чтение
                    // и promise висел вечно — приложение «думало», что команда
                    // ещё идёт, и падало по таймауту сети.
                    val readerThread = Thread {
                        try {
                            val reader = proc.inputStream.bufferedReader()
                            val buf = CharArray(4096)
                            while (true) {
                                val n = reader.read(buf)
                                if (n <= 0) break
                                synchronized(sb) {
                                    if (sb.length < 64 * 1024) {
                                        sb.append(buf, 0, n)
                                        if (sb.length > 64 * 1024) {
                                            sb.setLength(64 * 1024)
                                            sb.append("\n[вывод обрезан: >64 КБ]\n")
                                        }
                                    }
                                }
                            }
                        } catch (_: Exception) {
                        }
                    }
                    readerThread.isDaemon = true
                    readerThread.start()

                    val limitMs = if (timeoutMs != null && timeoutMs > 0) timeoutMs.toLong() else 120_000L
                    val finished = proc.waitFor(limitMs, java.util.concurrent.TimeUnit.MILLISECONDS)
                    val out = synchronized(sb) { sb.toString() }
                    if (!finished) {
                        // Долгий процесс: не убиваем молча — сообщаем честно.
                        // Серверы/демоны должны запускаться в фоне (startCommand).
                        try { proc.destroy() } catch (_: Exception) {}
                        if (proc.isAlive) { try { proc.destroyForcibly() } catch (_: Exception) {} }
                        Log.w(tag, "exec timeout ${limitMs}ms cmd=$cmd")
                        promise.resolve(
                            mapOf(
                                "ok" to false,
                                "output" to out,
                                "code" to -2,
                                "timedOut" to true,
                                "error" to "команда не завершилась за ${limitMs / 1000} с — похоже, это долгий процесс (сервер/демон). Запускай такие в фоне: run_command с background=true.",
                            )
                        )
                        return@launch
                    }
                    val code = proc.exitValue()
                    if (code != 0) {
                        Log.w(tag, "exec exit=$code cmd=$cmd out=${out.trim().takeLast(300)}")
                    }
                    promise.resolve(
                        if (code == 0) mapOf("ok" to true, "output" to out, "code" to code)
                        else mapOf(
                            "ok" to false, "output" to out, "code" to code,
                            "error" to ("exit $code" + if (out.isNotBlank()) ": " + out.trim().takeLast(300) else ""),
                        )
                    )
                } catch (e: Exception) {
                    promise.resolve(mapOf("ok" to false, "output" to "", "code" to -1, "error" to "$e"))
                }
            }
        }

        // Доступ «Все файлы» (MANAGE_EXTERNAL_STORAGE, Android 11+).
        // Приложение может писать в хранилище только после того, как пользователь
        // выдал разрешение в системных настройках. Проверка честная: без диалогов.
        AsyncFunction("hasStorageAccess") { promise: expo.modules.kotlin.Promise ->
            try {
                val ctx = context()
                val ok = if (Build.VERSION.SDK_INT >= 30) {
                    Environment.isExternalStorageManager()
                } else {
                    ctx.checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE) ==
                        android.content.pm.PackageManager.PERMISSION_GRANTED
                }
                promise.resolve(ok)
            } catch (e: Exception) {
                promise.resolve(false)
            }
        }

        // Открывает системный экран разрешения «Все файлы» (Android 11+).
        AsyncFunction("openStorageSettings") { promise: expo.modules.kotlin.Promise ->
            try {
                val ctx = context()
                if (Build.VERSION.SDK_INT >= 30 && !Environment.isExternalStorageManager()) {
                    val intent = android.content.Intent(
                        android.provider.Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                    )
                    intent.data = android.net.Uri.parse("package:${ctx.packageName}")
                    intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                    ctx.startActivity(intent)
                }
                promise.resolve(true)
            } catch (e: Exception) {
                promise.resolve(false)
            }
        }

        // Открывает список «Оптимизация батареи» (Android 6+).
        // ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS НЕ требует permission
        // REQUEST_IGNORE_BATTERY_OPTIMIZATIONS в манифесте (в отличие от
        // ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS) — просто показывает
        // системный список приложений, где пользователь выбирает Aso-z.
        AsyncFunction("openBatterySettings") { promise: expo.modules.kotlin.Promise ->
            try {
                val ctx = context()
                val intent = android.content.Intent(
                    android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS,
                )
                intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                ctx.startActivity(intent)
                promise.resolve(true)
            } catch (e: Exception) {
                promise.resolve(false)
            }
        }

        // Открывает системные настройки уведомлений приложения (Android 8+).
        AsyncFunction("openNotificationSettings") { promise: expo.modules.kotlin.Promise ->
            try {
                val ctx = context()
                val intent = android.content.Intent(
                    android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS,
                )
                intent.putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, ctx.packageName)
                intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                ctx.startActivity(intent)
                promise.resolve(true)
            } catch (e: Exception) {
                promise.resolve(false)
            }
        }

        // Переустановка среды: сброс маркера .bootstrap-done + остановка сервиса.
        // При следующей команде bootstrap распакуется ЗАНОВО (chmod, symlinks, shebang,
        // probe) — чинит среды, оставшиеся от старых APK с битыми файлами.
        AsyncFunction("resetBootstrap") { promise: expo.modules.kotlin.Promise ->
            try {
                bootstrapMarker().delete()
                bootstrapMarker().parentFile?.listFiles()?.forEach { f ->
                    if (f.name != ".bootstrap-done") f.deleteRecursively()
                }
                AsoRuntimeService.stop(context())
                promise.resolve(true)
            } catch (e: Exception) {
                promise.resolve(false)
            }
        }

        // Держать процесс живым, пока агент работает (уведомление «Агент Aso активен»).
        // Ставится на время хода и снимается, когда ход закончился: idle-приложение
        // Android может усыплять, работающее — нет.
        Function("keepAlive") { on: Boolean ->
            val ctx = context()
            if (on) AsoRuntimeService.start(ctx) else AsoRuntimeService.stop(ctx)
            true
        }

        // Состояние foreground-службы: работает ли и почему не поднялась.
        // Нужно для диагностики «почему ход умер в фоне» без logcat.
        Function("serviceState") {
            mapOf(
                "running" to AsoRuntimeService.running,
                "error" to (AsoRuntimeService.lastStartError ?: ""),
                "wakelock" to AsoRuntimeService.wakeHeld,
            )
        }

        // Освобождено ли приложение от оптимизации батареи. Если нет — система
        // (и особенно вендорские прошивки) убивает процесс даже с FGS.
        AsyncFunction("isIgnoringBatteryOptimizations") { promise: expo.modules.kotlin.Promise ->
            try {
                val ctx = context()
                if (Build.VERSION.SDK_INT >= 23) {
                    val pm = ctx.getSystemService(Context.POWER_SERVICE) as android.os.PowerManager
                    promise.resolve(pm.isIgnoringBatteryOptimizations(ctx.packageName))
                } else {
                    promise.resolve(true)
                }
            } catch (e: Exception) {
                promise.resolve(false)
            }
        }

        // Системный диалог «Разрешить работу в фоне». Показывается один раз
        // (флаг в AsyncStorage на стороне JS) — после него Android не усыпляет
        // процесс, а вендорские прошивки реже его убивают.
        AsyncFunction("requestIgnoreBatteryOptimizations") { promise: expo.modules.kotlin.Promise ->
            try {
                val ctx = context()
                if (Build.VERSION.SDK_INT < 23) {
                    promise.resolve(true)
                } else {
                    val pm = ctx.getSystemService(Context.POWER_SERVICE) as android.os.PowerManager
                    if (pm.isIgnoringBatteryOptimizations(ctx.packageName)) {
                        promise.resolve(true)
                    } else {
                        val intent = Intent(
                            android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                        )
                        intent.data = android.net.Uri.parse("package:" + ctx.packageName)
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        ctx.startActivity(intent)
                        promise.resolve(true)
                    }
                }
            } catch (e: Exception) {
                Log.w(tag, "запрос исключения из батарейной оптимизации не удался: $e")
                promise.resolve(false)
            }
        }

        // Почему умер ПРОШЛЫЙ процесс: Android хранит историю выходов (API 30+).
        // reason: 0 unknown, 1 exit self, 2 signaled, 3 low memory, 4 crash,
        // 5 ANR, 6 initialization failure, 7 permission change, 8 excessive
        // resource, 9 user requested, 10 user stopped, 11 dependency died…
        // Нужен, чтобы не гадать: «убила система / не хватило памяти / краш».
        AsyncFunction("lastExitReasons") { promise: expo.modules.kotlin.Promise ->
            try {
                val ctx = context()
                if (Build.VERSION.SDK_INT < 30) {
                    promise.resolve(emptyList<Map<String, Any>>())
                } else {
                    val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as android.app.ActivityManager
                    val list = am.getHistoricalProcessExitReasons(ctx.packageName, 0, 5)
                    promise.resolve(
                        list.map { info ->
                            mapOf(
                                "when" to info.timestamp,
                                "reason" to info.reason,
                                "description" to (info.description ?: ""),
                                "importance" to info.importance,
                                "status" to info.status,
                            )
                        },
                    )
                }
            } catch (e: Exception) {
                Log.w(tag, "история выходов недоступна: $e")
                promise.resolve(emptyList<Map<String, Any>>())
            }
        }

        // Системное уведомление «работа закончена» / «сбой».
        // Нужно, когда пользователь свернул приложение: иначе о результате он
        // узнаёт, только открыв Aso. Отдельный канал (IMPORTANCE_HIGH) — чтобы
        // было всплывающее уведомление, а не тихая строка в шторке.
        Function("notify") { title: String, body: String, notifyTag: String? ->
            try {
                val ctx = context()
                if (Build.VERSION.SDK_INT >= 33 &&
                    ctx.checkSelfPermission("android.permission.POST_NOTIFICATIONS") !=
                    android.content.pm.PackageManager.PERMISSION_GRANTED
                ) {
                    Log.w(tag, "notify: нет разрешения POST_NOTIFICATIONS")
                    return@Function false
                }
                val mgr = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as android.app.NotificationManager
                if (Build.VERSION.SDK_INT >= 26) {
                    val ch = android.app.NotificationChannel(
                        CHANNEL_DONE, "Завершение работы", android.app.NotificationManager.IMPORTANCE_HIGH,
                    )
                    ch.description = "Агент закончил задачу или столкнулся с ошибкой"
                    ch.enableVibration(true)
                    mgr.createNotificationChannel(ch)
                }
                val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)
                val pi = android.app.PendingIntent.getActivity(
                    ctx, 0, launch,
                    android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_IMMUTABLE,
                )
                val n = androidx.core.app.NotificationCompat.Builder(ctx, CHANNEL_DONE)
                    .setSmallIcon(R.drawable.aso_notif)
                    .setContentTitle(mdRich(title))
                    .setContentText(mdRich(body))
                    .setStyle(androidx.core.app.NotificationCompat.BigTextStyle().bigText(mdRich(body)))
                    .setContentIntent(pi)
                    .setAutoCancel(true)
                    .setPriority(androidx.core.app.NotificationCompat.PRIORITY_HIGH)
                    .build()
                mgr.notify((notifyTag ?: "aso_done").hashCode(), n)
                true
            } catch (e: Exception) {
                Log.w(tag, "notify failed: $e")
                false
            }
        }

        // Убрать уведомление «работа закончена» (например, пользователь открыл чат).
        Function("cancelNotify") { notifyTag: String? ->
            try {
                val mgr = context().getSystemService(Context.NOTIFICATION_SERVICE) as android.app.NotificationManager
                mgr.cancel((notifyTag ?: "aso_done").hashCode())
                true
            } catch (_: Exception) { false }
        }

        // Системное уведомление с кнопками подтверждения, когда пользователь
        // вне приложения или активна другая сессия. Кнопки — BroadcastReceiver,
        // поэтому решение доходит даже без JS; JS забирает его опросом.
        Function("notifyApproval") { title: String, body: String, approvalId: String, allowLabel: String, denyLabel: String ->
            try {
                val ctx = context()
                if (Build.VERSION.SDK_INT >= 33 &&
                    ctx.checkSelfPermission("android.permission.POST_NOTIFICATIONS") !=
                    android.content.pm.PackageManager.PERMISSION_GRANTED
                ) {
                    Log.w(tag, "notifyApproval: нет разрешения POST_NOTIFICATIONS")
                    return@Function false
                }
                val mgr = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as android.app.NotificationManager
                if (Build.VERSION.SDK_INT >= 26) {
                    val ch = android.app.NotificationChannel(
                        "aso_approval", "Подтверждения инструментов", android.app.NotificationManager.IMPORTANCE_HIGH,
                    )
                    ch.description = "Запрос разрешения выполнить инструмент"
                    ch.enableVibration(true)
                    mgr.createNotificationChannel(ch)
                }
                val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)
                val pi = android.app.PendingIntent.getActivity(
                    ctx, ("approval:" + approvalId).hashCode(), launch,
                    android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_IMMUTABLE,
                )
                fun actionPi(decision: String): android.app.PendingIntent {
                    val i = Intent(ctx, AsoApprovalReceiver::class.java)
                        .setAction(AsoApprovalReceiver.ACTION)
                        .putExtra(AsoApprovalReceiver.EXTRA_ID, approvalId)
                        .putExtra(AsoApprovalReceiver.EXTRA_DECISION, decision)
                    return android.app.PendingIntent.getBroadcast(
                        ctx, (approvalId + ":" + decision).hashCode(), i,
                        android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_IMMUTABLE,
                    )
                }
                val n = androidx.core.app.NotificationCompat.Builder(ctx, "aso_approval")
                    .setSmallIcon(R.drawable.aso_notif)
                    .setContentTitle(mdRich(title))
                    .setContentText(mdRich(body))
                    .setStyle(androidx.core.app.NotificationCompat.BigTextStyle().bigText(mdRich(body)))
                    .setContentIntent(pi)
                    .setAutoCancel(true)
                    .setVisibility(androidx.core.app.NotificationCompat.VISIBILITY_PRIVATE)
                    .setOnlyAlertOnce(true)
                    .setPriority(androidx.core.app.NotificationCompat.PRIORITY_HIGH)
                    .addAction(0, allowLabel, actionPi("once"))
                    .addAction(0, denyLabel, actionPi("deny"))
                    .build()
                mgr.notify(AsoApprovalReceiver.notificationId(approvalId), n)
                true
            } catch (e: Exception) {
                Log.w(tag, "notifyApproval failed: $e")
                false
            }
        }

        Function("cancelApprovalNotify") { approvalId: String ->
            try {
                val mgr = context().getSystemService(Context.NOTIFICATION_SERVICE) as android.app.NotificationManager
                mgr.cancel(AsoApprovalReceiver.notificationId(approvalId))
                true
            } catch (_: Exception) { false }
        }

        // Забрать решение, принятое кнопкой уведомления (одноразово).
        Function("takeApprovalDecision") { approvalId: String ->
            try {
                val prefs = context().getSharedPreferences(AsoApprovalReceiver.PREFS, Context.MODE_PRIVATE)
                val d = prefs.getString(approvalId, null)
                if (d != null) prefs.edit().remove(approvalId).apply()
                d ?: ""
            } catch (_: Exception) { "" }
        }

        // Текущий режим среды (без запуска команд): "proot" | "bootstrap" | "toybox" | "unknown".
        // Используется UI, чтобы показать, почему команды идут через toybox (SELinux).
        Function("getRuntimeMode") {
            runtimeMode ?: "unknown"
        }
    }

    /**
     * Markdown → Spannable для шторки: **жирный**, `код`, срезанные #, >, -.
     * Android markdown в уведомлениях не рисует — раньше в тексте приезжали
     * звёздочки, решётки и обратные кавычки.
     */
    private fun mdRich(src: String?): CharSequence {
        val text = (src ?: "").replace("\r\n", "\n")
        if (text.isBlank()) return text
        val out = StringBuilder(text.length)
        val ranges = ArrayList<IntArray>()
        var i = 0
        while (i < text.length) {
            if (text.startsWith("**", i) || text.startsWith("__", i)) {
                val mark = text.substring(i, i + 2)
                val end = text.indexOf(mark, i + 2)
                if (end > i + 2) {
                    val start = out.length
                    out.append(text, i + 2, end)
                    ranges.add(intArrayOf(start, out.length))
                    i = end + 2
                    continue
                }
            }
            val c = text[i]
            if (c == '`') {
                val end = text.indexOf('`', i + 1)
                if (end > i) {
                    out.append(text, i + 1, end)
                    i = end + 1
                    continue
                }
            }
            if ((c == '#' || c == '>' || c == '-' || c == '*') && (i == 0 || text[i - 1] == '\n')) {
                i++
                continue
            }
            out.append(c)
            i++
        }
        val sp = android.text.SpannableString(out.toString())
        for (r in ranges) {
            if (r[1] > r[0]) {
                sp.setSpan(
                    android.text.style.StyleSpan(android.graphics.Typeface.BOLD),
                    r[0], r[1],
                    android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE,
                )
            }
        }
        return sp
    }

    // ── Установка bootstrap ───────────────────────────────────────────────────
    private fun installBootstrap() {
        // v2.5.5+: bootstrap теперь содержит python3 (не входит в старые распаковки).
        // Если маркер стоит, но python3 у распакованного bootstrap НЕТ — это старый
        // bootstrap: переустанавливаем (чинит «toybox» у пользователей прошлых версий).
        if (bootstrapMarker().exists()) {
            val py = File(prefixDir(), "bin/python3")
            val ver = try { bootstrapMarker().readText().trim() } catch (_: Exception) { "" }
            if (py.exists() && ver == envVersion()) return // свежий bootstrap текущей версии — ок
            Log.w(tag, "старый bootstrap (маркер версии '$ver', нужно '${envVersion()}') — переустанавливаю среду")
            // Удаляем ВСЁ (включая proot/rootfs — они могли быть распакованы битой
            // версией extractTar до v2.5.11): чистое переустановка с фиксами.
            dataRoot().listFiles()?.forEach { f ->
                if (f.name != ".bootstrap-done") f.deleteRecursively()
            }
            bootstrapMarker().delete()
        }
        Log.i(tag, "installing bootstrap into ${prefixDir().absolutePath}")

        dataRoot().mkdirs()
        prefixDir().mkdirs()
        homeDir().mkdirs()

        val assetName = bootstrapAssetName()
        val stream = try {
            context().assets.open("bootstrap/$assetName")
        } catch (e: Exception) {
            if (abi().contains("x86_64")) {
                // arm-архив на x86_64 не подойдёт (ELF) — честная ошибка вместо 126.
                throw IllegalStateException("нет bootstrap-x86_64.zip в ассетах — соберите x86_64-архив", e)
            }
            // ABI-специфичный ассет не найден — пробуем запасной arm.
            try { context().assets.open("bootstrap/bootstrap-arm.zip") } catch (e2: Exception) {
                throw IllegalStateException("bootstrap asset not found ($assetName)", e)
            }
        }

        ZipInputStream(stream.buffered()).use { zis ->
            val symlinkLines = ArrayList<Pair<String, String>>()
            var entry = zis.nextEntry
            while (entry != null) {
                val name = entry.name
                if (name == "SYMLINKS.txt") {
                    // читаем симлинки прямо из zip (как TermuxInstaller), не раскладывая файл.
                    // БЕЗ bufferedReader().useLines — закрытие reader закроет zis и сломает поток.
                    val sb = StringBuilder()
                    val buf = ByteArray(4096)
                    while (true) {
                        val n = zis.read(buf)
                        if (n <= 0) break
                        sb.append(String(buf, 0, n, Charsets.UTF_8))
                    }
                    sb.toString().lineSequence().forEach { line ->
                        val parts = line.split("←")
                        if (parts.size == 2) symlinkLines.add(Pair(parts[0].trim(), parts[1].trim()))
                    }
                } else if (!entry.isDirectory) {
                    val target = File(prefixDir(), name)
                    target.parentFile?.mkdirs()
                    target.outputStream().use { out -> zis.copyTo(out) }
                    // Права на исполнение — как в TermuxInstaller:
                    // bin/, libexec, lib/apt/apt-helper, lib/apt/methods → 0700.
                    if (name.startsWith("bin/") || name.startsWith("libexec/") ||
                        name.startsWith("lib/apt/apt-helper") || name.startsWith("lib/apt/methods")) {
                        try { Os.chmod(target.absolutePath, 0x1C0 /*0700*/) } catch (_: Exception) {}
                    }
                }
                zis.closeEntry()
                entry = zis.nextEntry
            }

            // симлинки: target как есть (относительный), link — относительно $PREFIX.
            // ВАЖНО (v2.5.15): НЕ заменяем абсолютные цели /data/data/com.termux/...
            // на наш реальный путь. Рабочий режим apt — bootstrap-proot-map: внутри
            // маппера существует ТОЛЬКО терминальный путь (через -b биндинг prefix → termux).
            // Симлинки с реальными целями /data/user/0/... внутри маппера НЕ существуют
            // и ломают bin/sh, bin/python и пр. Оставляем цели как в архиве.
            for ((target, link) in symlinkLines) {
                try {
                    val linkFile = File(prefixDir(), link)
                    linkFile.parentFile?.mkdirs()
                    if (!linkFile.exists()) {
                        // android.system.Os.symlink — доступен с API 21 (minSdk 24)
                        Os.symlink(target, linkFile.absolutePath)
                    }
                } catch (e: Exception) {
                    // на некоторых устройствах symlink запрещён — пропускаем
                    Log.w(tag, "symlink skip: $link -> $target ($e)")
                }
            }

            // ВАЖНО (v2.5.15): shebang'и НЕ переписываем на реальный путь. Рабочий механизм
            // apt — bootstrap-proot-map: внутри проot-маппера терминальный путь
            // /data/data/com.termux/files/usr/bin/sh СУЩЕСТВУЕТ (через -b биндинг),
            // а реальный /data/user/0/... — НЕТ. fixShebangs (реальные пути) ломал
            // скрипты внутри маппера. Оставляем shebang как в архиве — терминальный.

            // LD_PRELOAD-маппер путей (pathmap) БОЛЬШЕ НЕ устанавливается основным:
            // он транслирует на /data/data/com.termux/..., к которому у приложения
            // нет доступа → apt падал Permission denied. .so из ассетов не копируем.
        }

        // apt в официальной сборке Termux зашит на /data/data/com.termux/files/usr:
        // чиним конфиг/ключи/CA сразу после распаковки. Директива Dir —
        // ВНУТРЕННИЙ терминальный путь (в маппере существует через -b биндинг).
        ensureAptConfig(prefixDir().absolutePath)

            // Mark bootstrap as done only after successful unpack.
        if (!bootstrapMarker().createNewFile()) {
            throw IllegalStateException("marker exists after install")
        }
        bootstrapMarker().writeText(envVersion())

        // ── proot: бинарник + rootfs (полноценная Linux-среда, python3) ──
        // rootfs и proot НЕ критичны для установки (если собьются при распаковке —
        // останется старый путь toybox/bash), поэтому оборачиваем в try/catch.
        try {
            installProot()
        } catch (e: Exception) {
            Log.e(tag, "proot install failed — остаёмся на bootstrap/toybox", e)
        }

        Log.i(tag, "bootstrap installed OK (abi=${abi()}, asset=$assetName)")
    }

    /** Распаковать proot-бинарник и Alpine rootfs (python3, pip, git, bash, apk). */
        private fun installProot() {
            prootDir().mkdirs()
            rootfsDir().mkdirs()

            // 1) статический proot
            val pName = prootAssetName()
            val pAsset = context().assets.open("proot/$pName")
            val pOut = prootBin()
            pOut.outputStream().use { out -> pAsset.copyTo(out) }
            try { Os.chmod(pOut.absolutePath, 0x1ED /*0755*/) } catch (_: Exception) {}
            Log.i(tag, "proot binary: $pName (${pOut.length()} bytes)")

            // 2) rootfs: zip с одним entry rootfs.tar (tar хранит unix-права).
            // ВАЖНО: не класть .tar.gz в ассеты — aapt/AGP автоматически распаковывает
            // gz при упаковке APK (rootfs-aarch64.tar.gz превращается в .tar), и наш
            // GZIPInputStream-парсер ломается. .zip AGP не трогает (как bootstrap).
            val rName = rootfsAssetName()
            val rAsset = context().assets.open("rootfs/$rName")
            extractRootfsZip(rAsset.buffered(), rootfsDir())
            Log.i(tag, "rootfs installed: $rName")
            // resolv.conf/hosts в офлайн-rootfs отсутствуют — дописываем сразу.
            ensureProotNet()
        }

        /**
         * Распаковка rootfs из zip (внутри — один файл rootfs.tar).
         * Права хранятся в tar-заголовках (ld-musl обязан быть 0755, иначе execve «Permission denied»).
         * Поддержан минимальный USTAR/pax: 'x' (длинные имена), '1' (hardlink), '2' (symlink),
         * '5' (dir), '0'/'\0' (file).
         */
        private fun extractRootfsZip(input: java.io.InputStream, dest: File) {
            val zis = java.util.zip.ZipInputStream(input)
            val entry = zis.nextEntry
            if (entry == null) throw IllegalStateException("rootfs zip is empty")
            extractTar(zis, dest)
        }

        private fun extractTar(tarIn: java.io.InputStream, dest: File) {
            val hdr = ByteArray(512)
            var longName: String? = null
            var paxName: String? = null
            var paxLink: String? = null

            while (true) {
                if (!readFully(tarIn, hdr)) break
                val type = hdr[156].toInt().toChar()
                val size = parseOctal(hdr, 124, 12).toInt()
                val data = ByteArray(size)
                readFully(tarIn, data)
                // выравнивание до 512
                val pad = (512 - size % 512) % 512
                skip(tarIn, pad.toLong())

                when (type) {
                    'x' -> {
                        // pax extended header: "path=<длинное имя>\n" и "linkpath=<цель симлинка>\n"
                        val txt = String(data, Charsets.UTF_8)
                        txt.lineSequence().forEach { line ->
                            val sp = line.indexOf(' ')
                            if (sp > 0 && line.indexOf('=', sp) > 0) {
                                val key = line.substring(sp + 1, line.indexOf('=', sp))
                                val value = line.substring(line.indexOf('=', sp) + 1)
                                if (key == "path") paxName = value
                                else if (key == "linkpath") paxLink = value
                            }
                        }
                    }
                    'L' -> {
                        longName = String(data, Charsets.UTF_8).trimEnd('\u0000')
                    }
                    else -> {
                        var name = longName ?: paxName
                            ?: String(hdr, 0, 100, Charsets.UTF_8).trimEnd('\u0000', ' ')
                        val usedPax = longName != null || paxName != null
                        longName = null
                        paxName = null
                        // ustar prefix-поле (offset 345, len 155): длинные пути >100 символов
                        // записываются как prefix + "/" + name. Склеиваем ТОЛЬКО когда имя взято
                        // из 100-байтного поля (pax/GNU-longname уже дают полный путь).
                        val prefix = String(hdr, 345, 155, Charsets.UTF_8).trimEnd('\u0000', ' ')
                        if (!usedPax && prefix.isNotEmpty() && !name.startsWith(prefix)) {
                            name = "$prefix/$name"
                        }
                        if (name.isEmpty()) break // нулевой блок = конец архива
                        val target = File(dest, name)
                        when (type) {
                            '5' -> {
                                target.mkdirs()
                                try { Os.chmod(target.absolutePath, 0x1ED /*0755*/) } catch (_: Exception) {}
                            }
                            '2' -> {
                                // pax linkpath перекрывает 100-байтное поле (не-ASCII/длинные,
                                // напр. ca-cert: NetLock_Arany_=Class_Gold=_Főtanúsítvány.pem)
                                var link = paxLink
                                    ?: String(hdr, 157, 100, Charsets.UTF_8).trimEnd('\u0000', ' ')
                                paxLink = null
                                // ВАЖНО (v2.5.15): absolute-цели (/bin/busybox) ломают rootfs —
                                // проot резолвит их на ХОСТЕ (там файла нет → shell мёртв),
                                // а Java File.exists() тоже следует симлинку на хост (ложное false,
                                // из-за которого probe считал rootfs/bin/sh отсутствующим).
                                // Все absolute-ссылки переписываем в относительные от каталога
                                // симлинка:  bin/sh -> /bin/busybox  →  bin/sh -> busybox
                                target.parentFile?.mkdirs()
                                if (link.startsWith("/")) {
                                    val dirParts = name.split("/").dropLast(1).filter { it.isNotBlank() }
                                    val tParts = link.removePrefix("/").split("/").filter { it.isNotBlank() }
                                    var common = 0
                                    while (common < dirParts.size && common < tParts.size &&
                                        dirParts[common] == tParts[common]
                                    ) common++
                                    val rel = ArrayList<String>()
                                    repeat(dirParts.size - common) { rel.add("..") }
                                    rel.addAll(tParts.drop(common))
                                    val relLink = rel.joinToString("/")
                                    try {
                                        if (!target.exists()) Os.symlink(relLink, target.absolutePath)
                                    } catch (_: Exception) {}
                                } else {
                                    try {
                                        if (!target.exists()) Os.symlink(link, target.absolutePath)
                                    } catch (_: Exception) {}
                                }
                            }
                            '1' -> {
                                // hardlink: копируем целевой файл (в rootfs их 2: gawk-5.3.1, zipinfo)
                                val link = String(hdr, 157, 100, Charsets.UTF_8).trimEnd('\u0000', ' ')
                                val src = File(dest, link)
                                target.parentFile?.mkdirs()
                                try {
                                    src.copyTo(target, overwrite = true)
                                    chmodTarMode(target, hdr)
                                } catch (_: Exception) {}
                            }
                            else -> {
                                target.parentFile?.mkdirs()
                                target.outputStream().use { out -> out.write(data) }
                                chmodTarMode(target, hdr)
                            }
                        }
                    }
                }
            }
        }

        /**
         * Права из tar-заголовка (поле mode, offset 100). ВАЖНО: ld-musl интерпретатор
         * (/lib/ld-musl-*.so.1) обязан быть 0755, иначе execve падает «Permission denied».
         * Биты exec берём как в архиве; владелец/группа — не нужны (одно приложение).
         */
    private fun chmodTarMode(f: File, hdr: ByteArray) {
        val mode = (parseOctal(hdr, 100, 8).toInt() and 0x1FF) // rwx для user/group/other
        val mode7 = mode and 0x1C0 != 0 // хоть один x-бит (0700) — считаем исполняемым
        val mode1 = mode and 0x1 != 0 // x для all
        val use755 = mode7 || mode1
        try {
            Os.chmod(f.absolutePath, if (use755) 0x1ED /*0755*/ else 0x1A4 /*0644*/)
        } catch (_: Exception) {}
    }

    private fun parseOctal(b: ByteArray, off: Int, len: Int): Long {
        val s = String(b, off, len, Charsets.UTF_8).trimEnd('\u0000', ' ').trim()
        if (s.isEmpty()) return 0
        return s.toLongOrNull(8) ?: 0
    }

    /** Читает ровно size байт или пока не кончится поток. */
    private fun readFully(zis: java.io.InputStream, b: ByteArray): Boolean {
        var off = 0
        while (off < b.size) {
            val n = zis.read(b, off, b.size - off)
            if (n < 0) break
            off += n
        }
        return off > 0
    }

    private fun skip(zis: java.io.InputStream, n: Long) {
        var remaining = n
        val buf = ByteArray(4096)
        while (remaining > 0) {
            val toRead = minOf(remaining, buf.size.toLong()).toInt()
            val read = zis.read(buf, 0, toRead)
            if (read < 0) break
            remaining -= read
        }
    }

    /**
     * Гарантирует битам исполнения на бинарниках bootstrap.
     * Старые APK (маркер уже стоит, installBootstrap не перезапускается) оставили
     * файлы bin/ без +x → exit 126. Проверка одного файла — дёшево, полный проход
     * — только если прав нет (иначе каждый exec чинил бы всё подряд).
     */
    private fun ensureExecutable(prefix: String) {
        val bash = File(prefix, "bin/bash")
        if (!bash.exists() || bash.canExecute()) return
        Log.w(tag, "бинарники bootstrap без +x — чиню права (bin/, libexec/, apt)")
        val roots = listOf(
            File(prefix, "bin"),
            File(prefix, "libexec"),
            File(prefix, "lib/apt/apt-helper"),
            File(prefix, "lib/apt/methods"),
        )
        for (root in roots) {
            if (!root.isDirectory) continue
            root.walkTopDown().filter { it.isFile }.forEach { f ->
                try { Os.chmod(f.absolutePath, 0x1C0 /*0700*/) } catch (_: Exception) {}
            }
        }
    }

    /**
     * Переписывает shebang скриптов с чужого Termux-PREFIX на наш:
     * `#!/data/data/com.termux/files/usr/bin/sh` → `#!<наш prefix>/bin/sh`.
     * Иначе интерпретатор не существует и команда падает с 126.
     * Правим bin/, libexec/ и скрипты dpkg (нужны для apt).
     */
    private fun fixShebangs() {
        val old = "#!/data/data/com.termux/files/usr/bin/"
        val new = "#!${prefixDir().absolutePath}/bin/"
        val roots = listOf(
            File(prefixDir(), "bin"),
            File(prefixDir(), "libexec"),
            File(prefixDir(), "var/lib/dpkg/info"),
        )
        var fixed = 0
        for (root in roots) {
            if (!root.exists()) continue
            root.walkTopDown().filter { it.isFile }.forEach { f ->
                try {
                    val first = java.io.RandomAccessFile(f, "r").use { raf ->
                        val b = ByteArray(2)
                        if (raf.read(b) < 2) return@forEach
                        if (b[0] != '#'.code.toByte() || b[1] != '!'.code.toByte()) return@forEach
                        raf.seek(0)
                        raf.readLine()
                    } ?: return@forEach
                    if (first.startsWith(old)) {
                        val text = f.readText(Charsets.UTF_8)
                        f.writeText(new + text.substring(old.length))
                        fixed++
                    }
                } catch (_: Exception) {}
            }
        }
        if (fixed > 0) Log.i(tag, "fix-shebang: переписано $fixed скриптов")
    }

    /**
     * Чинит apt из официальной сборки Termux: его конфиг жёстко зашит на
     * /data/data/com.termux/files/usr, а наш PREFIX другой — apt падает с
     * «W: Unable to read .../apt.conf.d/ (Permission denied)» и
     * «E: Unable to determine a suitable packaging system type».
     *
     * Решение: переменная APT_CONFIG (документированная опция самого apt) указывает
     * на наш $PREFIX/etc/apt/apt.conf, который задаёт Dir — а ВНУТРЕННИЙ путь
     * /data/data/com.termux/files/usr (он существует через проot-биндинг в режиме
     * bootstrap-proot-map, а в режиме bootstrap/pathmap его подменяет LD_PRELOAD-маппер).
     * НЕ использовать реальный путь /data/user/0/... — внутри проot он не существует.
     * Дополнительно:
     *  - sources.list с официальным репозиторием Termux (если ни одного источника нет);
     *    [trusted=yes] — когда в архиве нет GPG-ключей Termux (подпись не проверяется).
     *  - CA-бандл из системных сертификатов Android (аналог termux-ca-certificates):
     *    без него TLS-валидация https://packages.termux.dev падает (certificate verify
     *    failed). Отдаём OpenSSL через SSL_CERT_FILE в startProcess.
     * Идемпотентна: дёшево, можно звать на каждом старте (чинит и старые установки).
     */
    private fun ensureAptConfig(prefix: String) {
        try {
            val aptEtc = File(prefix, "etc/apt")
            aptEtc.mkdirs()

            // Внутренний путь Termux (существует через проot-биндинг / LD_PRELOAD-маппер).
            val termuxPrefix = "/data/data/com.termux/files/usr"

            // 1) APT_CONFIG-таргет — всегда актуальный префикс (перезаписываем).
            // Полный набор Dir::* путей, чтобы не упираться в зашитые дефолты Termux.
            val aptConf = File(aptEtc, "apt.conf")
            val configText = """
                Dir "$termuxPrefix";
                Dir::State "var/lib/apt";
                Dir::State::status "var/lib/dpkg/status";
                Dir::Cache "var/cache/apt";
                Dir::Cache::archives "var/cache/apt/archives";
                Dir::Etc "etc/apt";
                Dir::Etc::main "apt.conf";
                Dir::Etc::parts "apt.conf.d";
                Dir::Etc::sourcelist "sources.list";
                Dir::Etc::sourceparts "sources.list.d";
                Dir::Etc::trusted "trusted.gpg";
                Dir::Etc::trustedparts "trusted.gpg.d";
                Dir::Log "var/log/apt";
            """.trimIndent() + "\n"
            if (!aptConf.exists() || aptConf.readText() != configText) aptConf.writeText(configText)

            // 2) sources.list — только если ни одного источника нет.
            val hasSources = File(aptEtc, "sources.list").exists() ||
                File(aptEtc, "sources.list.d").let { it.isDirectory && it.listFiles()?.isNotEmpty() == true }
            if (!hasSources) {
                val hasKeys =
                    File(aptEtc, "trusted.gpg.d").listFiles()?.any { it.name.endsWith(".gpg") } == true ||
                        File(aptEtc, "keys").listFiles()?.any { it.name.endsWith(".gpg") || it.name.endsWith(".key") } == true
                val trust = if (hasKeys) "" else " [trusted=yes]"
                File(aptEtc, "sources.list").writeText(
                    "deb$trust https://packages.termux.dev/apt/termux-main stable main\n"
                )
            }

            // 3) CA-бандл (tls/ в Termux-style). Собираем из системного хранилища Android:
            // /system/etc/security/cacerts/*.0 и /apex/com.android.conscrypt/cacerts/*.0.
            val tlsDir = File(prefix, "etc/tls")
            val certPem = File(tlsDir, "cert.pem")
            if (!certPem.exists()) {
                val dirs = listOf(
                    File("/system/etc/security/cacerts"),
                    File("/apex/com.android.conscrypt/cacerts"),
                )
                val sb = StringBuilder()
                for (d in dirs) {
                    if (!d.isDirectory) continue
                    val files = d.listFiles() ?: continue
                    for (f in files.sortedBy { it.name }) {
                        if (!f.isFile || !f.name.contains(".")) continue
                        try { sb.append(f.readText(Charsets.UTF_8)) } catch (_: Exception) {}
                    }
                }
                if (sb.isNotEmpty()) {
                    tlsDir.mkdirs()
                    certPem.writeText(sb.toString())
                    Log.i(tag, "apt fix: CA-бандл собран в $certPem (${sb.length} байт)")
                }
            }
        } catch (e: Exception) {
            Log.w(tag, "ensureAptConfig: $e")
        }
    }

    // ── Процесс и стриминг ───────────────────────────────────────────────────

    private var runtimeMode: String? = null // "proot" | "bootstrap" | "toybox"

    /**
     * Выбирает рабочую среду агента:
     *   1. proot (Alpine rootfs: python3, pip, bash, git, apk) — полноценный Linux,
     *      работает даже если SELinux блокирует прямой execve из app-data (MIUI).
     *   2. Termux bootstrap (bash/apt) — если proot недоступен/не установился.
     *   3. toybox (/system/bin/sh) — последний шанс.
     * Результат кэшируем на время жизни процесса.
     */
    private val modeDiag = StringBuilder()

    /** Выбирает рабочую среду агента + пишет env-diag.txt с причиной выбора. */
    private fun detectRuntimeMode(): String {
        runtimeMode?.let { return it }

        modeDiag.setLength(0)
        fun diag(l: String) { modeDiag.append(l).append('\n') }

        // ВАЖНО: чиним права bootstrap ДО любого probe. Старые установки (маркер стоит,
        // файлы лежат) после обновления APK теряют +x — probe падал с 126, и мы навсегда
        // уходили в toybox, потому что ensureExecutable вызывался ТОЛЬКО при useBootstrap=true
        // (замкнутый круг: probe=false → чинить некому). Теперь chmod всегда первым.
        if (prefixDir().resolve("bin/bash").exists()) ensureExecutable(prefixDir().absolutePath)

        diag("env-версия: ${envVersion()}, abi: ${abi()}")
        diag("проot бинарник: ${prootBin().exists()} (${prootBin().length()} байт), rootfs/bin/sh: ${File(rootfsDir(), "bin/sh").exists()}")

        // proot мог не установиться при апдейте (маркер .bootstrap-done уже был с прошлой
        // версии — installBootstrap не перезапускается). Доустанавливаем, если бинарник
        // или rootfs отсутствуют; при сбое — тихо уходим на bootstrap/toybox.
        if (!prootBin().exists() || !File(rootfsDir(), "bin/sh").exists()) {
            try { installProot() } catch (e: Exception) {
                Log.e(tag, "lazy proot install failed — bootstrap/toybox", e)
                diag("lazy installProot упал: ${e.message}")
            }
        }
        diag("proot после lazy-install: ${prootBin().exists()}, rootfs/bin/sh: ${File(rootfsDir(), "bin/sh").exists()}")

        // Приоритет режимов (v2.5.15):
        // 1) proot (Alpine rootfs: python3, pip, bash, apk) — полноценный Linux,
        //    ДОКАЗАННО работал в v2.5.10-12 (агент ставил пакеты apk add).
        //    Пути внутри rootfs свои — ничего не зашито, никаких /data/data/com.termux.
        // 2) bootstrap-proot-map — Termux-apt через проot-биндинг пути
        //    /data/data/com.termux/files/usr → наш PREFIX (запасной apt-вариант).
        // 3) bootstrap (Termux-style bash/apt) — прямой exec без мапперов.
        // 4) toybox — последний шанс.
        // LD_PRELOAD-pathmap УБРАН (v2.5.15): транслирует на /data/data/com.termux,
        // к которому у приложения нет доступа → apt падал с Permission denied.
        val mode = when {
            probeProotUsable() -> "proot"
            probeBootstrapProotMap() -> "bootstrap-proot-map"
            probeBootstrapUsable(prefixDir().absolutePath) -> "bootstrap"
            else -> "toybox"
        }
        runtimeMode = mode
        Log.i(tag, "runtime mode: $mode")
        // v2.5.15: подсказка агенту — проot/Alpine основной (apk), пути свои.
        // bootstrap-proot-map: Termux-путь /data/data/com.termux существует через -b.
        // LD_PRELOAD-pathmap УБРАН из каскада — он ломал apt (Permission denied).
        val hint: String = if (mode == "proot") {
            " (Alpine rootfs — полноценный Linux, пакеты ставь apk add / apk update, python3 уже есть)"
        } else if (mode == "bootstrap-proot-map") {
            " (Termux через проot-маппер: /data/data/com.termux/files/usr внутри указывает на наш каталог — apt работает, НЕ перенастраивай пути)"
        } else if (mode == "bootstrap") {
            " (Termux-style без мапперов — apt может быть ограничен)"
        } else {
            " (toybox — системные команды, пакетный менеджер недоступен)"
        }
        writeEnvDiag(modeDiag.toString() + "ИТОГ: $mode$hint\n")
        return mode
    }

    /**
     * Termux-style режим: прямой exec (без проot) + LD_PRELOAD-маппер путей.
     * pathmap перенаправляет системные вызовы с зашитого /data/data/com.termux/files/usr
     * на наш PREFIX — точно как работает настоящий Termux. Проверка: bash запускается
     * с LD_PRELOAD и видит «родной» путь /data/data/com.termux/files/usr/bin/bash
     * (реально — наш prefix/bin/bash).
     */
    private fun probeBootstrapPathmap(): Boolean {
        val pm = pathmapSo()
        if (!pm.exists()) return false
        val bash = File(prefixDir(), "bin/bash")
        if (!bash.exists()) return false
        return try {
            val pb = ProcessBuilder(bash.absolutePath, "-c",
                "test -x /data/data/com.termux/files/usr/bin/bash && echo ok")
            pb.redirectErrorStream(true)
            pb.environment()["LD_PRELOAD"] = pm.absolutePath
            pb.environment()["ASO_PREFIX"] = prefixDir().absolutePath
            pb.environment()["PREFIX"] = prefixDir().absolutePath
            pb.environment()["TERMUX_PREFIX"] = prefixDir().absolutePath
            pb.environment()["HOME"] = homeDir().absolutePath
            pb.environment()["LD_LIBRARY_PATH"] = "${prefixDir().absolutePath}/lib"
            pb.environment()["TMPDIR"] = "${prefixDir().absolutePath}/tmp"
            val p = pb.start()
            val out = p.inputStream.bufferedReader().readText().trim()
            val code = p.waitFor()
            val ok = code == 0 && out == "ok"
            if (!ok) Log.w(tag, "pathmap probe fail (exit=$code out=$out)")
            else Log.i(tag, "pathmap probe OK — Termux-style: прямой exec + LD_PRELOAD")
            ok
        } catch (e: Exception) {
            Log.w(tag, "pathmap probe exception: $e")
            false
        }
    }

    /**
     * Termux-bootstrap через проot с маппингом путей:
     *   proot -0 -b <наш PREFIX>:/data/data/com.termux/files/usr ...
     * Termux-бинарники (apt, dpkg, bash) собраны с жёстким путём
     * /data/data/com.termux/files/usr — под нашим PREFIX они падают
     * («Unable to determine a suitable packaging system type» / Permission denied).
     * Подмена пути делает их «родным» Termux: apt читает наш etc/apt, dpkg — наш
     * var/lib/dpkg — и менеджер пакетов работает без пересборки.
     * Требуется только рабочий проot-бинарник (rootfs не нужен).
     */
    private fun probeBootstrapProotMap(): Boolean {
        val pbin = prootBin()
        if (!pbin.exists()) return false
        val bash = File(prefixDir(), "bin/bash")
        if (!bash.exists()) return false
        return try {
            val termuxPrefix = "/data/data/com.termux/files/usr"
            val args = ArrayList<String>()
            args.add(pbin.absolutePath); args.add("-0")
            args.add("-b"); args.add("${prefixDir().absolutePath}:$termuxPrefix")
            args.add("-b"); args.add("${homeDir().absolutePath}:${termuxPrefix}/home")
            // ВАЖНО (v2.5.15): НЕ добавлять self-bind prefix:prefix — proot может
            // падать на монтировании пути на самого себя («bind: cannot bind onto
            // itself»), из-за чего probe ложно проваливался и режим не выбирался.
            for (sys in listOf("/system", "/dev", "/proc", "/sys", "/storage")) {
                if (File(sys).exists()) { args.add("-b"); args.add("$sys:$sys") }
            }
            args.add("-w"); args.add(termuxPrefix)
            args.add("$termuxPrefix/bin/bash"); args.add("-c"); args.add("echo ok")
            val p = ProcessBuilder(args).redirectErrorStream(true)
            // ВАЖНО (v2.5.17): Android не имеет /tmp в песочнице — проot без
            // PROOT_TMP_DIR падает «can't create glue rootfs» даже без -r.
            p.environment()["PROOT_TMP_DIR"] = prootTmpDir()
            val proc = p.start()
            val out = proc.inputStream.bufferedReader().readText().trim()
            val code = proc.waitFor()
            val ok = code == 0 && out == "ok"
            if (!ok) Log.w(tag, "bootstrap-proot-map probe fail (exit=$code out=$out)")
            else Log.i(tag, "bootstrap-proot-map probe OK — apt будет работать через проot-маппер")
            ok
        } catch (e: Exception) {
            Log.w(tag, "bootstrap-proot-map probe exception: $e")
            false
        }
    }

    /** proot-среда: статический proot + Alpine rootfs с python3. Полный тест — запуск sh. */
    private fun probeProotUsable(): Boolean {
        val pbin = prootBin()
        if (!pbin.exists()) return false
        val sh = File(rootfsDir(), "bin/sh")
        if (!sh.exists()) return false
        ensureProotNet()
        return try {
            val args = ArrayList<String>()
            args.add(pbin.absolutePath); args.add("-0"); args.add("-r"); args.add(rootfsDir().absolutePath)
            for (sys in listOf("/system", "/dev", "/proc", "/sys", "/storage")) {
                if (File(sys).exists()) { args.add("-b"); args.add("$sys:$sys") }
            }
            args.add("-w"); args.add("/root"); args.add("/bin/sh"); args.add("-c"); args.add("echo ok")
            val p = ProcessBuilder(args).redirectErrorStream(true)
            // ВАЖНО (v2.5.17): Android не имеет /tmp в песочнице — проot без этого
            // падает «can't create temporary directory» / «can't create glue rootfs».
            // PROOT_TMP_DIR указывает на реальный каталог приложения.
            p.environment()["PROOT_TMP_DIR"] = prootTmpDir()
            val proc = p.start()
            val out = proc.inputStream.bufferedReader().readText().trim()
            val code = proc.waitFor()
            val ok = code == 0 && out == "ok"
            if (!ok) Log.w(tag, "proot probe fail (exit=$code out=$out) — переключение на bootstrap/toybox")
            ok
        } catch (e: Exception) {
            Log.w(tag, "proot probe exception: $e")
            false
        }
    }

    /**
     * Обеспечивает сеть внутри Alpine-rootfs: собранный офлайн rootfs НЕ содержит
     * /etc/resolv.conf и /etc/hosts — без них apk/pip/git падают с DNS-ошибками.
     * Берём системный resolv.conf Android (если есть), иначе публичные DNS.
     * rootfs в app-data доступен на запись — пишем файлы напрямую (не bind).
     * Идемпотентна: зовём при каждой инициализации proot.
     */
    private fun ensureProotNet() {
        try {
            val etc = File(rootfsDir(), "etc")
            etc.mkdirs()
            val resolv = File(etc, "resolv.conf")
            val content = try {
                val sys = File("/system/etc/resolv.conf")
                if (sys.exists()) {
                    val t = sys.readText(Charsets.UTF_8).trim()
                    if (t.isNotEmpty()) t + "\n" else ""
                } else ""
            } catch (_: Exception) { "" }
            val effective = if (content.isNotEmpty()) content
            else "nameserver 8.8.8.8\nnameserver 1.1.1.1\n"
            val existing = if (resolv.exists()) try { resolv.readText() } catch (_: Exception) { "" } else ""
            if (existing != effective) {
                resolv.writeText(effective)
                Log.i(tag, "proot net: resolv.conf записан (${if (content.isNotEmpty()) "системный" else "fallback DNS"})")
            }
            val hosts = File(etc, "hosts")
            if (!hosts.exists()) {
                hosts.writeText("127.0.0.1 localhost\n::1 localhost\n")
            }
        } catch (e: Exception) {
            Log.w(tag, "ensureProotNet: $e")
        }
    }

    /**
     * Проверяет, может ли система исполнять бинарники bootstrap из app-data.
     * Пробуем bin/bash (реальный файл), а НЕ bin/sh — sh это симлинк из
     * SYMLINKS.txt, который на некоторых устройствах не создаётся, из-за чего
     * probe ложно падал и мы уходили в toybox, хотя Termux-style bootstrap жив.
     * На MIUI (SELinux enforcing) execve файлов с меткой app_data_file запрещён
     * → даже после chmod +x любая команда падает с exit 126 (avc: denied execute).
     * Если bootstrap не исполняем — остаётся toybox (системный PATH).
     */
    private fun probeBootstrapUsable(prefix: String): Boolean {
        val bash = File(prefix, "bin/bash")
        if (!bash.exists()) return false
        return try {
            // ВАЖНО: Termux-бинарники имеют RUNPATH=/data/data/com.termux/files/usr/lib
            // (захардкожен при сборке). У нас PREFIX другой — поэтому запуск обязан
            // идти С LD_LIBRARY_PATH=$prefix/lib (иначе linker64 не найдёт .so по
            // RUNPATH). Раньше probe звал bash БЕЗ окружения → ложный toybox, хотя
            // боевой startProcess (с env) работал. Теперь probe = боевой запуск.
            val pb = ProcessBuilder(listOf(bash.absolutePath, "-c", "echo ok"))
            pb.redirectErrorStream(true)
            pb.environment()["PREFIX"] = prefix
            pb.environment()["TERMUX_PREFIX"] = prefix
            pb.environment()["HOME"] = "$prefix/home"
            pb.environment()["PATH"] = "$prefix/bin:$prefix/bin/applets:/system/bin:/system/xbin"
            pb.environment()["LD_LIBRARY_PATH"] = "$prefix/lib"
            pb.environment()["TMPDIR"] = "$prefix/tmp"
            pb.environment()["TMP"] = "$prefix/tmp"
            val p = pb.start()
            val out = p.inputStream.bufferedReader().readText().trim()
            val code = p.waitFor()
            val ok = code == 0 && out == "ok"
            if (!ok) Log.w(tag, "bootstrap probe fail (exit=$code out=$out) — toybox")
            ok
        } catch (e: Exception) {
            Log.w(tag, "probe bootstrap failed: $e — системный PATH", e)
            false
        }
    }

    /**
     * Убирает мусор, копящийся при работе: tmp-каталоги (bootstrap, rootfs),
     * apt-кэш .deb (перекачивается заново), старые env-diag. Вызывается на
     * каждом старте команды — дёшево (список + удаление пустого/мусора),
     * зато телефон не забивается десятками МБ мусора (жалоба агента на память).
     */
    private var lastCleanup = 0L
    private fun cleanupRuntimeGarbage() {
        val now = System.currentTimeMillis()
        if (now - lastCleanup < 60_000) return // не чаще раза в минуту
        lastCleanup = now
        val roots = listOf(
            File(prefixDir(), "tmp"),
            File(prefixDir(), "var/cache/apt/archives/partial"),
            File(rootfsDir(), "tmp"),
        )
        for (root in roots) {
            try {
                root.listFiles()?.forEach { f ->
                    try { if (f.isFile) f.delete() else f.deleteRecursively() } catch (_: Exception) {}
                }
            } catch (_: Exception) {}
        }
        // apt-кэш .deb: перекачивается заново при install — хранить незачем.
        try {
            val archives = File(prefixDir(), "var/cache/apt/archives")
            archives.listFiles()?.forEach { f ->
                try { if (f.name.endsWith(".deb") || f.name.endsWith(".diff_Index") || f.name.startsWith(".")) f.delete() } catch (_: Exception) {}
            }
        } catch (_: Exception) {}
    }

    private fun startProcess(cmd: String, cwd: String?): Process {
        val prefix = prefixDir().absolutePath
        val home = homeDir().absolutePath
        // Ленивый фикс apt для уже установленных bootstrap (маркер стоит) —
        // создаёт $PREFIX/etc/apt/apt.conf, sources.list и CA-бандл при первом старте.
        ensureAptConfig(prefix)
        // Периодическая уборка мусора: tmp-каталоги и apt-кэш распухают на малом
        // диске телефона (агент жаловался на память). Дёшево, только каталоги мусора.
        cleanupRuntimeGarbage()
        val mode = detectRuntimeMode()

        // Рабочая папка команды. Проекты агента живут в files/vibe/<id> — команды
        // должны выполняться ВНУТРИ проекта, чтобы относительные пути
        // (write_file/read_file/list_files, mkdir -p и т.п.) попадали в файлы
        // проекта, а не в $HOME. Если переданный cwd не существует — HOME.
        val workDir = when {
            cwd != null && File(cwd).isDirectory -> cwd
            cwd != null -> {
                Log.w(tag, "cwd не существует: $cwd — использую HOME")
                home
            }
            else -> home
        }

        if (mode == "proot") {
            // Полноценный Linux: Alpine rootfs с python3. Home пользователя пробрасываем
            // внутрь /root — файлы проекта и агентские записи остаются видимыми с обеих сторон.
            val tmpDir = File(rootfsDir(), "tmp")
            try { tmpDir.mkdirs() } catch (_: Exception) {}
            val args = ArrayList<String>()
            args.add(prootBin().absolutePath)
            args.add("-0")
            args.add("-r")
            args.add(rootfsDir().absolutePath)
            // Пробрасываем системные каталоги ТОЛЬКО если они существуют на устройстве
            // (на всех Android они есть; на эмуляторах/хосте может не быть).
            for (sys in listOf("/system", "/dev", "/proc", "/sys", "/storage")) {
                if (File(sys).exists()) { args.add("-b"); args.add("$sys:$sys") }
            }
            args.add("-b"); args.add("$home:/root")
            // Проект агента (files/vibe/<id>) пробрасываем 1:1 — внутри rootfs он
            // виден по ТОМУ ЖЕ абсолютному пути, и команда с cwd=проект работает.
            // Если cwd внутри $HOME — отдельный bind не нужен (home уже в /root).
            val projectCwd = workDir != home && File(workDir).isDirectory
            if (projectCwd) {
                args.add("-b"); args.add("$workDir:$workDir")
            }
            // Внутренний cwd proot: пути под $HOME отображаем на /root/…,
            // проекты — как есть (они забинжены 1:1).
            val prootCwd = when {
                workDir.startsWith(home) -> "/root" + workDir.substring(home.length)
                else -> workDir
            }
            args.add("-w"); args.add(prootCwd)
            args.add("/bin/sh"); args.add("-c"); args.add(cmd)
            val pb = ProcessBuilder(args)
            pb.directory(File(workDir))
            pb.environment()["HOME"] = "/root"
            pb.environment()["PATH"] = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
            pb.environment()["TMPDIR"] = "/tmp"
            pb.environment()["TMP"] = "/tmp"
            pb.environment()["SHELL"] = "/bin/sh"
            // ВАЖНО (v2.5.17): Android не имеет /tmp — проot без PROOT_TMP_DIR
            // падает «can't create glue rootfs». Каталог проot — реальный путь
            // приложения, он НЕ внутри rootfs.
            pb.environment()["PROOT_TMP_DIR"] = prootTmpDir()
            // Локаль UTF-8, чтобы Python не падал на ASCII-дефолте
            pb.environment()["LANG"] = "C.UTF-8"
            pb.environment()["LC_ALL"] = "C.UTF-8"
            pb.redirectErrorStream(true)
            return pb.start()
        }

        if (mode == "bootstrap-proot-map") {
            // Termux-bootstrap через проot: подменяем /data/data/com.termux/files/usr
            // на наш PREFIX — apt/dpkg видят «родной» путь и работают (probe подтвердил).
            // ВАЖНО (v2.5.15): ВНУТРИ маппера существуют ТОЛЬКО забинженные пути —
            // реальный путь /data/user/0/app.aso.zmobile/... там НЕ существует.
            // Поэтому HOME/TMPDIR/APT_CONFIG указываем на ВНУТРЕННИЙ путь
            // $termuxPrefix/... (через -b он виден как наш каталог).
            // НЕ используем self-bind prefix:prefix — proot падает на bind onto itself.
            val termuxPrefix = "/data/data/com.termux/files/usr"
            val args = ArrayList<String>()
            args.add(prootBin().absolutePath); args.add("-0")
            args.add("-b"); args.add("${prefixDir().absolutePath}:$termuxPrefix")
            args.add("-b"); args.add("${homeDir().absolutePath}:${termuxPrefix}/home")
            for (sys in listOf("/system", "/dev", "/proc", "/sys", "/storage")) {
                if (File(sys).exists()) { args.add("-b"); args.add("$sys:$sys") }
            }
            // Проект агента (files/vibe/<id>) пробрасываем 1:1 — внутри rootfs он
            // виден по ТОМУ ЖЕ абсолютному пути, и команда с cwd=проект работает.
            val projectCwd = workDir != home && File(workDir).isDirectory
            if (projectCwd) {
                args.add("-b"); args.add("$workDir:$workDir")
            }
            // Рабочий каталог: внутри маппера $HOME отображается на $termuxPrefix/home
            val mapCwd = when {
                workDir.startsWith(home) -> "$termuxPrefix/home" + workDir.substring(home.length)
                else -> workDir
            }
            args.add("-w"); args.add(mapCwd)
            args.add("$termuxPrefix/bin/bash"); args.add("-c"); args.add(cmd)
            val pb = ProcessBuilder(args)
            pb.directory(File(workDir))
            // Внутри маппера PREFIX — «родной» Termux-путь (апт зашит на него),
            // LD_LIBRARY_PATH — наш lib, доступный по этому пути через -b биндинг.
            pb.environment()["PREFIX"] = termuxPrefix
            pb.environment()["TERMUX_PREFIX"] = termuxPrefix
            pb.environment()["HOME"] = "$termuxPrefix/home"
            pb.environment()["PATH"] = "$termuxPrefix/bin:$termuxPrefix/bin/applets:/system/bin:/system/xbin:/product/bin"
            pb.environment()["LD_LIBRARY_PATH"] = "$termuxPrefix/lib"
            // ВАЖНО (v2.5.17): Android не имеет /tmp — проot без PROOT_TMP_DIR
            // падает «can't create glue rootfs». Каталог проot — реальный путь
            // приложения (НЕ виртуальный $termuxPrefix — проot пишет его на хосте).
            pb.environment()["PROOT_TMP_DIR"] = prootTmpDir()
            // apt: конфиг читается из ВНУТРЕННЕГО пути (Dir в нём тоже внутренний —
            // см. ensureAptConfig); TLS-сертификаты — тоже через внутренний путь.
            pb.environment()["APT_CONFIG"] = "$termuxPrefix/etc/apt/apt.conf"
            val certPem = File(prefixDir().absolutePath, "etc/tls/cert.pem")
            if (certPem.exists()) pb.environment()["SSL_CERT_FILE"] = "$termuxPrefix/etc/tls/cert.pem"
            val tmpDir = File(prefixDir(), "tmp")
            try { tmpDir.mkdirs() } catch (_: Exception) {}
            pb.environment()["TMPDIR"] = "$termuxPrefix/tmp"
            pb.environment()["TMP"] = "$termuxPrefix/tmp"
            pb.environment()["LANG"] = "C.UTF-8"
            pb.environment()["LC_ALL"] = "C.UTF-8"
            pb.redirectErrorStream(true)
            return pb.start()
        }

        val useBootstrap = mode == "bootstrap"
        // bin/bash ВМЕСТО bin/sh: sh — симлинк из SYMLINKS.txt, на части устройств
        // не создаётся (пропуск symlink'а) → команды падали 127 даже при живом
        // Termux-style bootstrap. bash — реальный файл, всегда на месте.
        val shell = if (useBootstrap) "$prefix/bin/bash" else "/system/bin/sh"
        val shellFallback = "/system/bin/sh"

        // Системные пути Android: toybox-команды (ls, mkdir, sed, find, tar, ps…)
        // работают без нашей песочницы. Если bootstrap исполняем — его bin/ идёт
        // ПЕРВЫМ (bash/apt/python), иначе системный PATH без usr/bin (SELinux).
        val sysPath = "/system/bin:/system/xbin:/product/bin:/apex/com.android.runtime/bin:" +
            "/apex/com.android.art/bin:/system_ext/bin:/odm/bin:/vendor/bin:/vendor/xbin"
        val path = if (useBootstrap) "$prefix/bin:$prefix/bin/applets:$sysPath" else sysPath

        if (useBootstrap && !File(shell).exists()) {
            // совсем старая установка без bash — тащим из toybox
            return ProcessBuilder("/system/bin/sh", "-c", cmd).apply {
                directory(File(workDir))
                environment()["HOME"] = home
                environment()["PATH"] = sysPath
            }.start()
        }

        val pb = ProcessBuilder(listOf(shell, "-c", cmd))
        pb.directory(File(workDir))
        pb.environment()["PREFIX"] = prefix
        pb.environment()["TERMUX_PREFIX"] = prefix
        pb.environment()["HOME"] = home
        pb.environment()["PATH"] = path
        // LD_LIBRARY_PATH указываем только когда bootstrap исполняем: системные
        // toybox-бинарники не зависят от наших lib/, а чужие lib впереди могут поломать их.
        if (useBootstrap) pb.environment()["LD_LIBRARY_PATH"] = "$prefix/lib"
        // ВАЖНО (v2.5.15): НЕ ставим LD_PRELOAD-маппер (pathmap). Он транслирует
        // пути на /data/data/com.termux/files/usr, к которому у приложения НЕТ
        // доступа (SELinux) → apt падал с Permission denied. Рабочие механизмы —
        // проot/Alpine rootfs и bootstrap-proot-map (см. ветки выше), здесь —
        // только прямой bootstrap без мапперов.
        // apt (Termux-сборка) зашит на /data/data/com.termux/files/usr — перенаправляем
        // его конфиг на наш PREFIX через APT_CONFIG (см. ensureAptConfig).
        if (useBootstrap) pb.environment()["APT_CONFIG"] = "$prefix/etc/apt/apt.conf"
        // CA-бандл из системных сертификатов Android (если собран) — для https-репозитория.
        if (useBootstrap) {
            val certPem = File(prefix, "etc/tls/cert.pem")
            if (certPem.exists()) pb.environment()["SSL_CERT_FILE"] = certPem.absolutePath
        }
        // Android-песочница: /tmp как такового нет — даём свой (иначе bash/apt падают).
        val tmpDir = File(prefixDir(), "tmp")
        try { tmpDir.mkdirs() } catch (_: Exception) {}
        pb.environment()["TMPDIR"] = tmpDir.absolutePath
        pb.environment()["TMP"] = tmpDir.absolutePath
        pb.redirectErrorStream(true)
        return try {
            pb.start()
        } catch (e: Exception) {
            // bash не запустился (повреждён/не X) — пробуем системный sh.
            val fb = ProcessBuilder(shellFallback, "-c", cmd)
            fb.directory(pb.directory())
            fb.environment().putAll(pb.environment())
            fb.redirectErrorStream(true)
            fb.start()
        }
    }

    // java.lang.Process.pid() — Java 9+, в Android SDK нет. Берём PID рефлексией
    // к приватному полю `pid` реализации (ProcessImpl на ART), как это делает Termux.
    private fun safePid(proc: Process): Int = try {
        val f = proc.javaClass.getDeclaredField("pid")
        f.isAccessible = true
        f.getInt(proc)
    } catch (e: Exception) { 0 }

    private fun streamOutput(id: Int, proc: Process) {
        GlobalScope.launch(Dispatchers.IO) {
            try {
                val reader = proc.inputStream.bufferedReader()
                val buf = CharArray(2048)
                val sb = StringBuilder()
                while (true) {
                    val n = reader.read(buf)
                    if (n <= 0) break
                    sb.append(buf, 0, n)
                    if (sb.length >= 2048) {
                        val chunk = sb.toString()
                        sb.setLength(0)
                        sendOnMain("onOutput", id, chunk)
                    }
                }
                if (sb.isNotEmpty()) sendOnMain("onOutput", id, sb.toString())
                val code = proc.waitFor()
                sendOnMain("onExit", id, "", code)
            } catch (e: Exception) {
                sendOnMain("onExit", id, "", -1)
            } finally {
                sessions.remove(id)
            }
        }
    }

    private fun sendOnMain(event: String, id: Int, data: String, code: Int = 0) {
        GlobalScope.launch(Dispatchers.Main) {
            if (event == "onOutput") sendEvent("onOutput", mapOf("sessionId" to id, "data" to data))
            else sendEvent("onExit", mapOf("sessionId" to id, "code" to code))
        }
    }
}