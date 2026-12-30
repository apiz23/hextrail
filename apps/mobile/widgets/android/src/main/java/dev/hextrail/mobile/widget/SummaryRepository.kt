package dev.hextrail.mobile.widget

import android.content.Context
import android.content.SharedPreferences
import android.net.Network
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.URL
import java.net.UnknownHostException
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

/**
 * Abstraction for reading/writing the scoped `status:read` widget token securely.
 * Never store the token in plain `SharedPreferences`.
 */
interface WidgetTokenStore {
    fun readToken(): String?
    fun writeToken(token: String)
    fun clearToken()
}

/**
 * Android Keystore AES-256-GCM encrypted token store.
 * Encrypts the widget token using a non-exportable hardware-backed Keystore key
 * and persists only `iv || ciphertext` in a private SharedPreferences file.
 */
class KeystoreWidgetTokenStore(context: Context) : WidgetTokenStore {
    private val securePrefs: SharedPreferences =
        context.applicationContext.getSharedPreferences(
            HextrailWidgetConfigKeys.SECURE_PREFS_NAME,
            Context.MODE_PRIVATE,
        )

    override fun readToken(): String? {
        val encoded = securePrefs.getString(HextrailWidgetConfigKeys.KEY_WIDGET_TOKEN, null)
            ?: return null
        return runCatching {
            val combined = Base64.decode(encoded, Base64.NO_WRAP)
            if (combined.size <= GCM_IV_BYTES) return null
            val iv = combined.copyOfRange(0, GCM_IV_BYTES)
            val ciphertext = combined.copyOfRange(GCM_IV_BYTES, combined.size)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateSecretKey(), GCMParameterSpec(GCM_TAG_BITS, iv))
            val plain = String(cipher.doFinal(ciphertext), Charsets.UTF_8).trim()
            plain.ifEmpty { null }
        }.getOrNull()
    }

    override fun writeToken(token: String) {
        val trimmed = token.trim()
        require(trimmed.isNotEmpty()) { "widgetToken must not be blank" }
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateSecretKey())
        val iv = cipher.iv
        val ciphertext = cipher.doFinal(trimmed.toByteArray(Charsets.UTF_8))
        val combined = ByteArray(iv.size + ciphertext.size)
        System.arraycopy(iv, 0, combined, 0, iv.size)
        System.arraycopy(ciphertext, 0, combined, iv.size, ciphertext.size)
        securePrefs.edit()
            .putString(
                HextrailWidgetConfigKeys.KEY_WIDGET_TOKEN,
                Base64.encodeToString(combined, Base64.NO_WRAP),
            )
            .apply()
    }

    override fun clearToken() {
        securePrefs.edit().remove(HextrailWidgetConfigKeys.KEY_WIDGET_TOKEN).apply()
    }

    private fun getOrCreateSecretKey(): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = keyStore.getKey(HextrailWidgetConfigKeys.KEYSTORE_ALIAS, null) as? SecretKey
        if (existing != null) return existing

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            HextrailWidgetConfigKeys.KEYSTORE_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val GCM_IV_BYTES = 12
        private const val GCM_TAG_BITS = 128
    }
}

data class WidgetConfig(
    val tsUrl: String,
    val lanUrl: String?,
    val spkiFingerprint: String?,
    val hostName: String?,
    val widgetToken: String,
)

/**
 * Fetches and caches `GET /api/summary` for Jetpack Glance widgets.
 *
 * - Authenticates with `Authorization: Bearer <widgetToken>` (`status:read`).
 * - Supports `ETag` / `If-None-Match` (`304 Not Modified`).
 * - Sends requests only over the Wi-Fi or Ethernet network the host is attached to
 *   ([LocalNetwork]); anywhere else widgets keep the last saved summary.
 * - Requires HTTPS and verifies leaf SPKI SHA-256 fingerprint when configured.
 * - Fails closed on missing token or `401`/`403` (clears cached thread data).
 */
class SummaryRepository(
    context: Context,
    private val tokenStore: WidgetTokenStore = KeystoreWidgetTokenStore(context),
) {
    private val appContext = context.applicationContext
    private val prefs: SharedPreferences =
        appContext.getSharedPreferences(
            HextrailWidgetConfigKeys.PREFS_NAME,
            Context.MODE_PRIVATE,
        )

    fun loadCachedSnapshot(): WidgetSnapshot {
        val hostName = prefs.getString(HextrailWidgetConfigKeys.KEY_HOST_NAME, null) ?: "Host"
        if (prefs.getBoolean(HextrailWidgetConfigKeys.KEY_AUTH_FAILED, false)) {
            return WidgetSnapshot.unconfigured(hostName)
        }
        val tsUrl = prefs.getString(HextrailWidgetConfigKeys.KEY_TS_URL, null)
        val token = tokenStore.readToken()
        if (tsUrl.isNullOrBlank() || token.isNullOrBlank()) {
            return WidgetSnapshot.unconfigured(hostName)
        }
        val cached = readCachedSummary()
        val offNetwork = prefs.getBoolean(HextrailWidgetConfigKeys.KEY_OFF_NETWORK, false)
        return if (cached != null) {
            WidgetSnapshot(
                summary = cached.first,
                fallbackHostName = cached.first.host.name,
                lastFetchedAtMs = cached.second,
                connectionRefused = false,
                authRequired = false,
                offNetwork = offNetwork,
            )
        } else {
            WidgetSnapshot.hostAsleep(cached = null, fallbackHostName = hostName, lastFetchedAtMs = null)
                .copy(offNetwork = offNetwork)
        }
    }

    suspend fun refresh(nowMs: Long = System.currentTimeMillis()): WidgetSnapshot =
        withContext(Dispatchers.IO) {
            val config = loadConfig()
                ?: return@withContext WidgetSnapshot.unconfigured(cachedHostName())

            val cached = readCachedSummary()
            val etag = prefs.getString(HextrailWidgetConfigKeys.KEY_ETAG, null)
            val endpoints = listOfNotNull(config.lanUrl, config.tsUrl).distinct().mapNotNull { url ->
                LocalNetwork.findFor(appContext, URL(url).host)?.let { network -> url to network }
            }
            prefs.edit()
                .putBoolean(HextrailWidgetConfigKeys.KEY_OFF_NETWORK, endpoints.isEmpty())
                .apply()
            if (endpoints.isEmpty()) {
                return@withContext loadCachedSnapshot()
            }

            var sawConnectionRefused = false

            for ((baseUrl, network) in endpoints) {
                when (
                    val outcome = requestSummary(
                        baseUrl = baseUrl,
                        token = config.widgetToken,
                        spkiFingerprint = config.spkiFingerprint,
                        etag = etag,
                        network = network,
                    )
                ) {
                    is FetchOutcome.Fresh -> {
                        saveSummary(outcome.summary, outcome.rawJson, outcome.etag, nowMs)
                        return@withContext WidgetSnapshot(
                            summary = outcome.summary,
                            fallbackHostName = outcome.summary.host.name,
                            lastFetchedAtMs = nowMs,
                            connectionRefused = false,
                            authRequired = false,
                        )
                    }

                    is FetchOutcome.NotModified -> {
                        touchNotModified(outcome.etag, nowMs)
                        if (cached != null) {
                            return@withContext WidgetSnapshot(
                                summary = cached.first,
                                fallbackHostName = cached.first.host.name,
                                lastFetchedAtMs = nowMs,
                                connectionRefused = false,
                                authRequired = false,
                            )
                        }
                    }

                    FetchOutcome.Unauthorized -> {
                        markAuthFailed()
                        return@withContext WidgetSnapshot.unconfigured(config.hostName ?: cachedHostName())
                    }

                    FetchOutcome.ConnectionRefused -> {
                        sawConnectionRefused = true
                    }

                    FetchOutcome.TransientFailure -> Unit
                }
            }

            if (sawConnectionRefused) {
                return@withContext WidgetSnapshot.hostAsleep(
                    cached = cached?.first,
                    fallbackHostName = config.hostName ?: cachedHostName(),
                    lastFetchedAtMs = cached?.second,
                )
            }

            if (cached != null) {
                return@withContext WidgetSnapshot(
                    summary = cached.first,
                    fallbackHostName = config.hostName ?: cached.first.host.name,
                    lastFetchedAtMs = cached.second,
                    connectionRefused = false,
                    authRequired = false,
                )
            }

            WidgetSnapshot.hostAsleep(
                cached = null,
                fallbackHostName = config.hostName ?: cachedHostName(),
                lastFetchedAtMs = null,
            )
        }

    /** Clears all non-secret metadata, cached summary, and encrypted widget token (used on revoke). */
    fun clearAll() {
        tokenStore.clearToken()
        prefs.edit().clear().apply()
    }

    private fun loadConfig(): WidgetConfig? {
        if (prefs.getBoolean(HextrailWidgetConfigKeys.KEY_AUTH_FAILED, false)) {
            return null
        }
        val tsUrl = validateHttpsUrl(prefs.getString(HextrailWidgetConfigKeys.KEY_TS_URL, null))
            ?: return null
        val token = tokenStore.readToken() ?: return null
        val lanUrl = validateHttpsUrl(prefs.getString(HextrailWidgetConfigKeys.KEY_LAN_URL, null))
        val spkiFp = prefs.getString(HextrailWidgetConfigKeys.KEY_SPKI_FP, null)
        val hostName = prefs.getString(HextrailWidgetConfigKeys.KEY_HOST_NAME, null)
        return WidgetConfig(
            tsUrl = tsUrl,
            lanUrl = lanUrl,
            spkiFingerprint = spkiFp,
            hostName = hostName,
            widgetToken = token,
        )
    }

    private fun cachedHostName(): String =
        prefs.getString(HextrailWidgetConfigKeys.KEY_HOST_NAME, null) ?: "Host"

    private fun readCachedSummary(): Pair<SummaryResponse, Long>? {
        if (prefs.getBoolean(HextrailWidgetConfigKeys.KEY_AUTH_FAILED, false)) return null
        val raw = prefs.getString(HextrailWidgetConfigKeys.KEY_LAST_SUMMARY_JSON, null) ?: return null
        val fetchedAt = prefs.getLong(HextrailWidgetConfigKeys.KEY_LAST_FETCHED_AT_MS, 0L)
        if (fetchedAt <= 0L) return null
        val parsed = runCatching { parseSummaryJson(raw) }.getOrNull() ?: return null
        return parsed to fetchedAt
    }

    private fun saveSummary(summary: SummaryResponse, rawJson: String, etag: String?, fetchedAtMs: Long) {
        prefs.edit()
            .putString(HextrailWidgetConfigKeys.KEY_LAST_SUMMARY_JSON, rawJson)
            .putString(HextrailWidgetConfigKeys.KEY_HOST_NAME, summary.host.name)
            .putLong(HextrailWidgetConfigKeys.KEY_LAST_FETCHED_AT_MS, fetchedAtMs)
            .putBoolean(HextrailWidgetConfigKeys.KEY_AUTH_FAILED, false)
            .apply {
                if (!etag.isNullOrBlank()) {
                    putString(HextrailWidgetConfigKeys.KEY_ETAG, etag)
                }
            }
            .apply()
    }

    private fun touchNotModified(etag: String?, fetchedAtMs: Long) {
        prefs.edit()
            .putLong(HextrailWidgetConfigKeys.KEY_LAST_FETCHED_AT_MS, fetchedAtMs)
            .putBoolean(HextrailWidgetConfigKeys.KEY_AUTH_FAILED, false)
            .apply {
                if (!etag.isNullOrBlank()) {
                    putString(HextrailWidgetConfigKeys.KEY_ETAG, etag)
                }
            }
            .apply()
    }

    private fun markAuthFailed() {
        prefs.edit()
            .remove(HextrailWidgetConfigKeys.KEY_LAST_SUMMARY_JSON)
            .remove(HextrailWidgetConfigKeys.KEY_ETAG)
            .remove(HextrailWidgetConfigKeys.KEY_LAST_FETCHED_AT_MS)
            .putBoolean(HextrailWidgetConfigKeys.KEY_AUTH_FAILED, true)
            .apply()
    }

    private sealed class FetchOutcome {
        data class Fresh(val summary: SummaryResponse, val rawJson: String, val etag: String?) : FetchOutcome()
        data class NotModified(val etag: String?) : FetchOutcome()
        data object Unauthorized : FetchOutcome()
        data object ConnectionRefused : FetchOutcome()
        data object TransientFailure : FetchOutcome()
    }

    private fun requestSummary(
        baseUrl: String,
        token: String,
        spkiFingerprint: String?,
        etag: String?,
        network: Network,
    ): FetchOutcome {
        val summaryUrl = buildSummaryUrl(baseUrl) ?: return FetchOutcome.TransientFailure
        var conn: HttpsURLConnection? = null
        return try {
            conn = (network.openConnection(summaryUrl) as? HttpsURLConnection)
                ?: return FetchOutcome.TransientFailure
            conn.requestMethod = "GET"
            conn.connectTimeout = LAN_TIMEOUT_MS
            conn.readTimeout = LAN_TIMEOUT_MS
            conn.useCaches = false
            conn.instanceFollowRedirects = false
            conn.setRequestProperty("Authorization", "Bearer $token")
            conn.setRequestProperty("Accept", "application/json")
            if (!etag.isNullOrBlank()) {
                conn.setRequestProperty("If-None-Match", etag)
            }
            // Do not send Origin header (`agentd` rejects any request with Origin).
            if (!spkiFingerprint.isNullOrBlank()) {
                conn.sslSocketFactory = SpkiPinningSocketFactory.create(spkiFingerprint)
            }

            val code = conn.responseCode
            val responseEtag = conn.getHeaderField("ETag")
            when (code) {
                200 -> {
                    val bodyBytes = readBoundedBytes(conn.inputStream, MAX_SUMMARY_BODY_BYTES)
                        ?: return FetchOutcome.TransientFailure
                    val rawJson = String(bodyBytes, Charsets.UTF_8)
                    val parsed = parseSummaryJson(rawJson)
                    FetchOutcome.Fresh(parsed, rawJson, responseEtag)
                }

                304 -> FetchOutcome.NotModified(responseEtag)
                401, 403 -> FetchOutcome.Unauthorized
                else -> FetchOutcome.TransientFailure
            }
        } catch (e: ConnectException) {
            FetchOutcome.ConnectionRefused
        } catch (e: NoRouteToHostException) {
            FetchOutcome.ConnectionRefused
        } catch (e: UnknownHostException) {
            FetchOutcome.ConnectionRefused
        } catch (_: Exception) {
            FetchOutcome.TransientFailure
        } finally {
            conn?.disconnect()
        }
    }

    private fun buildSummaryUrl(baseUrl: String): URL? = runCatching {
        val normalized = baseUrl.trim().trimEnd('/')
        val url = URL("$normalized/api/summary")
        if (url.protocol.equals("https", ignoreCase = true) && !url.host.isNullOrBlank()) url else null
    }.getOrNull()

    private fun validateHttpsUrl(raw: String?): String? {
        val trimmed = raw?.trim() ?: return null
        val url = runCatching { URL(trimmed) }.getOrNull() ?: return null
        return if (url.protocol.equals("https", ignoreCase = true) && !url.host.isNullOrBlank()) {
            trimmed.trimEnd('/')
        } else {
            null
        }
    }

    private fun readBoundedBytes(stream: java.io.InputStream, maxBytes: Int): ByteArray? {
        stream.use { input ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(1024)
            var total = 0
            while (true) {
                val read = input.read(buf)
                if (read == -1) break
                total += read
                if (total > maxBytes) return null
                out.write(buf, 0, read)
            }
            return out.toByteArray()
        }
    }

    private fun parseSummaryJson(raw: String): SummaryResponse {
        val root = JSONObject(raw)
        val ts = root.getLong("ts")
        val hostObj = root.getJSONObject("host")
        val host = SummaryHost(
            name = hostObj.optString("name", "Host"),
            online = hostObj.optBoolean("online", false),
        )
        val countsObj = root.getJSONObject("counts")
        val counts = SummaryCounts(
            waitingApproval = countsObj.optInt("waitingApproval", 0),
            running = countsObj.optInt("running", 0),
            error = countsObj.optInt("error", 0),
            idle = countsObj.optInt("idle", 0),
        )
        val itemsArr = root.optJSONArray("items") ?: JSONArray()
        val items = ArrayList<SummaryItem>(itemsArr.length())
        for (i in 0 until itemsArr.length()) {
            val obj = itemsArr.getJSONObject(i)
            items.add(
                SummaryItem(
                    id = obj.getString("id"),
                    title = obj.optString("title", ""),
                    repo = obj.optString("repo", ""),
                    branch = obj.optString("branch", ""),
                    status = ThreadStatus.fromWire(obj.optString("status")),
                    updatedAt = obj.optLong("updatedAt", ts),
                ),
            )
        }
        val stats = WidgetStats.fromJson(root.optJSONObject("stats"))
        return SummaryResponse(
            ts = ts,
            host = host,
            counts = counts,
            items = items,
            stats = stats,
            tokensByDay = TokensByDay.fromJson(root.optJSONObject("tokensByDay")),
        )
    }

    companion object {
        private const val MAX_SUMMARY_BODY_BYTES = 2048
        private const val LAN_TIMEOUT_MS = 2_500
    }
}

/**
 * Verifies the server leaf certificate's DER SubjectPublicKeyInfo SHA-256 fingerprint
 * (`sha256:<base64url>`) against the paired `spkiFp`. Fails closed on mismatch.
 */
internal object SpkiPinningSocketFactory {
    fun create(expectedFingerprint: String): SSLSocketFactory {
        val normalized = expectedFingerprint.trim()
        require(normalized.startsWith("sha256:") && normalized.length == 50) {
            "Invalid SPKI fingerprint format"
        }
        val trustManager = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                throw CertificateException("Client auth not supported")
            }

            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                val leaf = chain?.firstOrNull()
                    ?: throw CertificateException("Empty server certificate chain")
                leaf.checkValidity()
                val spkiDer = leaf.publicKey.encoded
                    ?: throw CertificateException("Missing SPKI bytes on leaf certificate")
                val digest = MessageDigest.getInstance("SHA-256").digest(spkiDer)
                val b64url = Base64.encodeToString(
                    digest,
                    Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP
                )
                val actual = "sha256:" + b64url
                if (!MessageDigest.isEqual(actual.toByteArray(Charsets.UTF_8), normalized.toByteArray(Charsets.UTF_8))) {
                    throw CertificateException("SPKI fingerprint mismatch")
                }
            }

            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }
        val sslContext = SSLContext.getInstance("TLS")
        sslContext.init(null, arrayOf<TrustManager>(trustManager), SecureRandom())
        return sslContext.socketFactory
    }
}
