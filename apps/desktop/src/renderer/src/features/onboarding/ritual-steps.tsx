import {
  Stepper,
  StepperIndicator,
  StepperItem,
  StepperNav,
  StepperSeparator,
  StepperTitle,
} from '@/components/ui/stepper'
import type { Act } from '@/state/onboarding-flow'

const STEPPED: ReadonlySet<Act> = new Set<Act>(['naming', 'plugins', 'settings'])
const STEP_TITLES: Partial<Record<Act, string>> = {
  naming: 'Name',
  plugins: 'Plugins',
  settings: 'Choices',
}

export function RitualSteps({
  acts,
  current,
  hidden = false,
}: {
  acts: readonly Act[]
  current: Act
  hidden?: boolean
}) {
  const steps = acts.filter((act) => STEPPED.has(act))
  const shown = STEPPED.has(current) && !hidden
  const at = shown ? steps.indexOf(current) + 1 : current === 'threshold' ? steps.length + 1 : 0
  return (
    <div className="obrit-progress" data-shown={shown || undefined} aria-hidden={!shown}>
      <p className="type-caption tabular-nums">
        Step {Math.min(Math.max(at, 1), steps.length)} of {steps.length}
      </p>
      <Stepper
        value={at}
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={1}
        aria-valuemax={steps.length}
        aria-valuenow={Math.min(Math.max(at, 1), steps.length)}
        aria-valuetext={`Step ${Math.min(Math.max(at, 1), steps.length)} of ${steps.length}: ${STEP_TITLES[current] ?? ''}`}
        className="w-full max-w-md"
      >
        {}
        <StepperNav>
          {steps.map((act, i) => {
            const step = i + 1
            return (
              <StepperItem key={act} step={step} className="relative flex-1 flex-col!">
                <div className="flex flex-col items-center gap-2">
                  <StepperIndicator />
                  <StepperTitle className="text-xs group-data-[state=inactive]/step:text-muted-foreground">
                    {STEP_TITLES[act]}
                  </StepperTitle>
                </div>
                {step < steps.length && (
                  <StepperSeparator className="absolute start-(--step-line-start) top-3 m-0 w-(--step-line-width) -translate-y-1/2 group-data-[orientation=horizontal]/stepper-nav:flex-none data-[state=completed]:bg-foreground" />
                )}
              </StepperItem>
            )
          })}
        </StepperNav>
      </Stepper>
    </div>
  )
}
