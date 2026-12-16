package com.zevsight.reactnative

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.Process
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.Collections
import java.util.IdentityHashMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.system.exitProcess

/**
 * Native crashes on Android. Installed when the app starts (before any JS
 * runs): an uncaught-exception handler for Java and Kotlin, and a signal
 * handler for crashes in native code. Each crash is written as a file in
 * the app's private files and read by the JS side on the next launch.
 */
internal object CrashStore {
  private const val MAX_REPORTS = 10
  private const val MAX_REPORT_BYTES = 1L shl 20
  private const val MAX_AGE_MS = 30L * 24 * 60 * 60 * 1000
  private const val JS_FATAL = "com.facebook.react.common.JavascriptException"

  private val installed = AtomicBoolean(false)
  @Volatile private var dir: File? = null
  @Volatile private var scope: String = ""
  @Volatile private var signals = false

  fun install(context: Context) {
    if (!installed.compareAndSet(false, true)) return
    val d = File(context.filesDir, "zevsight/crashes")
    if (!d.isDirectory && !d.mkdirs()) return
    dir = d

    val previous = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { thread, error ->
      try {
        writeJava(thread, error)
      } catch (_: Throwable) {
      }
      if (previous != null) {
        previous.uncaughtException(thread, error)
      } else {
        Process.killProcess(Process.myPid())
        exitProcess(10)
      }
    }

    signals = try {
      System.loadLibrary("zevsight-crash")
      NativeCrashes.install(d.absolutePath + "/")
      true
    } catch (_: Throwable) {
      false
    }
  }

  fun setScope(value: String) {
    scope = value
    if (signals) {
      try {
        NativeCrashes.setScope(value)
      } catch (_: Throwable) {
      }
    }
  }

  // ---- writing (at crash time)

  private fun writeJava(thread: Thread, error: Throwable) {
    val d = dir ?: return
    val exceptions = JSONArray()
    val seen = Collections.newSetFromMap(IdentityHashMap<Throwable, Boolean>())
    var e: Throwable? = error
    while (e != null && exceptions.length() < 5 && seen.add(e)) {
      // A fatal JS error: the JS side sent it already, with its JS stack.
      if (e.javaClass.name == JS_FATAL) return
      val frames = JSONArray()
      for (f in e.stackTrace.take(100)) {
        val o = JSONObject().put("module", f.className).put("function", f.methodName)
        f.fileName?.let { o.put("file", it) }
        if (f.lineNumber > 0) o.put("line", f.lineNumber)
        frames.put(o)
      }
      val x = JSONObject().put("type", e.javaClass.name).put("frames", frames)
      e.message?.let { x.put("value", it.take(8192)) }
      exceptions.put(x)
      e = e.cause
    }
    val now = System.currentTimeMillis()
    val report = JSONObject()
      .put("kind", "java")
      .put("ts", now)
      .put("thread", thread.name)
      .put("exceptions", exceptions)
      .put("scope", scope)
    val tmp = File(d, "java-$now.tmp")
    tmp.writeText(report.toString())
    tmp.renameTo(File(d, "java-$now.json"))
  }

  // ---- reading (next launch)

  fun take(): List<Map<String, String>> {
    val d = dir ?: return emptyList()
    val files = d.listFiles()?.sortedBy { it.lastModified() } ?: return emptyList()
    val now = System.currentTimeMillis()
    val out = ArrayList<Map<String, String>>()
    for (f in files) {
      val keep = (f.name.endsWith(".json") || f.name.endsWith(".sig")) &&
        f.length() in 1..MAX_REPORT_BYTES &&
        now - f.lastModified() < MAX_AGE_MS
      if (!keep) {
        // Unreadable, too old, or a write the crash cut short.
        if (!f.name.endsWith(".tmp") || now - f.lastModified() > 60_000) f.delete()
        continue
      }
      val report = try {
        if (f.name.endsWith(".sig")) signalReport(f.readText()) else f.readText()
      } catch (_: Throwable) {
        null
      }
      if (report == null) {
        f.delete()
        continue
      }
      out.add(mapOf("id" to f.name, "report" to report))
    }
    // The newest MAX_REPORTS; older ones are dropped.
    while (out.size > MAX_REPORTS) delete(out.removeAt(0)["id"]!!)
    return out
  }

  fun delete(id: String) {
    val d = dir ?: return
    if (id.contains('/') || id.startsWith(".")) return
    File(d, id).delete()
  }

  /** The signal handler's text report as JSON (see zevsight_crash.c). */
  internal fun signalReport(text: String): String? {
    if (!text.startsWith("zevsight-signal 1\n")) return null
    val at = text.indexOf("\nscope\n")
    val head = if (at >= 0) text.substring(0, at) else text
    val scopeText = if (at >= 0) text.substring(at + 7) else ""
    val signal = JSONObject()
    val frames = JSONArray()
    val report = JSONObject().put("kind", "signal")
    for (line in head.lineSequence()) {
      val sp = line.indexOf(' ')
      if (sp < 0) continue
      val key = line.substring(0, sp)
      val value = line.substring(sp + 1)
      when (key) {
        "signal" -> value.toIntOrNull()?.let { signal.put("number", it) }
        "name" -> signal.put("name", value)
        "code" -> value.toIntOrNull()?.let { signal.put("code", it) }
        "addr" -> signal.put("addr", value)
        "time" -> value.toLongOrNull()?.let { report.put("ts", it) }
        "thread" -> if (value.isNotBlank()) report.put("thread", value)
        "frame" -> {
          val parts = value.split('\t')
          val f = JSONObject().put("addr", parts[0])
          parts.getOrNull(1)?.takeIf { it.isNotEmpty() }?.let { f.put("image", it) }
          parts.getOrNull(2)?.takeIf { it.isNotEmpty() }?.let { f.put("symbol", it) }
          frames.put(f)
        }
      }
    }
    return report.put("signal", signal).put("frames", frames).put("scope", scopeText).toString()
  }

  /** Crashes the app, to try the setup: a Java exception or a native SIGSEGV. */
  fun crash(kind: String) {
    Handler(Looper.getMainLooper()).post {
      if (kind == "signal" && signals) NativeCrashes.crash()
      throw RuntimeException("ZevSight test crash (nativeCrash)")
    }
  }
}
