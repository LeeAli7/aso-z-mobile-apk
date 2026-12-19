package expo.modules.aso

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * AsoApprovalReceiver — кнопки «Разрешить» / «Отклонить» в системном
 * уведомлении о запросе подтверждения. Работает без JS: решение пишется в
 * приватные SharedPreferences, а JS-zаявка забирает его через
 * takeApprovalDecision. Действия принимаются только для известных id и
 * только со значениями once/deny.
 */
class AsoApprovalReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION = "expo.modules.aso.APPROVAL_DECISION"
        const val PREFS = "aso_approval_decisions"
        const val EXTRA_ID = "approvalId"
        const val EXTRA_DECISION = "decision"

        /** Мост в работающий JS: решение приходит событием, а не опросом
         *  setInterval — React Native ставит таймеры на паузу в фоне. */
        @Volatile var onDecision: ((String, String) -> Unit)? = null

        fun notificationId(approvalId: String): Int = ("approval:" + approvalId).hashCode()
    }

    override fun onReceive(ctx: Context, intent: Intent?) {
        try {
            if (intent?.action != ACTION) return
            val id = intent.getStringExtra(EXTRA_ID) ?: return
            val decision = intent.getStringExtra(EXTRA_DECISION) ?: return
            if (decision != "once" && decision != "deny") return
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putString(id, decision)
                .apply()
            val mgr = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            mgr.cancel(notificationId(id))
            try {
                onDecision?.invoke(id, decision)
            } catch (e: Exception) {
                Log.w("AsoRuntime", "approval event failed: $e")
            }
        } catch (e: Exception) {
            Log.w("AsoRuntime", "approval action failed: $e")
        }
    }
}
