package dev.hextrail.mobile.pinnedtransport

import android.util.Base64
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager
import okhttp3.OkHttpClient

internal class SpkiMismatchException : CertificateException("SPKI fingerprint mismatch")

/**
 * Trusts exactly one server key: the leaf whose DER SubjectPublicKeyInfo hashes to the
 * fingerprint received out of band in the pairing QR code. System CAs are not consulted.
 */
internal class SpkiPin(fingerprint: String) : X509TrustManager {
  private val expected = fingerprint.also {
    require(FINGERPRINT_REGEX.matches(it)) { "Invalid SPKI fingerprint" }
  }.toByteArray(Charsets.UTF_8)

  fun matches(leaf: X509Certificate): Boolean {
    val spki = leaf.publicKey.encoded ?: return false
    val digest = MessageDigest.getInstance("SHA-256").digest(spki)
    val flags = Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP
    val actual = "sha256:" + Base64.encodeToString(digest, flags)
    return MessageDigest.isEqual(actual.toByteArray(Charsets.UTF_8), expected)
  }

  override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
    val leaf = chain?.firstOrNull() ?: throw CertificateException("Empty server certificate chain")
    if (!matches(leaf)) throw SpkiMismatchException()
    leaf.checkValidity()
  }

  override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
    throw CertificateException("Client auth not supported")
  }

  override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()

  fun buildClient(): OkHttpClient {
    val sslContext = SSLContext.getInstance("TLS")
    sslContext.init(null, arrayOf<TrustManager>(this), SecureRandom())
    return OkHttpClient.Builder()
      .sslSocketFactory(sslContext.socketFactory, this)
      // The pin identifies the host key itself, so the certificate's names (which may not
      // include a LAN or Tailscale address) add nothing. Re-check the pin instead.
      .hostnameVerifier(
        HostnameVerifier { _, session ->
          (session.peerCertificates.firstOrNull() as? X509Certificate)?.let(::matches) ?: false
        }
      )
      // Never forward bearer tokens or DPoP proofs to another location.
      .followRedirects(false)
      .followSslRedirects(false)
      .connectTimeout(10, TimeUnit.SECONDS)
      .readTimeout(30, TimeUnit.SECONDS)
      .writeTimeout(30, TimeUnit.SECONDS)
      .build()
  }

  private companion object {
    val FINGERPRINT_REGEX = Regex("^sha256:[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$")
  }
}
