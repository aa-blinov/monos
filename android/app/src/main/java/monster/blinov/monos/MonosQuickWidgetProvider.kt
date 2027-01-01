package monster.blinov.monos

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.view.View
import android.widget.RemoteViews
import org.json.JSONObject

class MonosQuickWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        for (appWidgetId in appWidgetIds) {
            updateWidget(context, appWidgetManager, appWidgetId)
        }
    }

    companion object {
        private const val PREFS = "monos_widget"
        private const val KEY_JSON = "data_json"

        fun saveAndRefresh(context: Context, json: String) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_JSON, json)
                .apply()
            val mgr = AppWidgetManager.getInstance(context)
            val ids = mgr.getAppWidgetIds(ComponentName(context, MonosQuickWidgetProvider::class.java))
            for (id in ids) updateWidget(context, mgr, id)
        }

        private fun openUrlIntent(context: Context, url: String, reqCode: Int): PendingIntent {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url), context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            }
            return PendingIntent.getActivity(
                context,
                reqCode,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }

        private fun updateWidget(context: Context, mgr: AppWidgetManager, appWidgetId: Int) {
            val views = RemoteViews(context.packageName, R.layout.widget_monos_quick)
            val base = BuildConfig.MONOS_BASE_URL
            views.setOnClickPendingIntent(R.id.widget_btn_new, openUrlIntent(context, "$base/?action=new", 101))
            views.setOnClickPendingIntent(R.id.widget_btn_voice, openUrlIntent(context, "$base/?action=voice", 102))
            views.setOnClickPendingIntent(R.id.widget_btn_tasks, openUrlIntent(context, "$base/tasks", 103))

            val rowIds = listOf(R.id.widget_item_1, R.id.widget_item_2, R.id.widget_item_3)
            for (rowId in rowIds) views.setViewVisibility(rowId, View.GONE)

            val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_JSON, null)
            if (!raw.isNullOrBlank()) {
                runCatching {
                    val obj = JSONObject(raw)
                    val items = obj.optJSONArray("items")
                    if (items != null) {
                        val count = minOf(items.length(), rowIds.size)
                        for (i in 0 until count) {
                            val item = items.optJSONObject(i) ?: continue
                            val title = item.optString("title", "").trim()
                            val path = item.optString("path", "").trim()
                            if (title.isEmpty()) continue
                            views.setTextViewText(rowIds[i], title)
                            views.setViewVisibility(rowIds[i], View.VISIBLE)
                            val target = if (path.startsWith("http")) path else "$base/${path.trimStart('/')}"
                            views.setOnClickPendingIntent(rowIds[i], openUrlIntent(context, target, 200 + i))
                        }
                    }
                }
            }

            mgr.updateAppWidget(appWidgetId, views)
        }
    }
}
