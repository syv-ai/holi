import { createApp } from 'nativescript-vue'
import Status from './status'
import { createProductionMobileShell } from './native-shell.ios'
import { selectMobileLaunch } from './launch.ios'
import { createFixtureMobileShell } from './shell-fixture.ios'

const env = NSProcessInfo.processInfo.environment
const mode = selectMobileLaunch({
  HOLI_MOBILE_LAUNCH: env.objectForKey('HOLI_MOBILE_LAUNCH') as string | undefined,
  HOLI_MOBILE_SHELL_FIXTURE_RUN_ID: env.objectForKey('HOLI_MOBILE_SHELL_FIXTURE_RUN_ID') as
    string | undefined,
})
const root =
  mode === 'compatibility'
    ? Status
    : mode === 'fixture'
      ? HoliNativeCredentials.diagnosticsAvailable() &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          (env.objectForKey('HOLI_MOBILE_SHELL_FIXTURE_RUN_ID') as string) ?? '',
        )
        ? createFixtureMobileShell()
        : Status
      : createProductionMobileShell()

createApp(root).start()
