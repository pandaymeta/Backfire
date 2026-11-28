import { isServer } from '~system/EngineApi'
import './backfire/nativeMessages'

export async function main() {
  const role = await isServer({}).catch(() => ({ isServer: false }))
  if (role.isServer) {
    const { startNativeServer } = await import('./backfire/nativeServer')
    startNativeServer()
  } else {
    const { startClient } = await import('./client')
    startClient()
  }
}
