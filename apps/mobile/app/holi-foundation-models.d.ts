/// <reference types="@nativescript/ios" />
declare class HoliFoundationModels extends NSObject {
  static availabilityReason(): string
  static startTextPromptCallback(
    prompt: string,
    callback: (event: string) => void,
  ): HoliFoundationModelsRequest
  static createTextSession(): HoliFoundationModelsTextSession
  static createNoteSession(): HoliFoundationModelsNoteSession
}
declare class HoliFoundationModelsTextSession extends NSObject {
  startTextPromptCallback(
    prompt: string,
    callback: (event: string) => void,
  ): HoliFoundationModelsRequest
  dispose(): void
}
declare class HoliFoundationModelsNoteSession extends NSObject {
  startNotePromptCallback(
    prompt: string,
    callback: (event: string) => void,
  ): HoliFoundationModelsNoteRequest
  dispose(): void
}
declare class HoliFoundationModelsRequest extends NSObject {
  readonly requestId: string
  cancel(): void
}
declare class HoliFoundationModelsNoteRequest extends NSObject {
  readonly requestId: string
  cancel(): void
  respondToolResult(toolId: string, result: string): void
}
