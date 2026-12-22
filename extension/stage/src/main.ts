import { createStageBridge, reportFault } from './bridge'

/**
 * The entry of the stage page.
 *
 * The Live2D library throws when it is loaded without the Cubism Core. So the page first checks the
 * Core, and only then loads the rest of the stage with a dynamic import. The build turns the import
 * into code that runs at that point, inside this one file. When the Core is missing, the page reports
 * a fault and never says it is ready, so the main layer keeps the official character window.
 */
async function main(): Promise<void> {
  const api = window.natsume
  if (!api)
    return
  const bridge = createStageBridge(api)

  if (typeof window.Live2DCubismCore === 'undefined') {
    reportFault(bridge, 'cubism-core-missing')
    return
  }

  try {
    const { startStage } = await import('./stage-app')
    await startStage(bridge)
  }
  catch {
    reportFault(bridge, 'stage-start-failed')
  }
}

void main()
