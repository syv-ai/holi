/// <reference types="@nativescript/ios" />
declare class HoliManagedAcquisition extends NSObject {
  static alloc(): HoliManagedAcquisition
  init(): this
  rootKeyAtTargetError(
    target: string,
    error: interop.Pointer | interop.Reference<NSError>,
  ): string | null
  beginAtTargetRemoteBranchRunIdError(
    target: string,
    remote: string,
    branch: string,
    runId: string,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject> | null
  checkpointReceiptNameError(
    receipt: NSDictionary<string, NSObject>,
    name: string,
    error: interop.Pointer | interop.Reference<NSError>,
  ): boolean
  finishReceiptError(
    receipt: NSDictionary<string, NSObject>,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject> | null
  finishReceiptCancellationCheckpointCompletionTokenCheckpointCompletion(
    receipt: NSDictionary<string, NSObject>,
    token: HoliGitCancellation,
    checkpoint: ((phase: string, path: string) => void) | null,
    completion: (
      result: NSDictionary<string, NSObject> | null,
      error: NSError | null,
    ) => void,
  ): void
  receiptsAtTargetError(
    target: string,
    error: interop.Pointer | interop.Reference<NSError>,
  ): NSDictionary<string, NSObject>
}
