package dev.hextrail.mobile.widgetbridge

import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.URL
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

private class WidgetBridgeException(message: String, cause: Throwable? = null) :
  CodedException(message, cause)

class HextrailWidgetBridgeModule : Module() {
  private val context: Context
    get() = (appContext.reactContext ?: throw Exceptions.ReactContextLost()).applicationContext

  override fun definition() = ModuleDefinition {
    Name("HextrailWidgetBridge")

    AsyncFunction("syncWidgetConfig") { tsUrl: String, lanUrl: String?, hostName: String, spkiFp: String, widgetToken: String ->
      val validTsUrl = validateHttpsUrl(tsUrl)
        ?: throw WidgetBridgeException("Invalid tsUrl: expected a valid https:// URL without embedded credentials.")

      val validLanUrl = if (lanUrl != null) {
        validateHttpsUrl(lanUrl)
          ?: throw WidgetBridgeException("Invalid lanUrl: expected null or a valid https:// URL without embedded credentials.")
      } else {
        null
      }

      val validHostName = hostName.trim()
      if (validHostName.isEmpty()) {
        throw WidgetBridgeException("Invalid hostName: must be a non-empty string.")
      }

      val validSpkiFp = spkiFp.trim()
      if (!SPKI_FP_REGEX.matches(validSpkiFp)) {
        throw WidgetBridgeException("Invalid spkiFp: expected canonical sha256:<base64url> SPKI fingerprint.")
      }

      val validToken = widgetToken.trim()
      if (validToken.isEmpty()) {
        throw WidgetBridgeException("Invalid widgetToken: must be a non-empty string.")
      }

      val ctx = context
      writeEncryptedToken(ctx, validToken)

      val prefs = metadataPrefs(ctx)
      // The app syncs on every start. Keep the saved summary unless the host changed, so
      // widgets still have data when the phone is away from the host network.
      val hostChanged = prefs.getString(KEY_SPKI_FP, null) != validSpkiFp
      val committed = prefs.edit()
        .putString(KEY_TS_URL, validTsUrl)
        .apply {
          if (validLanUrl != null) {
            putString(KEY_LAN_URL, validLanUrl)
          } else {
            remove(KEY_LAN_URL)
          }
        }
        .putString(KEY_HOST_NAME, validHostName)
        .putString(KEY_SPKI_FP, validSpkiFp)
        .putBoolean(KEY_AUTH_FAILED, false)
        .apply {
          if (hostChanged) {
            remove(KEY_LAST_SUMMARY_JSON)
            remove(KEY_ETAG)
            remove(KEY_LAST_FETCHED_AT_MS)
          }
        }
        .commit()

      if (!committed) {
        throw WidgetBridgeException("Failed to persist widget metadata preferences.")
      }
    }

    AsyncFunction("clearWidgetConfig") {
      val ctx = context
      val tokenCleared = securePrefs(ctx)
        .edit()
        .remove(KEY_WIDGET_TOKEN)
        .commit()
      if (!tokenCleared) {
        throw WidgetBridgeException("Failed to clear encrypted widget token.")
      }

      val prefs = metadataPrefs(ctx)
      val editor = prefs.edit()
      for (key in EXPLICIT_METADATA_KEYS) {
        editor.remove(key)
      }
      for (key in prefs.all.keys) {
        if (key.startsWith(KEY_PREFIX)) {
          editor.remove(key)
        }
      }
      if (!editor.commit()) {
        throw WidgetBridgeException("Failed to clear widget metadata preferences.")
      }
    }

    AsyncFunction("reloadWidgets") {
      val ctx = context
      val appWidgetManager = AppWidgetManager.getInstance(ctx)
      val receivers = appWidgetManager.installedProviders
        .map { it.provider }
        .filter { it.packageName == ctx.packageName }
      for (receiver in receivers) {
        val appWidgetIds = appWidgetManager.getAppWidgetIds(receiver)
        if (appWidgetIds.isEmpty()) continue
        val intent = Intent(AppWidgetManager.ACTION_APPWIDGET_UPDATE).apply {
          component = receiver
          putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, appWidgetIds)
        }
        ctx.sendBroadcast(intent)
      }
    }
  }

  private fun metadataPrefs(ctx: Context): SharedPreferences =
    ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  private fun securePrefs(ctx: Context): SharedPreferences =
    ctx.getSharedPreferences(SECURE_PREFS_NAME, Context.MODE_PRIVATE)

  private fun validateHttpsUrl(raw: String): String? {
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) return null
    val parsed = runCatching { URL(trimmed) }.getOrNull() ?: return null
    if (!parsed.protocol.equals("https", ignoreCase = true)) return null
    if (parsed.host.isNullOrBlank()) return null
    if (!parsed.userInfo.isNullOrEmpty()) return null
    if (runCatching { parsed.toURI() }.isFailure) return null
    return trimmed
  }

  private fun writeEncryptedToken(ctx: Context, token: String) {
    try {
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.ENCRYPT_MODE, getOrCreateSecretKey())
      val iv = cipher.iv
      if (iv == null || iv.size != GCM_IV_BYTES) {
        throw WidgetBridgeException("Unexpected AES-GCM IV length.")
      }
      val ciphertext = cipher.doFinal(token.toByteArray(Charsets.UTF_8))
      val combined = ByteArray(iv.size + ciphertext.size)
      System.arraycopy(iv, 0, combined, 0, iv.size)
      System.arraycopy(ciphertext, 0, combined, iv.size, ciphertext.size)

      val encoded = Base64.encodeToString(combined, Base64.NO_WRAP)
      val committed = securePrefs(ctx)
        .edit()
        .putString(KEY_WIDGET_TOKEN, encoded)
        .commit()
      if (!committed) {
        throw WidgetBridgeException("Failed to persist encrypted widget token.")
      }
    } catch (e: WidgetBridgeException) {
      throw e
    } catch (e: Exception) {
      throw WidgetBridgeException("Failed to encrypt widget token with Android Keystore.", e)
    }
  }

  private fun getOrCreateSecretKey(): SecretKey {
    val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
    val existing = keyStore.getKey(KEYSTORE_ALIAS, null) as? SecretKey
    if (existing != null) return existing

    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
    val spec = KeyGenParameterSpec.Builder(
      KEYSTORE_ALIAS,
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
    private const val PREFS_NAME = "hextrail_widget_prefs"
    private const val SECURE_PREFS_NAME = "hextrail_widget_secure_prefs"
    private const val KEYSTORE_ALIAS = "hextrail_widget_token_aes_v1"

    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val GCM_IV_BYTES = 12

    private const val KEY_PREFIX = "hextrail.widget."
    private const val KEY_WIDGET_TOKEN = "hextrail.widget.token.v1"
    private const val KEY_TS_URL = "hextrail.widget.tsUrl"
    private const val KEY_LAN_URL = "hextrail.widget.lanUrl"
    private const val KEY_HOST_NAME = "hextrail.widget.hostName"
    private const val KEY_SPKI_FP = "hextrail.widget.spkiFp"
    private const val KEY_ETAG = "hextrail.widget.etag"
    private const val KEY_LAST_SUMMARY_JSON = "hextrail.widget.lastSummaryJson"
    private const val KEY_LAST_FETCHED_AT_MS = "hextrail.widget.lastFetchedAtMs"
    private const val KEY_AUTH_FAILED = "hextrail.widget.authFailed"

    private val SPKI_FP_REGEX = Regex("^sha256:[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$")

    private val EXPLICIT_METADATA_KEYS = listOf(
      KEY_TS_URL,
      KEY_LAN_URL,
      KEY_HOST_NAME,
      KEY_SPKI_FP,
      KEY_ETAG,
      KEY_LAST_SUMMARY_JSON,
      KEY_LAST_FETCHED_AT_MS,
      KEY_AUTH_FAILED,
    )
  }
}
