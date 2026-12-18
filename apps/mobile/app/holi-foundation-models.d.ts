/// <reference types="@nativescript/ios" />
declare class HoliFoundationModels extends NSObject {
  static availabilityReason(): string
  static startTextPromptCallback(
    prompt: string,
    callback: (event: string) => void,
  ): HoliFoundationModelsRequest
  static createTextSession(): HoliFoundationModelsTextSession
}
declare class HoliFoundationModelsTextSession extends NSObject {
  startTextPromptCallback(
    prompt: string,
    callback: (event: string) => void,
  ): HoliFoundationModelsRequest
  dispose(): void
}
declare class HoliFoundationModelsRequest extends NSObject {
  readonly requestId: string
  cancel(): void
}
