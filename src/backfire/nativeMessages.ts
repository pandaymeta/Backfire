import { Schemas } from '@dcl/sdk/ecs'
import { registerMessages } from '@dcl/sdk/network'
import type { ServerMessage } from './wire'

export const backfireRoom = registerMessages({
  backfireJoin: Schemas.Map({ guidedFirstFight: Schemas.Boolean }),
  backfireAction: Schemas.Map({ json: Schemas.String }),
  backfireUpdate: Schemas.Map({ id: Schemas.Int, part: Schemas.Int, count: Schemas.Int, json: Schemas.String })
})

export function sendNativeUpdate(wallet: string, id: number, message: ServerMessage) {
  const json = JSON.stringify(message)
  const parts: string[] = []
  // 3,000 UTF-16 units fit comfortably under the room's UTF-8 packet limit.
  for (let start = 0; start < json.length;) {
    let end = Math.min(start + 3000, json.length)
    const last = json.charCodeAt(end - 1)
    if (end < json.length && last >= 0xD800 && last <= 0xDBFF) end--
    parts.push(json.slice(start, end))
    start = end
  }
  for (const [part, text] of parts.entries()) {
    void backfireRoom.send('backfireUpdate', { id, part, count: parts.length, json: text }, { to: [wallet] }).catch(error => console.error("[BACKFIRE] Could not send game update", error))
  }
}
