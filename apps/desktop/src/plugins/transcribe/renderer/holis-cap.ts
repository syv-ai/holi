import type { PickableHoli } from '@holi/shared'
import { capClient, type UiCapability } from '@/plugin-api'

export const holisCap = capClient<{ 'holis.list': UiCapability<void, PickableHoli[]> }>('holis')
