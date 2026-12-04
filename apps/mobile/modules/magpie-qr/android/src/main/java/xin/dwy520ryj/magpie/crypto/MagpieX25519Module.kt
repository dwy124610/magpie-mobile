package xin.dwy520ryj.magpie.crypto

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.security.KeyFactory
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.KeyAgreement

class MagpieX25519Module : Module() {
  override fun definition() = ModuleDefinition {
    Name("MagpieX25519")
    AsyncFunction("multiply") { scalar: ByteArray, point: ByteArray -> x25519(scalar, point) }
  }
}

// RFC 8410 wrappers identify X25519 and preserve the protocol's 32-byte little-endian keys.
private val privateHeader = byteArrayOf(0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20)
private val publicHeader = byteArrayOf(0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00)

internal fun x25519(scalar: ByteArray, point: ByteArray): ByteArray {
  require(scalar.size == 32 && point.size == 32)
  val factory = KeyFactory.getInstance("XDH")
  val encodedPrivate = privateHeader + scalar
  val privateKey = try {
    factory.generatePrivate(PKCS8EncodedKeySpec(encodedPrivate))
  } finally {
    encodedPrivate.fill(0)
  }
  val publicKey = factory.generatePublic(X509EncodedKeySpec(publicHeader + point))
  val agreement = KeyAgreement.getInstance("XDH")
  agreement.init(privateKey)
  agreement.doPhase(publicKey, true)
  return agreement.generateSecret().also { require(it.size == 32 && it.any { byte -> byte != 0.toByte() }) }
}
