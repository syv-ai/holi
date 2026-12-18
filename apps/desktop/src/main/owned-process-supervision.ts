export interface ProcessGroupSupervision {
  drain(): Promise<void>
}
