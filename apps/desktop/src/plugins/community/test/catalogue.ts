import { install } from '../../../main/plugin-host/installed'
import type { MainPlugin } from '../../../main/plugin-api'
import { AGENT_INFO } from '../../agent/info'
import { COMMUNITY_INFO } from '../info'

export function installCommunityCatalogue(): void {
  install([{ info: AGENT_INFO }, { info: COMMUNITY_INFO }] as MainPlugin[])
}
