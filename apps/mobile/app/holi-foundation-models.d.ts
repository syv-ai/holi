/// <reference types="@nativescript/ios" />
declare class HoliFoundationModels extends NSObject {
  static availabilityReason(): string
  static startTextPromptCallback(
    prompt: string,
    callback: (event: string) => void,
  ): HoliFoundationModelsRequest
}
declare class HoliFoundationModelsRequest extends NSObject {
  readonly requestId: string
  cancel(): void
}
