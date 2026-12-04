package xin.dwy520ryj.magpie.crypto

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class X25519Test {
  private fun hex(value: String) = value.chunked(2).map { it.toInt(16).toByte() }.toByteArray()

  @Test fun agreesWithRfc7748() {
    val alice = hex("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a")
    val bobPublic = hex("de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f")
    val base = ByteArray(32).apply { this[0] = 9 }
    val shared = hex("4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742")
    assertArrayEquals(hex("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a"), x25519(alice, base))
    assertArrayEquals(shared, x25519(alice, bobPublic))
    val highBitSet = bobPublic.copyOf().apply { this[31] = (this[31].toInt() or 0x80).toByte() }
    assertArrayEquals(shared, x25519(alice, highBitSet))
    assertThrows(Exception::class.java) { x25519(alice, ByteArray(32)) }
    assertThrows(IllegalArgumentException::class.java) { x25519(alice, ByteArray(31)) }
  }
}
