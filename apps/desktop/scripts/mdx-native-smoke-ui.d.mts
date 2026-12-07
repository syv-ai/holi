export function rejectOnRetirement<T>(operation: Promise<T>, retirement: Promise<void>): Promise<T>
