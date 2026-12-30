package dev.hextrail.mobile.pinnedtransport

import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

private class PinnedTransportException(code: String, message: String, cause: Throwable? = null) :
  CodedException(code, message, cause)

class HextrailPinnedTransportModule : Module() {
  private val clients = ConcurrentHashMap<String, OkHttpClient>()
  private val calls = ConcurrentHashMap<String, Call>()
  private val sockets = ConcurrentHashMap<String, WebSocket>()

  override fun definition() = ModuleDefinition {
    Name("HextrailPinnedTransport")

    Events(EVENT_OPEN, EVENT_MESSAGE, EVENT_CLOSE)

    AsyncFunction("request") { requestId: String, url: String, method: String, headers: Map<String, String>, body: String?, spkiFp: String, promise: Promise ->
      val call = try {
        requireScheme(url, "https://")
        val request = Request.Builder()
          .url(url)
          .apply { headers.forEach { (name, value) -> header(name, value) } }
          // A byte body keeps the caller's Content-Type exactly as given.
          .method(method, body?.toByteArray(Charsets.UTF_8)?.toRequestBody())
          .build()
        clientFor(spkiFp).newCall(request)
      } catch (e: IllegalArgumentException) {
        promise.reject(PinnedTransportException("ERR_INVALID_REQUEST", e.message ?: "Invalid request", e))
        return@AsyncFunction
      }

      calls[requestId] = call
      call.enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) {
          calls.remove(requestId)
          promise.reject(toException(e))
        }

        override fun onResponse(call: Call, response: Response) {
          try {
            val result = response.use {
              mapOf(
                "status" to it.code,
                "headers" to it.headers.names().associateWith { name -> it.headers.values(name).joinToString(", ") },
                "body" to (it.body?.string() ?: "")
              )
            }
            promise.resolve(result)
          } catch (e: IOException) {
            promise.reject(toException(e))
          } finally {
            calls.remove(requestId)
          }
        }
      })
    }

    Function("cancelRequest") { requestId: String ->
      calls.remove(requestId)?.cancel()
      Unit
    }

    Function("openSocket") { socketId: String, url: String, headers: Map<String, String>, spkiFp: String ->
      try {
        requireScheme(url, "wss://")
        val request = Request.Builder()
          .url(url)
          .apply { headers.forEach { (name, value) -> header(name, value) } }
          .build()
        val listener = SocketListener(socketId)
        sockets[socketId] = clientFor(spkiFp).newWebSocket(request, listener)
        // The connection can fail before the line above stores it.
        if (listener.closed.get()) sockets.remove(socketId)
      } catch (e: IllegalArgumentException) {
        throw PinnedTransportException("ERR_INVALID_REQUEST", e.message ?: "Invalid request", e)
      }
    }

    Function("sendSocket") { socketId: String, data: String ->
      sockets[socketId]?.send(data) ?: false
    }

    Function("closeSocket") { socketId: String, code: Int, reason: String ->
      sockets[socketId]?.close(code, reason) ?: false
    }

    OnDestroy {
      calls.values.forEach { it.cancel() }
      sockets.values.forEach { it.cancel() }
      calls.clear()
      sockets.clear()
    }
  }

  private fun clientFor(spkiFp: String): OkHttpClient =
    clients.getOrPut(spkiFp) { SpkiPin(spkiFp).buildClient() }

  private inner class SocketListener(private val socketId: String) : WebSocketListener() {
    val closed = AtomicBoolean(false)

    override fun onOpen(webSocket: WebSocket, response: Response) {
      sendEvent(EVENT_OPEN, mapOf("socketId" to socketId))
    }

    override fun onMessage(webSocket: WebSocket, text: String) {
      sendEvent(EVENT_MESSAGE, mapOf("socketId" to socketId, "data" to text))
    }

    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
      webSocket.close(1000, null)
      emitClose(code, reason)
    }

    override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = emitClose(code, reason)

    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
      val reason = response?.let { "WebSocket upgrade failed with HTTP ${it.code}" } ?: describe(t)
      emitClose(1006, reason)
    }

    /** The server's close reaches both onClosing and onClosed; report only the first. */
    private fun emitClose(code: Int, reason: String) {
      if (closed.compareAndSet(false, true)) {
        sockets.remove(socketId)
        sendEvent(EVENT_CLOSE, mapOf("socketId" to socketId, "code" to code, "reason" to reason))
      }
    }
  }

  private companion object {
    const val EVENT_OPEN = "onSocketOpen"
    const val EVENT_MESSAGE = "onSocketMessage"
    const val EVENT_CLOSE = "onSocketClose"

    fun requireScheme(url: String, scheme: String) =
      require(url.startsWith(scheme, ignoreCase = true)) { "URL must use $scheme" }

    fun isPinMismatch(t: Throwable): Boolean =
      generateSequence(t) { it.cause }.take(10).any { it is SpkiMismatchException }

    fun describe(t: Throwable): String =
      if (isPinMismatch(t)) "SPKI fingerprint mismatch" else t.message ?: "Connection failed"

    fun toException(e: IOException) = PinnedTransportException(
      if (isPinMismatch(e)) "ERR_SPKI_MISMATCH" else "ERR_NETWORK",
      describe(e),
      e
    )
  }
}
