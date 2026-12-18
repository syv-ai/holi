import { capClient as client, trpc as rpc } from '@/plugin-api'
client('google')
void rpc.notes.read
export { capClient as anotherClient } from '@/plugin-api'
import * as pluginApi from '@/plugin-api/index'
void pluginApi.trpc
void pluginApi['capClient']
const { trpc: destructured } = pluginApi
export * as api from '@/plugin-api'
void import(`@/plugin-api`)
require(`@/plugin-api/index.ts`)
const unrelated = { trpc: 1, capClient: 2 }
void unrelated.trpc
void destructured
import * as otherNamespace from './unrelated'
void otherNamespace.trpc
const { capClient: unrelatedClient } = otherNamespace
void unrelatedClient
