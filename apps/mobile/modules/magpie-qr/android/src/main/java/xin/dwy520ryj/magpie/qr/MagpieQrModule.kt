package xin.dwy520ryj.magpie.qr

import android.content.Context
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import com.google.zxing.BarcodeFormat
import com.journeyapps.barcodescanner.BarcodeView
import com.journeyapps.barcodescanner.CameraPreview
import com.journeyapps.barcodescanner.DefaultDecoderFactory
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class MagpieQrModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MagpieQr")
    View(PairScanner::class) {
      Events("onScan", "onCameraUnavailable")
    }
  }
}

class PairScanner(context: Context, appContext: AppContext) : ExpoView(context, appContext), DefaultLifecycleObserver {
  override val shouldUseAndroidLayout = true
  private val scanner = BarcodeView(context)
  private val onScan by EventDispatcher<Map<String, String>>()
  private val onCameraUnavailable by EventDispatcher<Unit>()
  private var owner: LifecycleOwner? = null

  init {
    scanner.setUseTextureView(true)
    scanner.decoderFactory = DefaultDecoderFactory(listOf(BarcodeFormat.QR_CODE))
    scanner.addStateListener(object : CameraPreview.StateListener {
      override fun cameraError(error: Exception) { if (isAttachedToWindow) onCameraUnavailable(Unit) }
      override fun previewSized() {}
      override fun previewStarted() {}
      override fun previewStopped() {}
      override fun cameraClosed() {}
    })
    addView(scanner, LayoutParams(MATCH_PARENT, MATCH_PARENT))
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    owner = appContext.currentActivity as? LifecycleOwner
    val activity = owner
    if (activity == null) onCameraUnavailable(Unit) else activity.lifecycle.addObserver(this)
  }

  override fun onResume(owner: LifecycleOwner) {
    scanner.decodeSingle { result -> onScan(mapOf("data" to result.text)) }
    scanner.resume()
  }

  override fun onPause(owner: LifecycleOwner) = scanner.pause()

  override fun onDetachedFromWindow() {
    owner?.lifecycle?.removeObserver(this)
    owner = null
    scanner.stopDecoding()
    scanner.pause()
    super.onDetachedFromWindow()
  }
}
