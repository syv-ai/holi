import { RUN_DENY_RULES, type AgentProviderId } from '@holi/shared'

interface UnattendedRun {
  name: string
  prompt: string
  provider: AgentProviderId
  model?: string
  allow?: readonly string[]
  system?: string
}

type UnattendedLaunch = { ok: true; sessionId: string } | { ok: false; message: string }

export async function launchUnattendedRun(
  call: (name: string, params: unknown) => Promise<unknown>,
  { provider, allow, ...args }: UnattendedRun,
): Promise<UnattendedLaunch> {
  const rules = allow === undefined ? {} : { allow }
  if (provider === 'codex') {
    return (await call('agent.job', { ...args, provider, ...rules })) as UnattendedLaunch
  }
  return (await call('agent.launch', {
    ...args,
    provider,
    ...(provider === 'claude' ? { ...rules, deny: RUN_DENY_RULES } : {}),
  })) as UnattendedLaunch
}
