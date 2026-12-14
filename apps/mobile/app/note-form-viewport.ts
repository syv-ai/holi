import { type EventData, type View } from '@nativescript/core'
import { onUnmounted, ref } from 'nativescript-vue'

export function useNoteFormViewport() {
  let keyboardView: UIView | undefined
  const keyboardObservers: NSObjectProtocol[] = []
  let keyboardFrame: CGRect | undefined
  const keyboardInset = ref(0)
  const stopObservingKeyboard = () => {
    keyboardObservers.forEach((observer) =>
      NSNotificationCenter.defaultCenter.removeObserver(observer),
    )
    keyboardObservers.length = 0
    keyboardFrame = undefined
    keyboardInset.value = 0
    keyboardView = undefined
  }
  const updateKeyboardInset = (frame?: CGRect) => {
    const nativeView = keyboardView
    const window = nativeView?.window
    keyboardFrame = frame
    if (!nativeView || !window || !frame) {
      keyboardInset.value = 0
      return
    }
    const screenRect = window.convertRectFromCoordinateSpace(frame, window.screen.coordinateSpace)
    const keyboardRect = nativeView.convertRectFromView(screenRect, window)
    const visible = CGRectIntersection(nativeView.bounds, keyboardRect)
    const docked =
      CGRectGetMinX(visible) <= CGRectGetMinX(nativeView.bounds) + 1 &&
      CGRectGetMaxX(visible) >= CGRectGetMaxX(nativeView.bounds) - 1 &&
      CGRectGetMaxY(visible) >= CGRectGetMaxY(nativeView.bounds) - 1
    keyboardInset.value = docked ? Math.max(0, CGRectGetHeight(visible)) : 0
  }
  const layoutKeyboardViewport = (event: EventData) => {
    keyboardView = (event.object as View).nativeViewProtected as UIView
    updateKeyboardInset(keyboardFrame)
  }
  const startObservingKeyboard = () => {
    if (keyboardObservers.length) return
    keyboardObservers.push(
      NSNotificationCenter.defaultCenter.addObserverForNameObjectQueueUsingBlock(
        UIKeyboardWillChangeFrameNotification,
        null,
        null,
        (notification) => {
          const frame = notification.userInfo?.objectForKey(UIKeyboardFrameEndUserInfoKey)
          updateKeyboardInset(frame?.CGRectValue)
        },
      ),
    )
    keyboardObservers.push(
      NSNotificationCenter.defaultCenter.addObserverForNameObjectQueueUsingBlock(
        UIKeyboardWillHideNotification,
        null,
        null,
        () => updateKeyboardInset(),
      ),
    )
    updateKeyboardInset(keyboardFrame)
  }
  onUnmounted(stopObservingKeyboard)
  return { keyboardInset, layoutKeyboardViewport, startObservingKeyboard, stopObservingKeyboard }
}
