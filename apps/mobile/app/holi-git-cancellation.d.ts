/// <reference types="@nativescript/ios" />
declare class HoliGitCancellation extends NSObject {
  static alloc(): HoliGitCancellation
  init(): this
  cancel(): void
  isCancelled(): boolean
}
